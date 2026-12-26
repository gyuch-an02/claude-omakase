// Catalog search for the MCP tools (find_skill, recommend_skills).
//
// Candidate generation is the character n-gram BM25 engine in ./ngram.ts: no
// language rules, so Korean particles and verb endings ("PDF를 엑셀로 변환해줘")
// match the same entries as the bare keywords, and the index is built ONCE per
// catalog instead of on every call (the old engine re-indexed ~5.4k entries per
// question, ~220 ms). Claude reads the candidates and picks, so what matters is
// recall in the top 15–20, not exact rank 1.
//
// On top of the relevance score this layer adds tool-specific signals:
//   exact id match            → +1000 (precise lookup by id always wins)
//   verified (human-audited)  → tiebreaker
//   source_trust "official"   → smaller tiebreaker
//   popularity (stars)        → ½·log10, capped
//   popularity (installs)     → ½·log10, capped (skills.sh, per-skill)
//
// Priors are scaled by PRIOR_SCALE so they stay below a typical BM25 gap (a
// typical top score is ~10–40): they decide near-ties between mirrors/duplicates,
// never a real relevance difference. (At the old unscaled +25 they decided 21 of 47
// audited queries against the better match.)
//
// The proactive hook (hooks/retrieval.mjs) deliberately keeps its own strict
// word-level gate: silence is the default there, and n-gram recall would make it
// speak more. See evals/judges/DESIGN.md §1-3.
//
// `searchMany` is the fallback for a main query that matches the catalog poorly: only
// then is the same search run over the other phrasings of the request (find_skill's
// `alt_queries`) and the result lists merged by rank.

import { bestMatchShare, explainMatch, getNgramIndex, ngramRank, type NgramIndex } from "./ngram.js";
import type { Entry } from "../types.js";

export interface SearchResult {
  entry: Entry;
  score: number;
  reasons: string[];
}

export interface SearchOptions {
  /** Entries to leave out (e.g. the user's blocklist). Applied after indexing, so the index stays shared. */
  exclude?: (entry: Entry) => boolean;
  /** Prebuilt index (experiments with other weights); default is the shared per-catalog index. */
  index?: NgramIndex;
}

const PRIOR_SCALE = 0.12;
// BM25 candidates considered before the priors reorder them.
const POOL = 60;

function prior(entry: Entry): number {
  let p = 0;
  if (entry.verified) p += 10;
  else if (entry.source_trust === "official") p += 4;
  if (entry.stars && entry.stars > 0) p += Math.min(Math.log10(entry.stars + 1), 7) / 2;
  if (entry.installs && entry.installs > 0) p += Math.min(Math.log10(entry.installs + 1), 7) / 2;
  return p * PRIOR_SCALE;
}

export function search(
  entries: Entry[],
  query: string,
  limit = 5,
  opts: SearchOptions = {}
): SearchResult[] {
  const exactQuery = query.trim().toLowerCase();
  if (exactQuery.length === 0) return [];

  const index = opts.index ?? getNgramIndex(entries);
  const hits = ngramRank(index, query, {
    limit: Math.max(POOL, limit),
    ...(opts.exclude ? { skip: opts.exclude } : {}),
  });

  const scored: SearchResult[] = hits.map((h) => ({
    entry: h.entry,
    score: h.score + prior(h.entry),
    reasons: [],
  }));

  // Exact id lookup short-circuits relevance — searching the literal id should
  // surface that one entry above everything, even if the n-gram pool missed it.
  const exact = entries.find((e) => e.id.toLowerCase() === exactQuery && !opts.exclude?.(e));
  if (exact) {
    const reason = `id match (${exact.id})`;
    const at = scored.findIndex((r) => r.entry === exact);
    if (at >= 0) {
      scored[at]!.score += 1000;
      scored[at]!.reasons.unshift(reason);
    } else {
      scored.push({ entry: exact, score: 1000 + prior(exact), reasons: [reason] });
    }
  }

  scored.sort((a, b) => b.score - a.score || a.entry.id.localeCompare(b.entry.id));
  const top = scored.slice(0, limit);
  for (const r of top) r.reasons.push(...explainMatch(r.entry, query));
  return top;
}

/** Alternative queries used per call; more than this are ignored. */
export const MAX_ALT_QUERIES = 5;
// Each query is read this deep before the lists are merged, and a result's merged
// score is the sum over lists of 1 / (FUSION_K + rank). Both values are the ones the
// recall study measured (evals/results/v2/recall/REPORT.md §4-5, prototype C2).
const FUSION_DEPTH = 30;
const FUSION_K = 60;

/** The alternatives a call carries: trimmed, blanks and repeats (of the main query too) dropped, first five. */
export function cleanAltQueries(query: string, altQueries: readonly string[] = []): string[] {
  const seen = new Set([query.trim().toLowerCase()]);
  const out: string[] = [];
  for (const raw of altQueries) {
    const q = String(raw ?? "").trim();
    const key = q.toLowerCase();
    if (q.length === 0 || seen.has(key)) continue;
    seen.add(key);
    out.push(q);
    if (out.length === MAX_ALT_QUERIES) break;
  }
  return out;
}

/**
 * A main query is WEAK when its best result reaches less than this share of the score a perfect
 * match of the query would get (`bestMatchShare`); an empty result is share 0. Chosen offline
 * from three kinds of rule (fewer results than the limit, an absolute top score, this share) on
 * one half of the eval requests and checked on the other half
 * (evals/results/v2/c2-conditional/REPORT.md §2). Merging on EVERY call (what C2 did) made a
 * reader recommend more often on requests that want no skill; a strong main query needs no help.
 */
export const WEAK_SHARE = 0.25;

/**
 * Below this share the top result often only shares a word with the request ("trip" → "round-trip").
 * On the 92 keyword queries of evals/judges/contrast-cases.mjs it marks 30 of 40 requests no skill
 * fits and 5 of 52 that have one, so use it to ask Claude for a second look, never to hide results.
 */
export const UNSURE_SHARE = 0.45;

/** True when even the best result covers less than half of a KEYWORD query (whole sentences always score low). */
export function isUnsureMatch(entries: Entry[], query: string, opts: SearchOptions = {}): boolean {
  return isWeakQuery(entries, query, opts, UNSURE_SHARE);
}

/** True when the main query alone finds little: nothing, or only entries that match a small part of it. */
export function isWeakQuery(entries: Entry[], query: string, opts: SearchOptions = {}, share = WEAK_SHARE): boolean {
  const exact = query.trim().toLowerCase();
  if (exact.length === 0) return true;
  // An exact id lookup is as strong as a query gets.
  if (entries.some((e) => e.id.toLowerCase() === exact && !opts.exclude?.(e))) return false;
  const index = opts.index ?? getNgramIndex(entries);
  return bestMatchShare(index, query, opts.exclude ? { skip: opts.exclude } : {}) < share;
}

export interface SearchManyOptions extends SearchOptions {
  /** Merge the alternatives even when the main query is strong (the unconditional C2 behaviour; experiments only). */
  always?: boolean;
}

/** The alternatives `searchMany` will merge in for this call: none unless the main query is weak. */
export function alternativesUsed(entries: Entry[], query: string, altQueries: readonly string[] = [], opts: SearchManyOptions = {}): string[] {
  const alts = cleanAltQueries(query, altQueries);
  if (alts.length === 0) return alts;
  return opts.always || isWeakQuery(entries, query, opts) ? alts : [];
}

/**
 * `search`, with alternative phrasings of the same request as a FALLBACK. When the main query is
 * strong (`isWeakQuery` is false) the alternatives are not searched and this IS
 * `search(entries, query, limit, opts)`; the same holds with no usable alternative.
 *
 * When the main query is weak, every phrasing is searched and the lists are merged by reciprocal
 * rank fusion: an entry scores 1 / (60 + rank) in every list that returns it, so one phrasing
 * reaching the right skill is enough to list it and agreement between phrasings moves it up.
 * Ties keep the order of first appearance (main query first). The returned `score` is then the
 * merged score (not a BM25 score); `reasons` come from the first list that held the entry.
 */
export function searchMany(
  entries: Entry[],
  query: string,
  altQueries: readonly string[] = [],
  limit = 5,
  opts: SearchManyOptions = {}
): SearchResult[] {
  const alts = alternativesUsed(entries, query, altQueries, opts);
  if (alts.length === 0) return search(entries, query, limit, opts);

  const depth = Math.max(FUSION_DEPTH, limit);
  const fused = new Map<string, SearchResult>();
  for (const q of [query, ...alts]) {
    search(entries, q, depth, opts).forEach((r, rank) => {
      const share = 1 / (FUSION_K + rank + 1);
      const have = fused.get(r.entry.id);
      if (have) have.score += share;
      else fused.set(r.entry.id, { entry: r.entry, score: share, reasons: r.reasons });
    });
  }
  // Only reachable with `always`: an exact id is never a weak query. It still comes first.
  const exactId = query.trim().toLowerCase();
  const isExact = (r: SearchResult): number => (r.entry.id.toLowerCase() === exactId ? 1 : 0);
  return [...fused.values()].sort((a, b) => isExact(b) - isExact(a) || b.score - a.score).slice(0, limit);
}

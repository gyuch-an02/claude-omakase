import { z } from "zod";
import { load } from "../catalog/cache.js";
import { alternativesUsed, isUnsureMatch, cleanAltQueries, searchMany, type SearchResult } from "../catalog/search.js";
import { getNgramIndex } from "../catalog/ngram.js";
import { clip, compactLine } from "../catalog/render.js";
import * as blocklist from "../blocklist.js";
import * as profileLib from "../profile.js";
import { traceFindSkill } from "../core/trace.js";
import { logQueryEvent } from "../query-log.js";
import { installedSkillNames, isInstalled } from "../../hooks/_shared.mjs";

export const DEFAULT_LIMIT = 15;

const findSkillFields = z.object({
  task_description: z
    .string()
    .min(1)
    .describe(
      "The core keywords of the user's goal, in English AND the user's language (e.g. Korean), " +
        "e.g. \"논문 그림 scientific figure publication\". Not the user's whole sentence: its filler words match unrelated skills."
    ),
  // Default 15: candidate generation only has to surface the answer SOMEWHERE in
  // the list — Claude reads every candidate and picks. On the 34-question judge
  // set the n-gram retriever has the answer in the top 15 for 32 of 34 questions
  // (top 3: 29), and a one-line candidate costs ~35 tokens, so 15 candidates cost
  // less than the old 8 (evals/judges/DESIGN.md §4, §8).
  limit: z.number().int().min(1).max(20).default(DEFAULT_LIMIT),
  // Optional, and without it the search is exactly what it was. The alternatives are a FALLBACK:
  // they are searched (each like task_description, lists merged by rank — searchMany) only when
  // task_description alone matches the catalog poorly (isWeakQuery). Merging them on every call
  // put a good skill in the top 15 more often when the main query was the user's sentence, but a
  // reader then also recommended more on requests that want no skill
  // (evals/results/v2/c2-confirm/REPORT.md); the conditional form is measured in
  // evals/results/v2/c2-conditional/REPORT.md. The guidance asks for three; up to five are used
  // and the rest ignored, so a longer list never fails the call.
  alt_queries: z
    .array(z.string())
    .optional()
    .describe(
      "3 short keyword queries (2-6 keywords each) for the SAME request in different words than task_description: " +
        "one with synonyms, one naming the broader job, one naming the tools, libraries or file formats an expert would use. " +
        "A fallback: searched and merged by rank only when task_description alone matches the catalog poorly. At most 5 are used."
    ),
});

// Claude often sends `query`; read it as task_description instead of failing the call.
export const findSkillInput = z.preprocess((raw) => {
  if (typeof raw !== "object" || raw === null || "task_description" in raw || !("query" in raw)) return raw;
  return { ...raw, task_description: raw.query };
}, findSkillFields);

// Query guidance: on the false-positive contrast set (evals/judges/contrast-cases.mjs, DESIGN §11) the same
// intents written as Korean + English keyword lists instead of sentences found the right skill in the top 3
// for 45 instead of 41 of 46 pairs, and the unrelated request of a pair surfaced the skill it shares a word
// with in the top 3 for 10 instead of 14 (per pair 26 better / 9 worse, sign test p = 0.006).
export const findSkillDescription = `Search the federated catalog for Claude skills that would help with a task.

When to call:
  - The user describes a goal that could be automated ("I keep doing X by hand").
  - You (the assistant) notice the user has repeated a similar manual workflow 3+ times in this session — call this proactively without being asked.
  - The user mentions a tool, integration, data source, or workflow that might have a Claude skill.

Returns up to 15 candidates as one line each: "id|description" ("id|✓ description" when verified), ending in who made it ("[official, by anthropics]"). The order is only a HINT — you are the judge: READ every description and pick the one that genuinely fits the user's intent, which is often NOT the first line. Query with KEYWORDS, not the user's sentence: the nouns and key verb of the goal, in English AND in the user's language (Korean: "논문 그림 scientific figure publication", not "논문에 들어갈 그림을 그리고 싶어요"). Sentence glue (particles, verb endings, "I want to") matches unrelated skills that share a fragment; bilingual keywords find the right skill more often and keep unrelated ones out. Match the user's actual goal, not surface keywords; an entry whose description is off-topic is the wrong pick even when it is listed first.

Skills are often described in other words than the user's, so ALSO send alt_queries: 3 short keyword queries that say the same request with different words — one with synonyms, one naming the broader job it belongs to, one naming the tools, libraries or file formats an expert would reach for. For "영상에 자막을 달고 싶어": task_description "영상 자막 video subtitle", alt_queries ["caption transcription 받아쓰기", "video editing media processing", "whisper ffmpeg srt"]. They are a fallback, not extra searches: when task_description already matches the catalog well they are ignored, and only when it matches poorly is every query searched and the rankings merged. So task_description must still be your best keywords. The fallback widens the search, not the bar: a candidate that does not fit is still the wrong pick.

This is an omakase product: do NOT show the user the list. Choose the SINGLE best match (prefer a ✓ verified one on a genuine tie), give one sentence of WHY, and call offer_skill with its id: it shows the source and what gets installed, and asks for approval. If none of the candidates actually fit, say so and offer propose_new_skill rather than forcing a weak match.`;

export const NEXT_STEP_FOUND =
  `Pick the SINGLE best candidate (✓ = verified; prefer it on a tie), no menu. If none really fits, say nothing or say so. ` +
  `Otherwise tell the user in one sentence WHY, then call offer_skill with its id: it shows who made it and what it adds, asks them, and installs only on their yes.`;
// The best line only shares a word with the request ("trip" → "round-trip"): ask for a second look, never hide results.
export const QUIET_NOTE =
  `The user asked not to be offered skills. Unless they asked for one in this conversation, do not mention any skill, or making one; just do their task. `;
export const UNSURE_NOTE =
  `These are weak matches: most requests that score this low have no fitting skill. Unless one description plainly does what the user asked, say nothing about skills and just help. `;
export const INSTALLED_NOTE =
  `The user already has the skills marked [installed]: if one of those fits, use it for their task and offer nothing. `;
// Blocked skills are left out of the results, so "give me that one back" would otherwise end in a different skill.
export const blockedNote = (names: string[]) =>
  `Left out because the user said never: ${names.join(", ")}. Only if they now ask for one of these back, call offer_skill with its id and decision "allow" (or "install" if they said to install it). `;
export const NEXT_STEP_NONE =
  `No catalog match. If this task recurs for the user, offer once to draft a new skill via propose_new_skill. Otherwise move on.`;

/** Load the catalog and build its search index ahead of the first call (server start). */
export async function warmSearchIndex(): Promise<void> {
  try {
    getNgramIndex((await load()).entries);
  } catch (e) {
    console.error(`omakase: search index warm-up skipped: ${(e as Error).message}`);
  }
}

/** Structured candidates (used by the interactive installer UI); handle() is the compact view of the same list. */
export async function findCandidates(
  args: z.infer<typeof findSkillInput>
): Promise<{ results: SearchResult[]; total: number; generatedAt: string; altUsed: boolean; unsure: boolean }> {
  const catalog = await load();
  // Exclude skills the user permanently declined ("never recommend"). The block
  // list is applied inside search(), so the shared index is not rebuilt per call.
  const exclude = blocklist.excluder(catalog.entries);
  // No alt_queries, none usable, or a main query that matches well → the plain single-query search.
  const opts = exclude ? { exclude } : {};
  const results = searchMany(catalog.entries, args.task_description, args.alt_queries, args.limit, opts);
  const altUsed = alternativesUsed(catalog.entries, args.task_description, args.alt_queries, opts).length > 0;
  const unsure = isUnsureMatch(catalog.entries, args.task_description, opts);
  return { results, total: catalog.entries.length, generatedAt: catalog.generated_at, altUsed, unsure };
}

export async function handle(args: z.infer<typeof findSkillInput>) {
  const started = performance.now();
  const { results, total, generatedAt, altUsed, unsure } = await findCandidates(args);
  // Logged as sent, with whether the fallback ran: how often it does in real use is not known yet.
  const alts = cleanAltQueries(args.task_description, args.alt_queries);
  traceFindSkill(args.task_description, results, Math.round(performance.now() - started), alts, altUsed);
  logQueryEvent({ type: "find_skill", query: args.task_description, ...(alts.length > 0 ? { alt_queries: alts, alt_used: altUsed } : {}), limit: args.limit, results });
  const quiet = (await profileLib.load()).quiet === true;
  const blockedIds = blocklist.load();
  const blocked = blockedIds.size > 0 ? (await load()).entries.filter((e) => blockedIds.has(e.id)).map((e) => `"${clip(e.name, 60)}" (${e.id})`).slice(-10) : [];
  // Also skills that came with a plugin or under their plain name, like recommend_skills and the hooks do.
  const names = installedSkillNames();
  const installed = results.map((r) => isInstalled(r.entry, names));
  return {
    matches: results.map((r, i) => compactLine(r.entry) + (installed[i] ? " [installed]" : "")),
    total_in_catalog: total,
    catalog_generated_at: generatedAt,
    next_step: (quiet ? QUIET_NOTE : "") + (blocked.length > 0 ? blockedNote(blocked) : "") + (results.length === 0 ? NEXT_STEP_NONE : (unsure ? UNSURE_NOTE : "") + (installed.includes(true) ? INSTALLED_NOTE : "") + NEXT_STEP_FOUND),
  };
}

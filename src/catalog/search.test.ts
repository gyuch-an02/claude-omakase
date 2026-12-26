import { test } from "node:test";
import assert from "node:assert/strict";
import { MAX_ALT_QUERIES, WEAK_SHARE, alternativesUsed, cleanAltQueries, isUnsureMatch, isWeakQuery, search, searchMany } from "./search.js";
import { bestMatchShare, getNgramIndex } from "./ngram.js";
import type { Entry } from "../types.js";

const entry = (over: Partial<Entry>): Entry => ({
  id: "x",
  name: "X",
  type: "claude_code_skill",
  description: "",
  tags: [],
  verified: false,
  author: { name: "n/a" },
  install: { command: "npx" },
  source: { adapter: "test" },
  ...over,
});

test("exact id wins", () => {
  const results = search(
    [
      entry({ id: "github", name: "GitHub", tags: ["github"] }),
      entry({ id: "fs", name: "Filesystem", tags: ["files"] }),
    ],
    "github"
  );
  assert.equal(results[0]?.entry.id, "github");
});

test("exact hyphenated id wins before token scoring", () => {
  const results = search(
    [
      entry({ id: "quick-review", name: "Misc", description: "", tags: [] }),
      entry({ id: "review-helper", name: "Review Helper", description: "quick review", tags: [] }),
    ],
    "quick-review"
  );

  assert.equal(results[0]?.entry.id, "quick-review");
  assert.ok(results[0]?.reasons.includes("id match (quick-review)"));
});

test("verified breaks ties", () => {
  const results = search(
    [
      entry({ id: "a", name: "A", description: "fetches urls", tags: [] }),
      entry({
        id: "b",
        name: "B",
        description: "fetches urls",
        tags: [],
        verified: true,
      }),
    ],
    "fetches urls"
  );
  assert.equal(results[0]?.entry.id, "b");
});

test("official source_trust breaks ties above community, below verified", () => {
  const community = entry({ id: "a", name: "A", description: "fetches urls", tags: [] });
  const official = entry({
    id: "b",
    name: "B",
    description: "fetches urls",
    tags: [],
    source_trust: "official",
  });
  const verified = entry({
    id: "c",
    name: "C",
    description: "fetches urls",
    tags: [],
    verified: true,
  });
  const order = search([community, official, verified], "fetches urls").map((r) => r.entry.id);
  assert.deepEqual(order, ["c", "b", "a"], "verified > official > community");
});

test("empty query yields nothing", () => {
  assert.deepEqual(search([entry({ id: "x" })], ""), []);
});

test("verified is a tiebreaker, not a trump: one shared word loses to a real match", () => {
  const entries = [
    entry({ id: "write-a-skill", name: "Write a Skill", description: "Create new agent skills.", verified: true }),
    entry({ id: "changelog", name: "changelog", description: "Write a changelog from git history." }),
  ];
  // Enough unrelated entries that "write" is common and "changelog" is rare, as in the real catalog.
  for (let i = 0; i < 40; i++) entries.push(entry({ id: `w${i}`, name: `Write thing ${i}`, description: "write stuff" }));
  assert.equal(search(entries, "write a changelog")[0]?.entry.id, "changelog");
});

test("Korean request with particles and endings matches without any rule table", () => {
  const entries = [
    entry({ id: "pdf-to-xlsx", name: "pdf-to-xlsx", description: "Extract tables from PDF files", search_terms: ["엑셀", "변환"] }),
    entry({ id: "filler", name: "filler", description: "unrelated" }),
  ];
  assert.equal(search(entries, "PDF를 엑셀로 변환해줘")[0]?.entry.id, "pdf-to-xlsx");
  assert.equal(search(entries, "엑셀이랑 같이 처리해주실 수 있을까요")[0]?.entry.id, "pdf-to-xlsx");
});

test("exclude removes an entry before the limit is applied", () => {
  const entries = [
    entry({ id: "a", name: "review", description: "code review", verified: true }),
    entry({ id: "b", name: "review two", description: "code review helper" }),
  ];
  const ids = search(entries, "code review", 1, { exclude: (e) => e.id === "a" }).map((r) => r.entry.id);
  assert.deepEqual(ids, ["b"]);
});

test("exact id is found even when the relevance pool would miss it", () => {
  const entries = [entry({ id: "zzz-1", name: "Q", description: "" })];
  for (let i = 0; i < 100; i++) entries.push(entry({ id: `n${i}`, name: `zzz-1 helper ${i}`, description: "zzz-1 zzz-1" }));
  assert.equal(search(entries, "zzz-1", 3)[0]?.entry.id, "zzz-1");
});

test("search does not rebuild its index per call", () => {
  const entries = [entry({ id: "a", name: "alpha", description: "alpha beta gamma" })];
  search(entries, "alpha");
  // Mutating the entry after the first call is invisible: the index is the cached one.
  entries[0]!.description = "completely different delta";
  assert.equal(search(entries, "delta").length, 0);
});

test("a verified prior never beats a real relevance gap", () => {
  const entries = [
    entry({ id: "v", name: "Verified", description: "mentions pdf once", verified: true }),
    entry({ id: "r", name: "pdf", description: "pdf pdf tooling for pdf files", tags: ["pdf"] }),
  ];
  for (let i = 0; i < 30; i++) entries.push(entry({ id: `f${i}`, name: `filler ${i}`, description: "x" }));
  assert.equal(search(entries, "pdf")[0]?.entry.id, "r");
});

// ── searchMany: alternative phrasings as a fallback for a weak main query ──────────────────

/** A catalog where the user's words ("자막") and the skill's words ("caption") differ. */
function subtitleCatalog(): Entry[] {
  const entries = [
    entry({ id: "caption-maker", name: "caption maker", description: "transcribe speech and burn captions into clips" }),
    entry({ id: "video-notes", name: "video notes", description: "영상 자막 없이 영상 내용을 노트로 정리" }),
  ];
  for (let i = 0; i < 40; i++) entries.push(entry({ id: `video-${i}`, name: `영상 도우미 ${i}`, description: `영상 편집 자막 영상 ${i}` }));
  return entries;
}

/** Matches the catalog well: one entry holds most of what the query asks for. */
const STRONG = "영상 자막";
/** Matches it poorly: every word is in the catalog, but no entry holds more than one of them. */
const WEAK = "invoice ledger payroll receipt budget audit";

/** `subtitleCatalog` plus six entries that each hold ONE word of `WEAK`. */
function scatteredCatalog(): Entry[] {
  const entries = subtitleCatalog();
  for (const word of WEAK.split(" ")) entries.push(entry({ id: `${word}-tool`, name: `${word} helper`, description: `${word} only` }));
  return entries;
}

test("searchMany without alternatives is exactly search()", () => {
  const entries = scatteredCatalog();
  for (const q of ["영상 자막 video subtitle", "영상에 자막을 달고 싶어", "caption", "video-3", WEAK, "zzzz qqqq", "", "   "]) {
    for (const limit of [1, 5, 15, 20]) {
      const want = search(entries, q, limit);
      assert.deepEqual(searchMany(entries, q, undefined, limit), want, `no alt_queries: ${q}`);
      assert.deepEqual(searchMany(entries, q, [], limit), want, `empty list: ${q}`);
      // Blank alternatives and a repeat of the main query are not alternatives.
      assert.deepEqual(searchMany(entries, q, ["", "   ", q, ` ${q.toUpperCase()} `], limit), want, `unusable alternatives: ${q}`);
    }
  }
});

test("searchMany without alternatives keeps options (exclude) exactly as search() does", () => {
  const entries = subtitleCatalog();
  const opts = { exclude: (e: Entry) => e.id === "video-notes" };
  assert.deepEqual(searchMany(entries, STRONG, [], 15, opts), search(entries, STRONG, 15, opts));
});

test("isWeakQuery: weak means the best entry holds under a quarter of what the query could score", () => {
  const entries = scatteredCatalog();
  const index = getNgramIndex(entries);
  assert.equal(WEAK_SHARE, 0.25);
  assert.ok(bestMatchShare(index, STRONG) >= WEAK_SHARE);
  assert.equal(isWeakQuery(entries, STRONG), false);
  const share = bestMatchShare(index, WEAK);
  assert.ok(share > 0 && share < WEAK_SHARE, `one word of six: ${share}`);
  assert.equal(isWeakQuery(entries, WEAK), true);
  // Nothing matches at all: the weakest case.
  assert.equal(bestMatchShare(index, "zzzz qqqq"), 0);
  assert.equal(isWeakQuery(entries, "zzzz qqqq"), true);
  assert.equal(isWeakQuery(entries, "   "), true);
  // Words the catalog has never seen do not make a query weak: the share is over its known terms.
  assert.equal(isWeakQuery(entries, `${STRONG} zzzz qqqq`), false);
});

test("isWeakQuery: an exact id is never weak, unless that entry is excluded", () => {
  const entries = scatteredCatalog();
  entries.push(entry({ id: WEAK.replaceAll(" ", "-"), name: "Q", description: "" }));
  const id = WEAK.replaceAll(" ", "-");
  assert.equal(isWeakQuery(entries, id), false);
  assert.equal(isWeakQuery(entries, ` ${id.toUpperCase()} `), false);
  assert.equal(isWeakQuery(entries, id, { exclude: (e) => e.id === id }), true);
});

test("searchMany: a main query that matches well ignores its alternatives", () => {
  const entries = scatteredCatalog();
  const alts = ["caption transcribe speech", "burn captions clips"];
  assert.deepEqual(alternativesUsed(entries, STRONG, alts), []);
  for (const limit of [5, 15]) assert.deepEqual(searchMany(entries, STRONG, alts, limit), search(entries, STRONG, limit));
  // The skill the alternatives would reach stays out: this is the price of the fallback.
  assert.ok(!searchMany(entries, STRONG, alts, 15).some((r) => r.entry.id === "caption-maker"));
});

test("searchMany: a weak main query lists a skill only an alternative phrasing reaches", () => {
  const entries = scatteredCatalog();
  assert.ok(!search(entries, WEAK, 15).some((r) => r.entry.id === "caption-maker"));
  assert.deepEqual(alternativesUsed(entries, WEAK, [" caption transcribe speech ", ""]), ["caption transcribe speech"]);
  const merged = searchMany(entries, WEAK, ["caption transcribe speech"], 15);
  assert.ok(merged.some((r) => r.entry.id === "caption-maker"));
  // The best result of each list is a best result of the merge: one list is enough to be listed near the top.
  assert.ok(merged.slice(0, 2).some((r) => r.entry.id === "caption-maker"));
  // What the main query found is still there.
  assert.ok(merged.some((r) => r.entry.id === "invoice-tool"));
  assert.equal(new Set(merged.map((r) => r.entry.id)).size, merged.length);
});

test("searchMany: a main query that finds nothing falls back to its alternatives", () => {
  const entries = subtitleCatalog();
  assert.deepEqual(search(entries, "zzzz qqqq", 15), []);
  assert.equal(searchMany(entries, "zzzz qqqq", ["caption transcribe speech"], 15)[0]?.entry.id, "caption-maker");
});

test("searchMany always: an entry several phrasings agree on outranks one that a single phrasing returns", () => {
  const entries = [
    entry({ id: "only-main", name: "alpha alpha", description: "alpha alpha alpha" }),
    entry({ id: "both", name: "alpha beta", description: "alpha beta" }),
    entry({ id: "only-alt", name: "beta beta", description: "beta beta beta" }),
  ];
  for (let i = 0; i < 30; i++) entries.push(entry({ id: `f${i}`, name: `filler ${i}`, description: "gamma" }));
  assert.equal(search(entries, "alpha", 3)[0]?.entry.id, "only-main");
  assert.equal(search(entries, "beta", 3)[0]?.entry.id, "only-alt");
  // "alpha" matches well, so by default the alternative is not searched.
  assert.deepEqual(searchMany(entries, "alpha", ["beta"], 3), search(entries, "alpha", 3));
  const merged = searchMany(entries, "alpha", ["beta"], 3, { always: true }).map((r) => r.entry.id);
  assert.deepEqual(merged, ["both", "only-main", "only-alt"]);
});

test("searchMany always: merged scores are rank shares, ties keep the main query first", () => {
  const entries = [
    entry({ id: "m", name: "alpha", description: "alpha" }),
    entry({ id: "a", name: "beta", description: "beta" }),
  ];
  const merged = searchMany(entries, "alpha", ["beta"], 5, { always: true });
  assert.deepEqual(merged.map((r) => r.entry.id), ["m", "a"]);
  assert.ok(Math.abs(merged[0]!.score - 1 / 61) < 1e-12);
  assert.equal(merged[0]!.score, merged[1]!.score);
});

test("searchMany: an exact id typed as the main query is answered by the main query alone", () => {
  const entries = [entry({ id: "zzz-1", name: "Q", description: "" })];
  for (let i = 0; i < 40; i++) entries.push(entry({ id: `n${i}`, name: `zzz-1 helper ${i}`, description: "zzz-1 helper tool" }));
  const alts = ["helper tool", "zzz-1 helper"];
  assert.deepEqual(searchMany(entries, "zzz-1", alts, 3), search(entries, "zzz-1", 3));
  assert.equal(searchMany(entries, "zzz-1", alts, 3)[0]?.entry.id, "zzz-1");
  assert.equal(searchMany(entries, "zzz-1", alts, 3, { always: true })[0]?.entry.id, "zzz-1");
});

test("searchMany: the block list applies to every phrasing", () => {
  const entries = scatteredCatalog();
  const ids = searchMany(entries, WEAK, ["caption transcribe speech"], 15, { exclude: (e) => e.id === "caption-maker" }).map((r) => r.entry.id);
  assert.ok(ids.length > 0);
  assert.ok(!ids.includes("caption-maker"));
});

test("cleanAltQueries: trims, drops blanks and repeats, keeps the first five", () => {
  assert.equal(MAX_ALT_QUERIES, 5);
  assert.deepEqual(cleanAltQueries("pdf merge", [" a ", "", "A", "pdf MERGE", "b", "c", "d", "e", "f"]), ["a", "b", "c", "d", "e"]);
  assert.deepEqual(cleanAltQueries("pdf merge"), []);
});

test("searchMany: alternatives past the fifth are ignored", () => {
  const entries = scatteredCatalog();
  const five = ["영상 편집", "video", "노트 정리", "영상 도우미", "편집 도우미"];
  const six = searchMany(entries, WEAK, [...five, "caption transcribe speech"], 15);
  assert.deepEqual(six, searchMany(entries, WEAK, five, 15));
  assert.notDeepEqual(six, search(entries, WEAK, 15));
});

test("isUnsureMatch: marks a query whose best result only shares a word with it", () => {
  const e = (id: string, description: string): Entry =>
    ({ id, name: id, type: "claude_code_skill", description, tags: [], verified: false, author: { name: "t" }, install: {}, source: { adapter: "t" } });
  const entries = [e("nwb", "round-trip file conversion for neuroscience data"), e("pdf", "merge and split pdf files")];
  const more = [...entries, e("travel-ads", "travel ads"), e("hotel-db", "hotel schema"), e("itinerary-json", "itinerary parser")];
  assert.equal(isUnsureMatch(more, "trip itinerary travel hotel"), true);
  assert.equal(isUnsureMatch(more, "merge pdf"), false);
});

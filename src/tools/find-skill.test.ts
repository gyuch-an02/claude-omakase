import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { readFileSync } from "node:fs";
import { handle, findSkillDescription, findSkillInput, findCandidates } from "./find-skill.js";
import { search } from "../catalog/search.js";
import { compactLine } from "../catalog/render.js";
import { zodToJsonSchema } from "../server.js";
import type { Entry } from "../types.js";

test("find_skill: empty catalog returns zero matches without throwing", async (t) => {
  const cacheDir = await mkdtemp(join(tmpdir(), "omakase-cache-"));
  const originalCache = process.env["XDG_CACHE_HOME"];
  const originalRemote = process.env["CLAUDE_OMAKASE_CATALOG_URL"];
  t.after(() => {
    if (originalRemote === undefined) {
      delete process.env["CLAUDE_OMAKASE_CATALOG_URL"];
    } else {
      process.env["CLAUDE_OMAKASE_CATALOG_URL"] = originalRemote;
    }
  });

  process.env["XDG_CACHE_HOME"] = cacheDir;
  delete process.env["CLAUDE_OMAKASE_CATALOG_URL"];
  await writeFile(
    join(cacheDir, "claude-omakase", "catalog.json"),
    JSON.stringify({
      version: 1,
      generated_at: "2026-05-27T00:00:00.000Z",
      entries: [],
    }),
    "utf8"
  ).catch(async (e) => {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    await import("node:fs").then(({ mkdirSync }) =>
      mkdirSync(join(cacheDir, "claude-omakase"), { recursive: true })
    );
    await writeFile(
      join(cacheDir, "claude-omakase", "catalog.json"),
      JSON.stringify({
        version: 1,
        generated_at: "2026-05-27T00:00:00.000Z",
        entries: [],
      }),
      "utf8"
    );
  });

  try {
    const result = await handle({ task_description: "anything", limit: 5 });

    assert.deepEqual(result.matches, []);
    assert.equal(result.total_in_catalog, 0);
  } finally {
    if (originalCache === undefined) {
      delete process.env["XDG_CACHE_HOME"];
    } else {
      process.env["XDG_CACHE_HOME"] = originalCache;
    }
    await rm(cacheDir, { recursive: true, force: true });
  }
});

async function withCatalog<T>(entries: object[], fn: () => Promise<T>): Promise<T> {
  const cacheDir = await mkdtemp(join(tmpdir(), "omakase-cache-"));
  const home = await mkdtemp(join(tmpdir(), "omakase-home-"));
  const saved = { c: process.env["XDG_CACHE_HOME"], u: process.env["CLAUDE_OMAKASE_CATALOG_URL"], h: process.env["HOME"], d: process.env["XDG_DATA_HOME"] };
  process.env["XDG_CACHE_HOME"] = cacheDir;
  process.env["HOME"] = home;
  process.env["XDG_DATA_HOME"] = join(home, "data"); // the block list lives here
  delete process.env["CLAUDE_OMAKASE_CATALOG_URL"];
  await mkdir(join(cacheDir, "claude-omakase"), { recursive: true });
  await writeFile(
    join(cacheDir, "claude-omakase", "catalog.json"),
    JSON.stringify({ version: 1, generated_at: "2026-12-09T00:00:00.000Z", entries }),
    "utf8"
  );
  try {
    return await fn();
  } finally {
    for (const [k, v] of [["XDG_CACHE_HOME", saved.c], ["CLAUDE_OMAKASE_CATALOG_URL", saved.u], ["HOME", saved.h], ["XDG_DATA_HOME", saved.d]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await rm(cacheDir, { recursive: true, force: true });
    await rm(home, { recursive: true, force: true });
  }
}

const skill = (id: string, description: string, over: object = {}) => ({
  id,
  name: id,
  type: "claude_code_skill",
  description,
  tags: [],
  verified: false,
  author: { name: "t" },
  install: { skill_files: [{ source: "https://example.com/SKILL.md", target: "SKILL.md" }] },
  source: { adapter: "test" },
  ...over,
});

test("find_skill: one compact line per candidate, no duplicated table, default limit 15", async () => {
  const entries = [
    skill("pdf-to-xlsx", "Use this skill whenever the user wants to extract tables from PDF files into Excel", { verified: true, search_terms: ["엑셀", "변환"] }),
    ...Array.from({ length: 30 }, (_, i) => skill(`pdf-helper-${i}`, `Handles pdf files variant ${i}`)),
  ];
  await withCatalog(entries, async () => {
    const args = findSkillInput.parse({ task_description: "PDF를 엑셀로 변환해줘" });
    assert.equal(args.limit, 15);
    const res = await handle(args);
    assert.deepEqual(Object.keys(res).sort(), ["catalog_generated_at", "matches", "next_step", "total_in_catalog"]);
    assert.ok(res.matches.length <= 15);
    assert.ok(res.matches.every((m) => typeof m === "string" && !m.includes("\n")));
    assert.equal(res.matches[0], "pdf-to-xlsx|✓ extract tables from PDF files into Excel [by t]");
    assert.match(res.next_step, /single best candidate/i);
  });
});

test("find_skill: a Korean question is not an empty result", async () => {
  await withCatalog([skill("slack-notify", "Post messages to Slack", { search_terms: ["슬랙", "알림"] })], async () => {
    const res = await handle(findSkillInput.parse({ task_description: "슬랙으로 알림을 보내고 싶어" }));
    assert.equal(res.matches.length, 1);
    assert.ok(res.matches[0]!.startsWith("slack-notify|"));
  });
});

test("find_skill: asks for a second look when the best match only shares a word", async () => {
  await withCatalog([skill("nwb", "round-trip file conversion for neuroscience data"), skill("pdf", "merge and split pdf files"), skill("travel-ads", "travel ads"), skill("hotel-db", "hotel schema"), skill("itinerary-json", "itinerary parser")], async () => {
    const weak = await handle(findSkillInput.parse({ task_description: "trip itinerary travel hotel" }));
    assert.match(weak.next_step, /weak matches/);
    const good = await handle(findSkillInput.parse({ task_description: "merge pdf" }));
    assert.doesNotMatch(good.next_step, /weak matches/);
  });
});

test("findCandidates returns structured entries for the interactive installer", async () => {
  await withCatalog([skill("a-skill", "does review things", { verified: true })], async () => {
    const { results, total } = await findCandidates(findSkillInput.parse({ task_description: "review" }));
    assert.equal(total, 1);
    assert.equal(results[0]?.entry.id, "a-skill");
    assert.equal(results[0]?.entry.verified, true);
  });
});

// ── alt_queries ─────────────────────────────────────────────────────────────────────────

const QUERIES = [
  "PDF 엑셀 변환 PDF Excel conversion",
  "PDF를 엑셀로 변환해줘",
  "PR 코드리뷰 code review pull request",
  "I keep doing code review weekly",
  "논문 그림 scientific figure publication",
  "예측 결과로 AUC, AUPRC, F1을 간단히 계산해보고 싶어",
  "사용량 한도에 걸리면 기다렸다가 자동으로 작업 재개되게 해줘",
  "Is there a way to combine these three scanned forms into a single file?",
  "slack notification webhook 슬랙 알림",
  "git-workflow",
  "zzzz nothing matches qqqq",
];

test("find_skill without alt_queries returns what the single-query search returns (shipped catalog)", async () => {
  const catalog = JSON.parse(readFileSync(new URL("../../catalog.json", import.meta.url), "utf8")) as { entries: Entry[] };
  const plain = (r: { entry: Entry; score: number; reasons: string[] }) => ({ id: r.entry.id, score: r.score, reasons: r.reasons });
  await withCatalog(catalog.entries, async () => {
    for (const q of QUERIES) {
      for (const limit of [8, 15]) {
        // What find_skill did before alt_queries existed: one search() call.
        const want = search(catalog.entries, q, limit);
        for (const args of [
          { task_description: q, limit },
          { task_description: q, limit, alt_queries: [] },
          { task_description: q, limit, alt_queries: ["", "  ", q] },
        ]) {
          const got = await findCandidates(findSkillInput.parse(args));
          assert.deepEqual(got.results.map(plain), want.map(plain), `${q} @${limit} ${JSON.stringify(args.alt_queries)}`);
          const out = await handle(findSkillInput.parse(args));
          assert.deepEqual(out.matches, want.map((r) => compactLine(r.entry)));
          assert.deepEqual(Object.keys(out).sort(), ["catalog_generated_at", "matches", "next_step", "total_in_catalog"]);
        }
      }
    }
  });
});

/** Every word is in the catalog, but no entry holds more than one: a main query that matches poorly. */
const WEAK = "invoice ledger payroll receipt budget audit";
const captionCatalog = () => [
  skill("caption-maker", "transcribe speech and burn captions into clips"),
  ...Array.from({ length: 30 }, (_, i) => skill(`video-${i}`, `영상 편집 자막 영상 ${i}`)),
  ...WEAK.split(" ").map((word) => skill(`${word}-tool`, `${word} only`)),
];
const SHAPE = ["catalog_generated_at", "matches", "next_step", "total_in_catalog"];

test("find_skill: a main query that matches well is answered alone, alt_queries or not", async () => {
  await withCatalog(captionCatalog(), async () => {
    const without = await handle(findSkillInput.parse({ task_description: "영상 자막" }));
    const res = await handle(findSkillInput.parse({ task_description: "영상 자막", alt_queries: ["caption transcribe speech", "burn captions clips", "whisper srt"] }));
    assert.deepEqual(res, without);
    assert.ok(!res.matches.some((m) => m.startsWith("caption-maker|")));
  });
});

test("find_skill: a main query that matches poorly falls back to alt_queries, in the same output shape", async () => {
  await withCatalog(captionCatalog(), async () => {
    const without = await handle(findSkillInput.parse({ task_description: WEAK }));
    assert.ok(!without.matches.some((m) => m.startsWith("caption-maker|")));
    // Two alternatives reach it and nothing else, so it outranks the entries only the main query lists.
    const res = await handle(findSkillInput.parse({ task_description: WEAK, alt_queries: ["caption transcribe speech", "burn captions clips", "whisper srt"] }));
    assert.ok(res.matches[0]!.startsWith("caption-maker|"));
    assert.equal(new Set(res.matches).size, res.matches.length);
    assert.deepEqual(Object.keys(res).sort(), SHAPE);
    assert.match(res.next_step, /single best candidate/i);
    // Nothing matches at all: the alternatives are the whole answer.
    const empty = await handle(findSkillInput.parse({ task_description: "zzzz qqqq", alt_queries: ["caption transcribe speech"] }));
    assert.ok(empty.matches[0]!.startsWith("caption-maker|"));
    assert.deepEqual(Object.keys(empty).sort(), SHAPE);
  });
});

test("findCandidates reports whether the fallback ran", async () => {
  await withCatalog(captionCatalog(), async () => {
    const alt_queries = ["caption transcribe speech"];
    assert.equal((await findCandidates(findSkillInput.parse({ task_description: "영상 자막", alt_queries }))).altUsed, false);
    assert.equal((await findCandidates(findSkillInput.parse({ task_description: WEAK, alt_queries }))).altUsed, true);
    assert.equal((await findCandidates(findSkillInput.parse({ task_description: WEAK }))).altUsed, false);
    assert.equal((await findCandidates(findSkillInput.parse({ task_description: WEAK, alt_queries: ["", WEAK] }))).altUsed, false);
  });
});

test("find_skill: more than five alt_queries is accepted, the first five are used", async () => {
  await withCatalog(captionCatalog(), async () => {
    const five = ["영상 편집", "video", "영상", "편집", "자막 영상"];
    const six = await handle(findSkillInput.parse({ task_description: WEAK, alt_queries: [...five, "caption transcribe speech"] }));
    const first = await handle(findSkillInput.parse({ task_description: WEAK, alt_queries: five }));
    assert.deepEqual(six.matches, first.matches);
    assert.ok(!six.matches.some((m) => m.startsWith("caption-maker|")));
    assert.ok(six.matches.some((m) => m.startsWith("video-")));
  });
});

test("find_skill: a declined skill stays out with alt_queries too", async () => {
  const blocklist = await import("../blocklist.js");
  await withCatalog([skill("caption-maker", "transcribe speech and burn captions into clips"), skill("other", "caption helper")], async () => {
    blocklist.add("caption-maker");
    const res = await handle(findSkillInput.parse({ task_description: "자막", alt_queries: ["caption transcribe"] }));
    assert.deepEqual(res.matches.map((m) => m.split("|")[0]), ["other"]);
  });
});

test("find_skill schema: alt_queries is an optional string list the model can read about", () => {
  const schema = zodToJsonSchema(findSkillInput) as {
    properties: Record<string, { type?: string; items?: { type?: string }; description?: string }>;
    required?: string[];
  };
  assert.deepEqual(schema.required, ["task_description"]);
  assert.equal(schema.properties["alt_queries"]?.type, "array");
  assert.equal(schema.properties["alt_queries"]?.items?.type, "string");
  assert.match(schema.properties["alt_queries"]?.description ?? "", /3 short keyword queries/);
  assert.match(schema.properties["alt_queries"]?.description ?? "", /only when task_description alone matches the catalog poorly/);
  assert.match(findSkillDescription, /alt_queries: 3 short keyword queries/);
  assert.match(findSkillDescription, /They are a fallback/);
  assert.equal(findSkillInput.parse({ task_description: "x" }).alt_queries, undefined);
  assert.throws(() => findSkillInput.parse({ task_description: "x", alt_queries: "not a list" }));
});

test("find_skill: `query` is read as task_description, with the same validation", () => {
  assert.equal(findSkillInput.parse({ query: "pdf merge" }).task_description, "pdf merge");
  assert.equal(findSkillInput.parse({ query: "a", task_description: "b" }).task_description, "b");
  for (const bad of [{ query: "" }, { query: 3 }, {}, null, "pdf"]) assert.throws(() => findSkillInput.parse(bad));
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { fetch as fetchAnthropic, skillPaths } from "./anthropic-repos.js";

test("skillPaths: every SKILL.md except partner and template ones", () => {
  const blob = (path: string) => ({ path, type: "blob" });
  assert.deepEqual(
    skillPaths([blob("legal/skills/review-contract/SKILL.md"), blob("partner-built/zoom/skills/x/SKILL.md"), blob("template/SKILL.md"), blob("legal/README.md"), { path: "SKILL.md", type: "tree" }]),
    ["legal/skills/review-contract/SKILL.md"]
  );
});

test("fetch: entries are official, tagged by field, and use the ids of the search-based sources", async () => {
  const real = globalThis.fetch;
  globalThis.fetch = (async (url: string) =>
    url.includes("api.github.com")
      ? Response.json({ tree: url.includes("knowledge-work") ? [{ path: "legal/skills/review-contract/SKILL.md", type: "blob" }] : [] })
      : new Response("---\nname: review-contract\ndescription: Review a contract\n---\nbody")) as typeof globalThis.fetch;
  try {
    const [entry, ...rest] = await fetchAnthropic();
    assert.equal(rest.length, 0);
    assert.equal(entry?.id, "anthropics-knowledge-work-plugins-legal-skills-review-contract");
    assert.equal(entry?.source_trust, "official");
    assert.equal(entry?.verified, false);
    assert.deepEqual(entry?.tags, ["legal"]);
  } finally {
    globalThis.fetch = real;
  }
});

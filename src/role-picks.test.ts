import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { rolePicks } from "./role-picks.js";

const root = new URL("../", import.meta.url);

test("rolePicks: a researcher, an office worker and an unknown role", () => {
  assert.match(rolePicks({ role: "PhD student in biology" })[0] ?? "", /paper-lookup/);
  assert.ok(rolePicks({ role: "대학원생입니다" }).some((id) => id.includes("paper-lookup")));
  assert.ok(rolePicks({ occupation: "Office manager" }).includes("anthropics-skills-docx"));
  assert.deepEqual(rolePicks({ role: "astronaut" }), []);
  assert.deepEqual(rolePicks({}), []);
});

test("rolePicks: Latin terms match whole words only", () => {
  // "ml" (data-scientist) must not fire on "html", nor "hr" on "chrome".
  assert.deepEqual(rolePicks({ role: "html fan of chrome" }), []);
});

test("profiles: every recommended id exists in the committed catalog", () => {
  const catalog = JSON.parse(readFileSync(new URL("catalog.json", root), "utf8")) as { entries: { id: string }[] };
  const ids = new Set(catalog.entries.map((e) => e.id));
  for (const f of readdirSync(new URL("profiles/", root)).filter((n) => n.endsWith(".json"))) {
    const { recommend } = JSON.parse(readFileSync(new URL(`profiles/${f}`, root), "utf8")) as { recommend: string[] };
    for (const id of recommend) assert.ok(ids.has(id), `profiles/${f}: ${id} is not in catalog.json`);
  }
});

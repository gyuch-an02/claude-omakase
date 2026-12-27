// Guards what the prompt hook offers on the labelled prompts. The floors sit a little under the
// measured numbers (docs/hooks.md), because the committed catalog changes with every release.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { evaluateOffers } from "./eval-offers.mjs";

const rows = JSON.parse(readFileSync(new URL("prompts.json", import.meta.url), "utf8"));

test("prompt set: both splits cover both languages, offers and silence", () => {
  assert.equal(new Set(rows.map((r) => r.prompt)).size, rows.length, "no prompt twice");
  for (const split of ["tune", "blind"]) {
    for (const lang of ["en", "ko"]) {
      const part = rows.filter((r) => r.split === split && r.lang === lang);
      assert.ok(part.filter((r) => r.accept.length > 0).length >= 20, `${split}/${lang} offers`);
      assert.ok(part.filter((r) => r.accept.length === 0).length >= 20, `${split}/${lang} silent`);
    }
  }
});

for (const [split, floor] of Object.entries({
  tune: { recall: 0.5, precision: 0.88, falseOffers: 0.04 },
  blind: { recall: 0.25, precision: 0.85, falseOffers: 0.03 },
})) {
  test(`offers on the ${split} prompts stay above the floor`, async () => {
    const r = await evaluateOffers(split);
    const wrong = r.wrong.map((w) => `${w.offered} <- ${w.prompt}`).join("\n");
    assert.ok(r.right / r.should >= floor.recall, `recall ${r.right}/${r.should}`);
    assert.ok(r.right / r.offers >= floor.precision, `precision ${r.right}/${r.offers}\n${wrong}`);
    assert.ok(r.falseOffers / r.quiet <= floor.falseOffers, `false offers ${r.falseOffers}/${r.quiet}\n${wrong}`);
  });
}

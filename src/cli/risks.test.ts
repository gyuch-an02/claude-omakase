import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { displayWidth } from "./check.js";
import { describeRisk, riskRules } from "./risks.js";

const source = readFileSync(new URL("../safety.ts", import.meta.url), "utf8");
const rules = new Set([...source.matchAll(/(?:flag\(|\brule: )"([\w-]+)"/g)].map((m) => m[1]!));

test("risks: every rule of the safety check has plain words, and none is left over", () => {
  assert.ok(rules.size >= 12);
  assert.deepEqual([...rules].sort(), [...riskRules].sort());
});

test("risks: labels are short and nobody has to know what a line, script or shell is", () => {
  for (const rule of [...rules, "a-rule-added-later"]) {
    for (const severity of ["critical", "warning"] as const) {
      for (const korean of [false, true]) {
        const { label, harm, does } = describeRisk({ rule, severity }, korean);
        assert.ok(displayWidth(label) <= 27, label);
        for (const text of [label, harm, does]) {
          assert.doesNotMatch(text, /\b(lines?|scripts?|shell|exfil\w*|pattern matched)\b|줄|스크립트|셸/i);
          assert.equal(/\p{Script=Hangul}/u.test(text), korean, text);
        }
      }
    }
  }
});

test("risks: a warning is worded milder than a refusal", () => {
  for (const rule of rules) {
    const warning = describeRisk({ rule, severity: "warning" });
    assert.notEqual(warning.label, describeRisk({ rule, severity: "critical" }).label);
    assert.doesNotMatch(warning.label + warning.harm, /risk|If you use this skill/);
    assert.doesNotMatch(describeRisk({ rule, severity: "warning" }, true).label, /위험/);
  }
});

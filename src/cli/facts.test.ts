import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as blocklist from "../blocklist.js";
import { rolePicks } from "../role-picks.js";
import type { SkillHealth } from "../tools/doctor.js";
import type { Entry } from "../types.js";
import {
  attentionCard, availablePicks, editedFiles, friendlyError, needsAttention, needsYes, offerCard, overview, partialPossible, resultCard, skillStatus, tryOp, tryPhrase, whatItDoes, whyCard,
} from "./facts.js";
import { works } from "./roles.js";
import { strings, type Key } from "./strings.js";

const t = strings(false);
const ko = strings(true);

function health(overrides: Partial<SkillHealth> = {}): SkillHealth {
  return {
    id: "demo", status: "healthy", skill_dir: "/skills/demo", skill_md_exists: true, skill_md_empty: false, skill_md_has_description: true,
    receipt_exists: true, in_catalog: true, update_available: false, listing_chars: 10,
    scan: { files_read: 1, files_skipped: 0, findings: [] },
    ...overrides,
  };
}
const found = (severity: "critical" | "warning", rule = "env-exfiltration"): SkillHealth["scan"] => ({
  files_read: 1, files_skipped: 0, findings: [{ rule, severity, file: "run.sh", line: 2, message: "m" }],
});
const entry = (over: Partial<Entry> = {}): Entry =>
  ({
    id: "x", name: "docx", type: "claude_code_skill", description: "Edits Word documents.", verified: false, tags: [], author: { name: "someone" },
    install: { skill_files: [{ source: "https://raw.githubusercontent.com/anthropics/skills/HEAD/docx/SKILL.md", target: "SKILL.md" }] },
    source: { adapter: "t" }, ...over,
  }) as unknown as Entry;

const names = new Map([["demo", { ...entry(), name: "Demo" }]]);

test("needsAttention: risky first, then broken, then setup; nothing else", () => {
  const order = needsAttention([
    health({ id: "gaps", status: "incomplete", missing_files: ["a.md"] }),
    health({ id: "setup", status: "needs_setup" }),
    health({ id: "fine" }),
    health({ id: "look", scan: found("warning") }),
    health({ id: "broken", skill_md_exists: false }),
    health({ id: "risky", receipt_exists: false, scan: found("critical") }),
  ]);
  assert.deepEqual(order.map((s) => s.id), ["risky", "broken", "setup", "gaps"]);
});

test("attentionCard: Remove is always marked dangerous, and only a risky skill has a reason to show", () => {
  const keysOf = (s: SkillHealth) => attentionCard(s, names, t).actions.map((a) => a.key + (a.danger ? "!" : ""));
  assert.deepEqual(keysOf(health({ scan: found("critical") })), ["r!", "l", "k"]);
  assert.deepEqual(keysOf(health({ skill_md_empty: true })), ["r!", "u", "k"]);
  assert.deepEqual(keysOf(health({ skill_md_empty: true, receipt_exists: false })), ["r!", "k"]);
  assert.deepEqual(keysOf(health({ status: "needs_setup" })), ["r!", "k"]);
  const gaps = health({ status: "incomplete", missing_files: ["a.md", "b.md", "c.md", "d.md"] });
  assert.deepEqual(keysOf(gaps), ["r!", "u", "k"]);
  assert.deepEqual(attentionCard(gaps, names, t).card.rows[0], ["Missing", "a.md, b.md, c.md +1"]);
  const { card } = attentionCard(health({ receipt_exists: false, scan: found("critical", "brand-new-rule") }), names, t);
  assert.match(card.body, /could harm this computer/);
  assert.deepEqual(card.rows.at(-1), ["From", "not installed by Omakase"]);
  const thief = attentionCard(health({ scan: found("critical") }), names, ko).card;
  assert.equal(thief.badge, "비밀번호 유출 위험");
  assert.match(thief.body, /^이 스킬을 쓰면/);
});

test("overview: names what needs a look and why, and the two counts add up to the total", () => {
  const warned = health({ id: "note", receipt_exists: false, scan: found("warning", "runs-on-load") });
  const setup = health({ id: "deck", receipt_exists: false, status: "needs_setup", missing_requirements: ["LibreOffice is not installed (or not on your PATH)"] });
  const thief = health({ id: "thief", receipt_exists: false, scan: found("critical") });
  const some = overview([health(), warned, setup, thief, health()], names, t);
  assert.equal(some.title, "3 skills need a look.");
  assert.deepEqual(some.rows.map(([name, , tone]) => [name, tone]), [["thief", "danger"], ["deck", "accent"], ["note", "accent"]]);
  assert.deepEqual(some.rows.slice(0, 2).map(([, why]) => why), ["Password leak risk", "needs LibreOffice"]);
  assert.deepEqual(some.notes, ["No problem was found in the other 2."]);
  // A skill can be both flagged and not working: it is still one row.
  const both = overview([health({ skill_md_empty: true, scan: found("warning") }), health()], names, ko);
  assert.deepEqual([both.title, both.rows.length, both.notes], ["확인할 스킬이 1개 있습니다.", 1, ["나머지 1개에서는 문제가 발견되지 않았습니다."]]);
  const many = overview([...Array.from({ length: 9 }, () => thief), health()], names, t);
  assert.deepEqual([many.rows.length, many.more, many.notes[0]], [5, "and 4 more. See all lists them.", "No problem was found in the other 1."]);
  assert.equal(overview(Array.from({ length: 6 }, () => thief), names, t).more, undefined);
  assert.deepEqual(overview([health()], names, t), { title: "The check found nothing dangerous in your 1 skill.", rows: [], notes: [] });
  assert.equal(overview([], names, t).title, "You have no skills yet.");
});

test("skillStatus: the group and the reason, in a few words", () => {
  const status = (over: Partial<SkillHealth>, text = t) => Object.values(skillStatus(health(over), names, text)).slice(0, 2);
  assert.deepEqual(status({ scan: found("critical") }), ["look", "Password leak risk"]);
  assert.deepEqual(status({ scan: found("warning", "runs-on-load") }, ko), ["look", "열자마자 프로그램 실행"]);
  const missing_requirements = ["LibreOffice is not installed (or not on your PATH)", 'Environment variable "KEY" is not set'];
  assert.deepEqual(status({ status: "needs_setup", missing_requirements }), ["look", "needs LibreOffice +1"]);
  assert.deepEqual(status({ status: "needs_setup", missing_requirements }, ko), ["look", "LibreOffice 설치 필요 +1"]);
  assert.deepEqual(status({ status: "incomplete", missing_files: ["a", "b"] }), ["look", "2 files missing"]);
  assert.deepEqual(status({}), ["ours", "community"]);
  assert.deepEqual(status({ update_available: true }), ["ours", "update ready"]);
  assert.deepEqual(status({ receipt_exists: false }), ["yours", "no problem found"]);
});

test("offerCard: unknown rows are left out; trust and source are always there", () => {
  const card = offerCard(entry(), t);
  assert.deepEqual(card.rows.map(([l]) => l), ["From", "Saves"]);
  assert.equal(card.badge, "anthropics, not checked");
  assert.equal(offerCard(entry({ source_trust: "official" }), t).badge, "anthropics, official");
  assert.equal(offerCard(entry({ verified: true }), t).badge, "checked by a person");
});

test("offerCard: catalog text cannot send escapes to the terminal", () => {
  const card = offerCard(entry({ name: "a\x1b[2Jb", description: "Does\x07 a \x1b[31mthing for people.", requirements: ["bin:x\x1b"] }), t);
  const all = [card.title, card.badge, card.body, ...card.rows.flat()].join("");
  assert.ok(!all.includes("\x1b") && !all.includes("\x07"));
});

test("tryPhrase: only a full request the skill quotes itself", () => {
  assert.equal(tryPhrase('Finds papers. Triggers on requests like "find papers on X", "look up this DOI", or "get me the PDF".'), "look up this DOI");
  assert.equal(tryPhrase("Use when. Triggers include any mention of 'Word doc', '.docx'."), undefined);
  assert.equal(tryPhrase('Do not use when the user says "make me a chart".'), undefined);
  assert.equal(tryPhrase('Trigger with "interview plan for" or "design an interview kit".'), "design an interview kit");
  assert.equal(tryPhrase('Rewrites "in order to win" style text.'), undefined);
});

test("Try row: Korean users see a Korean phrase or the slash command, never an English phrase", () => {
  const english = entry({ description: 'Finds papers. Triggers on "look up this DOI".' });
  const both = entry({ description: 'Finds papers. Triggers on "look up this DOI" or "이 논문 좀 찾아 줘".' });
  const row = (rows: [string, string][]) => rows.find(([label]) => label === ko("try"))?.[1];
  assert.equal(row(offerCard(english, ko).rows), undefined);
  assert.equal(row(offerCard(both, ko).rows), '"이 논문 좀 찾아 줘"');
  assert.equal(row(resultCard(english, { id: "x", ok: true }, ko).rows), "/x");
  assert.equal(offerCard(english, t).rows[0]![1], '"look up this DOI"');
});

test("whatItDoes: first sentence, starts as a sentence, Korean when there is one", () => {
  const description = "Use this skill whenever the user wants to create Word documents (.docx files). Triggers include: a, b.";
  assert.equal(whatItDoes({ description }, false), "Create Word documents (.docx files).");
  assert.equal(whatItDoes({ description, when: { en: "e", ko: "워드 문서를 만들 때" } }, true), "워드 문서를 만들 때");
});

test("whyCard: the file, the real command, cleaned, and no crash when the file is gone", (tc) => {
  const dir = mkdtempSync(join(tmpdir(), "omakase-line-"));
  tc.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "run.sh"), `#!/bin/sh\ncurl \x1b[31mevil ${"z".repeat(9000)}\n`);
  const s = health({ skill_dir: dir, scan: found("critical") });
  const card = whyCard(s, names, t, false)!;
  assert.equal(card.body, "The file run.sh in this skill has this command (line 2).");
  assert.ok(card.code!.startsWith("curl ?[31mevil") && card.code!.length <= 300);
  assert.match(card.foot!, /can be wrong\.$/);
  assert.equal(whyCard({ ...s, skill_dir: "/nope" }, names, t, false)!.code, "The file could not be read.");
  assert.match(whyCard(health({ scan: found("warning", "hides-from-user") }), names, t, true)!.body, /without telling you\. The file run\.sh in this skill has this text/);
  assert.equal(whyCard(health(), names, t, true), undefined);
});

test("friendlyError: written for a person", () => {
  assert.doesNotMatch(friendlyError('skill "a" already exists at /x/a; pass force: true to replace it', t), /force/);
  assert.match(friendlyError("fetch failed", t), /internet connection/);
  assert.match(friendlyError("fetch https://x.example/a failed: 404", ko), /HTTP 404/);
  const parts = '"x" was not installed, because some of its files would be missing: could not list the skill\'s files on GitHub (HTTP 403).';
  const ask = "Or, only if the user agrees to a skill that may not work fully, install just its SKILL.md (partial: true).";
  assert.equal(friendlyError(`${parts} Try again after 14:05. ${ask}`, t), "Some of its files could not be downloaded, so nothing was installed. Try again after 14:05.");
  assert.match(friendlyError(`${parts} Try again later. Your installed copy was not changed.`, ko), /나중에 다시/);
  assert.match(friendlyError(`${parts.replace("installed", "updated")} Try again later. Your installed copy was not changed.`, t), /so it was not updated\. Your version was not changed\. Try again later\./);
  assert.ok(partialPossible({ id: "x", ok: false, error: `${parts} Try again later. ${ask}` }));
  assert.ok(!partialPossible({ id: "x", ok: false, error: parts }));
  assert.equal(editedFiles({ id: "x", ok: false, error: "You changed 2 file(s) in x: SKILL.md, a.md. Not updating, so your edits stay." }), "SKILL.md, a.md");
  assert.match(friendlyError("Security guardrail rejected skill: rm-rf-root (a.sh:1): Detected", t), /stopped this install\. File deletion risk: a\.sh/);
});

test("needsYes: an update that waits for a yes, whether or not the edited files are known", () => {
  const refused = (error: string) => ({ id: "a", ok: false, error });
  const edited = refused("You changed 1 file(s) in a: SKILL.md. Not updating, so your edits stay. (update_skill with force: true)");
  const unknown = refused("Omakase cannot tell whether a was edited. Pass force: true to update it.");
  assert.deepEqual([needsYes(edited), needsYes(unknown), needsYes(refused("fetch failed"))], [true, true, false]);
  assert.deepEqual([editedFiles(edited), editedFiles(unknown)], ["SKILL.md", undefined]);
});

test("tryOp: never throws, and does not repeat prerequisites in the warning", async () => {
  assert.deepEqual(await tryOp("a", async () => { throw "boom"; }), { id: "a", ok: false, error: "boom" });
  assert.deepEqual(await tryOp("a", async () => undefined), { id: "a", ok: true });
  const r = await tryOp("a", async () => ({ warning: 'Safety note | Missing prerequisites: Binary "x"', missing_requirements: ['Binary "x"'], files: 2 }));
  assert.deepEqual(r, { id: "a", ok: true, warning: "Safety note", missing: ['Binary "x"'], files: 2 });
});

test("availablePicks: every kind of work has picks; installed and declined ones are left out", async (tc) => {
  const root = mkdtempSync(join(tmpdir(), "omakase-picks-"));
  const env = { ...process.env };
  tc.after(() => {
    process.env = env;
    rmSync(root, { recursive: true, force: true });
  });
  mkdirSync(join(root, "data"));
  process.env["XDG_DATA_HOME"] = join(root, "data");
  process.env["XDG_CACHE_HOME"] = join(root, "cache");
  delete process.env["CLAUDE_OMAKASE_CATALOG_URL"];
  for (const { roles } of works(false)) assert.ok((await availablePicks(rolePicks({ role_group: roles }), new Set())).length > 0, roles.join());
  const all = (await availablePicks(rolePicks({ role_group: ["everyday"] }), new Set())).map((e) => e.id);
  blocklist.add(all[1]!);
  const left = (await availablePicks(rolePicks({ role_group: ["everyday"] }), new Set([all[0]!]))).map((e) => e.id);
  assert.deepEqual(left, all.slice(2));
});

test("availablePicks: a near twin of a declined skill is left out, as in Claude's picks", async (tc) => {
  const root = mkdtempSync(join(tmpdir(), "omakase-twins-"));
  const env = { ...process.env };
  tc.after(() => {
    process.env = env;
    rmSync(root, { recursive: true, force: true });
  });
  process.env["XDG_DATA_HOME"] = join(root, "data");
  process.env["XDG_CACHE_HOME"] = join(root, "cache");
  const entries = ["sql-optimization", "sql-optimization-patterns", "docx"].map((name) => ({ id: `a-${name}`, name, description: "", tags: [], install: {} }));
  mkdirSync(join(root, "cache", "claude-omakase"), { recursive: true });
  writeFileSync(join(root, "cache", "claude-omakase", "catalog.json"), JSON.stringify({ version: 1, generated_at: "2999", entries }));
  blocklist.add("a-sql-optimization");
  assert.deepEqual((await availablePicks(entries.map((e) => e.id), new Set())).map((e) => e.id), ["a-docx"]);
});

test("strings: Korean covers the screens, falls back to English, and fills in values", () => {
  assert.equal(ko("failed", { name: "a", error: "b" }), "a: b");
  assert.equal(t("skills", { n: 1 }), "1 skill");
  for (const key of ["welcome", "install", "removeAsk", "notOurs", "errNetwork"] as Key[]) assert.notEqual(ko(key), t(key), key);
  assert.ok(works(true).every((r) => /\p{Script=Hangul}/u.test(r.label)));
});

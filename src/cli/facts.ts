// What the TUI says about a skill and what it offers to do. No drawing here.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as blocklist from "../blocklist.js";
import { load as loadCatalog } from "../catalog/cache.js";
import { parseFrontmatter, readFrontmatterScalar } from "../adapters/github-skills.js";
import { willMirrorDirectory } from "../installer/code-skills.js";
import { claudeCodeSkillsDir } from "../paths.js";
import type { SkillHealth } from "../tools/doctor.js";
import type { Entry } from "../types.js";
import { clean, shortPath } from "./check.js";
import { describeRisk } from "./risks.js";
import { plainTitle } from "./roles.js";
import type { Key, Text } from "./strings.js";

export type Tone = "plain" | "good" | "accent" | "danger";
export interface Card {
  title: string;
  badge: string;
  tone: Tone;
  body: string;
  /** Text from a skill's file, set apart from ours, and what we say about it. */
  code?: string;
  foot?: string;
  rows: [label: string, value: string][];
}
export interface Action {
  key: string;
  label: string;
  /** Deletes or replaces something: never the highlighted choice. */
  danger?: boolean;
  /** Shown on a second line, under the note. */
  below?: boolean;
}

const oneLine = (s: string): string => clean(s.replace(/\s+/g, " ").trim());

/** The first sentence of the description, without "Use this skill whenever the user wants to". */
export function whatItDoes(e: Pick<Entry, "description" | "when">, korean: boolean): string {
  if (korean && e.when?.ko) return oneLine(e.when.ko);
  // Only when a verb follows, so the sentence never starts in the middle.
  const body = oneLine(e.description).replace(
    /^use (this skill |it )?(whenever|when|if|any ?time) (the )?(user|you) (wants?|needs?|asks?|requests?) (you )?to /i,
    ""
  );
  const first = /^.{20,}?[.!?](?=\s)/.exec(body)?.[0] ?? body;
  return first.charAt(0).toUpperCase() + first.slice(1);
}

/** A sentence the skill itself lists as something a person would say. Never made up. For Korean users, only a Korean one. */
export function tryPhrase(description: string, korean = false): string | undefined {
  for (const sentence of oneLine(description).split(/(?<=[.!?])\s/)) {
    const cue = /\b(triggers?|says?|asks?|requests?|phrases?)\b/i.exec(sentence);
    if (!cue || /\b(not|don't|never)\b/i.test(sentence)) continue;
    for (const m of sentence.slice(cue.index).matchAll(/["“]([^"“”]{8,60})["”]|(?<=[\s(])'([^']{8,60})'/g)) {
      const phrase = (m[1] ?? m[2] ?? "").replace(/[,.]$/, "").trim();
      // At least three words, no "find papers on X" placeholder, no unfinished "interview plan for".
      if (phrase.split(" ").length >= 3 && !/\b(?:for|to|of|on|in|with|about|the|an?|and)$|\b[XYZ]\b|[<>[\]{}]|\.\.\.|…/.test(phrase) && (!korean || /\p{Script=Hangul}/u.test(phrase))) return phrase;
    }
  }
  return undefined;
}

function publisher(e: Pick<Entry, "author" | "install">): { who: string; repo?: string } {
  const m = /^https:\/\/raw\.githubusercontent\.com\/([^/]+)\/([^/]+)\//.exec(e.install.skill_files?.[0]?.source ?? "");
  return m ? { who: clean(m[1]!), repo: clean(`github.com/${m[1]}/${m[2]}`) } : { who: clean(e.author.name) };
}

export const entryTitle = (e: Entry, t: Text): string => plainTitle(e.id, t.korean) ?? oneLine(e.name);

const trust = (e: Pick<Entry, "verified" | "source_trust" | "author" | "install">, t: Text): string =>
  e.verified ? t("checked") : e.source_trust === "official" ? t("official", { who: publisher(e).who }) : t("stCommunity");

/** A skill on offer. Rows that are not known are left out. */
export function offerCard(e: Entry, t: Text): Card {
  const { who, repo } = publisher(e);
  const example = tryPhrase(e.description, t.korean);
  const count = e.install.skill_files?.length ?? 0;
  const dir = shortPath(claudeCodeSkillsDir());
  const saves = willMirrorDirectory(e) ? t("wholeFolder", { dir }) : count === 1 ? t("oneFile", { dir }) : count > 1 ? t("files", { n: count, dir }) : undefined;
  const rows: [Key, string | undefined][] = [
    ["try", example && `"${example}"`],
    ["needs", e.requirements?.length ? clean(e.requirements.map((r) => r.replace(/^(bin|env):/, "")).join(", ")) : undefined],
    ["from", repo],
    ["saves", saves],
  ];
  return {
    title: entryTitle(e, t),
    badge: e.verified ? t("checked") : t(e.source_trust === "official" ? "official" : "community", { who }),
    tone: e.verified || e.source_trust === "official" ? "good" : "plain",
    body: whatItDoes(e, t.korean),
    rows: rows.flatMap(([k, v]) => (v ? [[t(k), v] as [string, string]] : [])),
  };
}

export interface OpResult {
  id: string;
  ok: boolean;
  error?: string;
  warning?: string;
  missing?: string[];
  setupHints?: string[];
  files?: number;
  /** Where the user's own version was copied before it was removed or replaced. */
  backup?: string;
  /** An update that found nothing new. */
  same?: boolean;
}

// Run one install, update or removal without ever throwing, so a network or
// permission error becomes something to show instead of the end of the session.
export async function tryOp(id: string, op: (id: string) => Promise<unknown>): Promise<OpResult> {
  const texts = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.trim() !== "") : []);
  try {
    const res = ((await op(id)) ?? {}) as Record<string, unknown>;
    const missing = texts(res["missing_requirements"]);
    const setupHints = texts(res["setup_hints"]);
    // The missing prerequisites are repeated inside the warning.
    const warning = texts(String(res["warning"] ?? "").split(" | ")).filter((w) => !w.startsWith("Missing prerequisites:")).join(" ");
    return {
      id,
      ok: true,
      ...(warning ? { warning } : {}),
      ...(missing.length > 0 ? { missing } : {}),
      ...(setupHints.length > 0 ? { setupHints } : {}),
      ...(typeof res["files"] === "number" ? { files: res["files"] } : {}),
      ...(typeof res["backup_dir"] === "string" ? { backup: res["backup_dir"] } : {}),
      ...(res["updated"] === false ? { same: true } : {}),
    };
  } catch (e) {
    return { id, ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/** The install failed only because some files could not be had; SKILL.md alone is possible if the person wants that. */
export const partialPossible = (r: OpResult): boolean => /\(partial: true\)/.test(r.error ?? "");

/** The files the person edited, when that is why an update was refused. */
export const editedFiles = (r: OpResult): string | undefined => /^You changed \d+ file\(s\) in .*?: (.*)\. Not updating/s.exec(r.error ?? "")?.[1];

/** The update waits for the person's yes: files were edited, or an old receipt cannot tell. */
export const needsYes = (r: OpResult): boolean => /\bforce: true\b/.test(r.error ?? "");

// The tools word their errors for Claude; a person can't "pass force: true".
export function friendlyError(error: string, t: Text): string {
  const parts = /some of its files would be missing: .*\. (?:Try again after (\d\d:\d\d)|Try again later|Get it from (\S+))\./s.exec(error);
  if (parts) {
    const [, time, url] = parts;
    return `${t(/^"[^"]*" was not updated/.test(error) ? "errPartsKept" : "errParts")} ${time ? t("againAfter", { time }) : url ? t("getFrom", { url: oneLine(url) }) : t("againLater")}`;
  }
  const denied = /^No permission to change files in (.+?)\. Check that|^Can't write to (.+?), where Omakase/s.exec(error);
  if (denied) return t("errPermission", { path: shortPath((denied[1] ?? denied[2])!) });
  if (/^fetch failed$|^Could not reach |^The download took too long|timeout|ENOTFOUND|ECONNREFUSED/i.test(error)) return t("errNetwork");
  const http = /^fetch \S+ failed: (\d+)/.exec(error);
  if (http) return t("errHttp", { code: http[1]! });
  const exists = /already exists at (.+); pass force: true/.exec(error);
  if (exists) return t("errExists", { path: shortPath(exists[1]!) });
  const safety = /^Security guardrail rejected skill: ([\w-]+) \((.*?):\d+\)/s.exec(error);
  if (safety) return t("errSafety", { risk: describeRisk({ rule: safety[1]!, severity: "critical" }, t.korean).label, file: oneLine(safety[2]!) });
  return oneLine(error);
}

export const friendlyWarning = (warning: string, t: Text): string =>
  /installed SKILL\.md only/.test(warning) ? t("partial") : oneLine(warning);

const missingText = (m: string, t: Text, asked: { bin: Key; env: Key } = { bin: "notFound", env: "notSet" }): string => {
  const bin = /^(?:The program "(.+)"|(LibreOffice)) is not installed/.exec(m)?.slice(1).find(Boolean);
  const env = /^Environment variable "(.+)" is not set$/.exec(m)?.[1];
  return clean(bin ? t(asked.bin, { name: bin }) : env ? t(asked.env, { name: env }) : m);
};

export function resultCard(e: Entry, r: OpResult, t: Text): Card {
  const title = entryTitle(e, t);
  if (!r.ok) return { title, badge: t("notInstalled"), tone: "danger", body: friendlyError(r.error ?? "", t) + (partialPossible(r) ? ` ${t("partialOffer")}` : ""), rows: [] };
  let description = e.description;
  try {
    const md = readFileSync(join(claudeCodeSkillsDir(), e.id, "SKILL.md"), "utf8");
    description = readFrontmatterScalar(parseFrontmatter(md), "description") ?? description;
  } catch {
    // fall back to the catalog's copy
  }
  const example = tryPhrase(description, t.korean);
  const dir = shortPath(claudeCodeSkillsDir());
  return {
    title,
    badge: t("installed"),
    tone: "good",
    body: t("nextSession"),
    rows: [
      // Claude Code names the command after the skill's folder.
      [t("try"), example ? `"${example}"` : `/${clean(e.id)}`],
      ...(r.missing ?? []).map((m): [string, string] => [t("needs"), missingText(m, t)]),
      ...(r.setupHints ?? []).map((h): [string, string] => [t("setup"), oneLine(h)]),
      ...(r.warning ? [[t("note"), friendlyWarning(r.warning, t)] as [string, string]] : []),
      ...(r.files ? [[t("saves"), t(r.files === 1 ? "oneFile" : "files", { n: r.files, dir })] as [string, string]] : []),
    ],
  };
}

type Finding = SkillHealth["scan"]["findings"][number];
const critical = (s: SkillHealth) => s.scan.findings.filter((f) => f.severity === "critical");
const isBroken = (s: SkillHealth): boolean => !s.skill_md_exists || s.skill_md_empty;
export const canUpdate = (s: SkillHealth): boolean => s.receipt_exists && s.in_catalog;

/** Skills to go through one at a time: risky lines, then broken, missing setup, missing files. */
export function needsAttention(skills: SkillHealth[]): SkillHealth[] {
  const rank = (s: SkillHealth): number => (critical(s).length > 0 ? 0 : isBroken(s) ? 1 : s.status === "needs_setup" ? 2 : s.status === "incomplete" ? 3 : 4);
  return skills.filter((s) => rank(s) < 4).sort((a, b) => rank(a) - rank(b));
}

export type Names = Map<string, Pick<Entry, "name" | "verified" | "source_trust" | "author" | "install">>;
/** An install from the catalog goes by its catalog name; anything else by its folder. */
export const skillName = (s: SkillHealth, names: Names, t: Text): string =>
  oneLine((s.receipt_exists && (plainTitle(s.id, t.korean) ?? names.get(s.id)?.name)) || s.id);

const missingFiles = ({ missing_files: files = [] }: SkillHealth): string =>
  oneLine(files.slice(0, 3).join(", ")) + (files.length > 3 ? ` +${files.length - 3}` : "");

export function attentionCard(s: SkillHealth, names: Names, t: Text): { card: Card; actions: Action[] } {
  const [first, ...rest] = critical(s);
  const title = skillName(s, names, t);
  const from: [string, string] = [t("from"), t(s.receipt_exists ? "byOmakase" : "notByOmakase")];
  const remove: Action = { key: "r", label: t("remove"), danger: true };
  const keep: Action = { key: "k", label: t("keep") };
  if (first) {
    const { label, harm } = describeRisk(first, t.korean);
    return {
      card: { title, badge: label, tone: "danger", body: harm, rows: [...also(first, rest, t), from] },
      actions: [remove, { key: "l", label: t("seeWhy") }, keep],
    };
  }
  if (isBroken(s)) {
    return {
      card: { title, badge: t("brokenBadge"), tone: "danger", body: t(s.skill_md_exists ? "emptyMd" : "missingMd"), rows: [from] },
      actions: [remove, ...(canUpdate(s) ? [{ key: "u", label: t("again") }] : []), keep],
    };
  }
  if (s.status === "incomplete") {
    return {
      card: { title, badge: t("gapsBadge"), tone: "plain", body: t("gapsBody"), rows: [[t("missing"), missingFiles(s)], from] },
      actions: [remove, ...(canUpdate(s) ? [{ key: "u", label: t("again") }] : []), keep],
    };
  }
  return {
    card: {
      title,
      badge: t("setupBadge"),
      tone: "plain",
      body: t("setupBody"),
      rows: [
        ...(s.missing_requirements ?? []).map((m): [string, string] => [t("needs"), missingText(m, t)]),
        ...(s.setup_hints ?? []).map((h): [string, string] => [t("setup"), oneLine(h)]),
        from,
      ],
    },
    actions: [remove, keep],
  };
}

/** Other dangers in the same skill; the same one in more places is not repeated. */
function also(first: Finding, rest: Finding[], t: Text): [string, string][] {
  const label = (x: Finding): string => describeRisk(x, t.korean).label;
  const others = [...new Set(rest.map(label))].filter((l) => l !== label(first));
  return others.length > 0 ? [[t("also"), others.join(", ")]] : [];
}

/** Why the scan pointed at a skill: the file, the command in it, and what such a command does. */
export function whyCard(s: SkillHealth, names: Names, t: Text, withHarm: boolean): Card | undefined {
  const [first, ...rest] = s.scan.findings;
  if (!first) return undefined;
  const { label, harm, does, prose } = describeRisk(first, t.korean);
  const n = first.line ?? 1;
  let code: string;
  try {
    code = oneLine(readFileSync(join(s.skill_dir, first.file), "utf8").split(/\r?\n/)[n - 1] ?? "").slice(0, 300);
  } catch {
    code = t("noFile");
  }
  return {
    title: skillName(s, names, t),
    badge: label,
    tone: first.severity === "critical" ? "danger" : "accent",
    body: (withHarm ? harm + " " : "") + t(prose ? "whyText" : "whyCommand", { file: clean(first.file), n: String(n) }),
    code,
    foot: `${does} ${t("canBeWrong")}`,
    rows: also(first, rest, t),
  };
}

export interface Overview {
  title: string;
  /** Name, reason and its colour of each skill to look at. */
  rows: [string, string, Tone][];
  more?: string;
  notes: string[];
}

const MAX_ROWS = 6;

/** The home screen: which skills need a look and why, then what the checks can honestly say about the others. */
export function overview(skills: SkillHealth[], names: Names, t: Text): Overview {
  if (skills.length === 0) return { title: t("emptyCounter"), rows: [], notes: [] };
  const urgent = needsAttention(skills);
  const look = [...urgent, ...skills.filter((s) => !urgent.includes(s) && s.scan.findings.length > 0)];
  const shown = look.length > MAX_ROWS ? look.slice(0, MAX_ROWS - 1) : look;
  const rest = skills.length - look.length;
  const updates = skills.filter((s) => canUpdate(s) && s.update_available).length;
  return {
    title: look.length > 0 ? t("needLook", { n: look.length }) : t("allClear", { n: rest }),
    rows: shown.map((s) => {
      const { text, tone } = skillStatus(s, names, t);
      return [skillName(s, names, t), text, tone];
    }),
    ...(shown.length < look.length ? { more: t("more", { n: look.length - shown.length }) } : {}),
    notes: [...(look.length > 0 && rest > 0 ? [t("rest", { n: rest })] : []), ...(updates > 0 ? [t("updates", { n: updates })] : [])],
  };
}

export type Group = "look" | "ours" | "yours";

/** Which group of the list a skill belongs to, and why, in a few words. */
export function skillStatus(s: SkillHealth, names: Names, t: Text): { group: Group; text: string; tone: Tone } {
  const look = (text: string, tone: Tone = "accent") => ({ group: "look" as const, text, tone });
  const [first] = s.scan.findings; // critical ones come first
  if (first?.severity === "critical") return look(describeRisk(first, t.korean).label, "danger");
  if (isBroken(s)) return look(t(s.skill_md_exists ? "stEmpty" : "stMissing"));
  if (s.status === "needs_setup") {
    const [need = "", ...more] = (s.missing_requirements ?? []).map((m) => missingText(m, t, { bin: "stNeeds", env: "stNeedsSet" }));
    return look(need + (more.length > 0 ? ` +${more.length}` : ""));
  }
  if (s.status === "incomplete") return look(t("stGaps", { n: s.missing_files?.length ?? 0 }));
  if (first) return look(describeRisk(first, t.korean).label);
  if (!s.receipt_exists) return { group: "yours", text: t("stClear"), tone: "plain" };
  if (canUpdate(s) && s.update_available) return { group: "ours", text: t("stUpdate"), tone: "good" };
  const e = names.get(s.id);
  return { group: "ours", text: e ? trust(e, t) : t("stGone"), tone: "plain" };
}

/** Catalog entries for these ids, without installed or declined ones; the starter pack when there are no ids. */
export async function availablePicks(ids: string[], installed: Set<string>): Promise<Entry[]> {
  const { entries } = await loadCatalog();
  const declined = blocklist.excluder(entries);
  const wanted = ids.length > 0 ? ids.map((id) => entries.find((e) => e.id === id)) : entries.filter((e) => e.tags.includes("starter-pack"));
  return wanted.filter((e): e is Entry => e !== undefined && !installed.has(e.id) && !declined?.(e));
}

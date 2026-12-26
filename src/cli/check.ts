// `npx claude-omakase check`: the bill for the skills already on the table.
// Read-only and local. Usage counts are left to Claude Code's own /skill-doctor.
import { homedir } from "node:os";
import { claudeCodeSkillsDir } from "../paths.js";
import { describeRisk } from "./risks.js";
import * as doctor from "../tools/doctor.js";

// Claude Code gives skill descriptions 1% of the context window by default and
// drops the least-used ones past that (code.claude.com/docs/en/skills).
const LISTING_BUDGET_TOKENS = 2000; // 1% of a 200K window

const tokens = (chars: number): number => Math.round(chars / 4);
const num = (n: number): string => n.toLocaleString("en-US");
// Skill ids, file names and catalog text are untrusted: no control or
// text-direction characters in the terminal.
export const clean = (s: string): string => s.replace(/[\p{Cc}\p{Bidi_Control}]/gu, "?");

// Terminal columns: Korean, Chinese, Japanese and emoji take two.
const WIDE = /[\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Emoji_Presentation}\u{FE0F}、-〿！-｠￠-￦]/u;
const segmenter = new Intl.Segmenter();
export const graphemes = (s: string): string[] => [...segmenter.segment(s)].map((g) => g.segment);
export const displayWidth = (s: string): number => graphemes(s).reduce((w, g) => w + (WIDE.test(g) ? 2 : 1), 0);

/** Shorten to `max` columns, marking the cut with "…". */
export function clip(s: string, max: number): string {
  if (displayWidth(s) <= max) return s;
  let out = "";
  let used = 1;
  for (const g of graphemes(s)) {
    used += displayWidth(g);
    if (used > max) break;
    out += g;
  }
  return out + "…";
}

/** The home folder as "~". */
export const shortPath = (path: string): string => {
  const home = homedir();
  return clean(path === home || path.startsWith(home + "/") || path.startsWith(home + "\\") ? "~" + path.slice(home.length) : path);
};

export function renderCheck(report: doctor.DoctorResult, skillsDir: string, columns = 80): string {
  const { skills } = report;
  const WIDTH = Math.max(30, Math.min(64, columns - 3));
  const row = (fullLabel: string, value: string): string => {
    const label = clip(fullLabel, WIDTH - value.length - 5);
    return `  ${label} ${".".repeat(Math.max(2, WIDTH - displayWidth(label) - value.length - 2))} ${value}`;
  };
  const wrap = (text: string, indent = "  "): string[] => {
    const out: string[] = [];
    let line = indent;
    for (const word of text.split(" ")) {
      if (line !== indent && displayWidth(line) + displayWidth(word) + 1 > WIDTH + 2) {
        out.push(line);
        line = indent;
      }
      line += (line === indent ? "" : " ") + word;
    }
    return [...out, line];
  };
  const rule = "  " + "-".repeat(WIDTH);
  const lines = ["", "  🍣 CHECK, PLEASE", `  ${shortPath(skillsDir)}`, rule];
  if (skills.length === 0) {
    lines.push("  No skills on the table yet.", "", ...wrap("The chef's pick: run \"npx claude-omakase tui\" and pick your kind of work to see where to start."), "");
    return lines.join("\n");
  }

  const listed = tokens(skills.reduce((sum, s) => sum + s.listing_chars, 0));
  const isCritical = (s: doctor.SkillHealth): boolean => s.scan.findings.some((f) => f.severity === "critical");
  const flagged = skills
    .filter((s) => s.scan.findings.length > 0)
    .sort((a, b) => Number(isCritical(b)) - Number(isCritical(a)));
  const filesSkipped = skills.reduce((sum, s) => sum + s.scan.files_skipped, 0);

  lines.push(
    row("Skills", num(skills.length)),
    row("Names and descriptions Claude carries", `~${num(listed)} tokens`),
    row("Files read for risky commands", num(skills.reduce((sum, s) => sum + s.scan.files_read, 0))),
    ...(filesSkipped > 0 ? [row("Skipped (large, linked, over the limit)", num(filesSkipped))] : []),
    row("Skills with a warning", num(flagged.length)),
    row("Broken / need setup / missing files", `${report.broken} / ${report.needs_setup} / ${report.incomplete}`),
    rule,
    "  Longest descriptions"
  );
  for (const s of [...skills].sort((a, b) => b.listing_chars - a.listing_chars).slice(0, 3)) {
    lines.push(row(`  ${clean(s.id)}`, `~${num(tokens(s.listing_chars))} tokens`));
  }

  if (flagged.length > 0) {
    lines.push(rule, "  What could go wrong");
    for (const s of flagged) {
      for (const f of s.scan.findings.slice(0, 3)) {
        const first = `${f.severity === "critical" ? "🔴" : "🟡"} ${clean(s.id)}: ${describeRisk(f).label}`;
        lines.push(...wrap(first), ...wrap(`${clean(f.file)}:${f.line ?? 1}`, "     "));
      }
      if (s.scan.findings.length > 3) lines.push(`     and ${s.scan.findings.length - 3} more in this skill`);
    }
  }

  const notReady = skills.filter((s) => s.status === "broken" || s.status === "needs_setup" || s.status === "incomplete");
  if (notReady.length > 0) {
    lines.push(rule, "  Not fully working");
    for (const s of notReady) {
      const missing = s.missing_files ?? [];
      const why =
        s.status === "broken"
          ? ["Its SKILL.md is missing or empty."]
          : s.status === "incomplete"
            ? [`These files are missing, so parts may not work: ${missing.slice(0, 3).join(", ")}${missing.length > 3 ? ` and ${missing.length - 3} more` : ""}.`]
            : [...(s.missing_requirements ?? []), ...(s.setup_hints ?? []).map((h) => `Set up ${h}`)];
      lines.push(`  ${clean(s.id)}`, ...why.flatMap((w) => wrap(clean(w), "     ")));
    }
  }

  lines.push(rule, "  The chef's pick");
  const broken = skills.find((s) => s.status === "broken");
  const unready = skills.find((s) => s.status === "needs_setup");
  if (flagged[0] && isCritical(flagged[0])) {
    lines.push(...wrap(`Check ${clean(flagged[0].id)} before you use it again. "npx claude-omakase tui" shows the reason.`));
  } else if (broken) {
    lines.push(...wrap(`Reinstall or remove ${clean(broken.id)}: its SKILL.md is missing or empty.`));
  } else if (unready) {
    lines.push(...wrap(`Finish setting up ${clean(unready.id)}: see "Not fully working" above.`));
  } else if (notReady[0]) {
    lines.push(...wrap(`Download ${clean(notReady[0].id)} again with "npx claude-omakase tui": some of its files are missing.`));
  } else if (listed > LISTING_BUDGET_TOKENS) {
    lines.push(
      ...wrap(
        `Clear a few plates. By default Claude Code gives descriptions 1% of the context window (~${num(LISTING_BUDGET_TOKENS)} tokens of 200K) and drops the least-used past that. Run /skill-doctor in Claude Code to see which sit unused.`
      )
    );
  } else {
    lines.push("  Nothing to clear. Enjoy your meal.");
  }
  lines.push(
    "",
    ...wrap(
      "Token counts are estimates (4 characters each). The scan looks for known patterns, so a clean result does not prove a skill is safe. Plugin and project skills are not included. Nothing left this machine."
    ),
    ""
  );
  return lines.join("\n");
}

export async function runCheck(): Promise<void> {
  console.log(renderCheck(await doctor.handle({ save: false }), claudeCodeSkillsDir(), process.stdout.columns));
}

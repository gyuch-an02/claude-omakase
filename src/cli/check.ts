// `npx claude-omakase check`: the bill for the skills already on the table.
// Read-only and local. Usage counts are left to Claude Code's own /skill-doctor.
import { claudeCodeSkillsDir } from "../paths.js";
import * as doctor from "../tools/doctor.js";

// Claude Code gives skill descriptions 1% of the context window by default and
// drops the least-used ones past that (code.claude.com/docs/en/skills).
const LISTING_BUDGET_TOKENS = 2000; // 1% of a 200K window
const WIDTH = 64;

const tokens = (chars: number): number => Math.round(chars / 4);
const num = (n: number): string => n.toLocaleString("en-US");
// Skill ids and file names come from disk: no control characters in the terminal.
const clean = (s: string): string => s.replace(/\p{Cc}/gu, "?");

function row(fullLabel: string, value: string): string {
  const max = WIDTH - value.length - 5;
  const label = fullLabel.length > max ? fullLabel.slice(0, max - 1) + "…" : fullLabel;
  return `  ${label} ${".".repeat(Math.max(2, WIDTH - label.length - value.length - 2))} ${value}`;
}

export function renderCheck(report: doctor.DoctorResult, skillsDir: string): string {
  const { skills } = report;
  const rule = "  " + "-".repeat(WIDTH);
  const lines = ["", "  🍣 CHECK, PLEASE", `  ${clean(skillsDir)}`, rule];
  if (skills.length === 0) {
    lines.push("  No skills on the table yet.", "", "  The chef's pick: tell Claude what kind of work you do and ask", "  what to install first.", "");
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
    row("Skills with a line to look at", num(flagged.length)),
    row("Broken / missing a prerequisite", `${report.broken} / ${report.needs_setup}`),
    rule,
    "  Longest descriptions"
  );
  for (const s of [...skills].sort((a, b) => b.listing_chars - a.listing_chars).slice(0, 3)) {
    lines.push(row(`  ${clean(s.id)}`, `~${num(tokens(s.listing_chars))} tokens`));
  }

  if (flagged.length > 0) {
    lines.push(rule, "  Look at these lines yourself");
    for (const s of flagged) {
      for (const f of s.scan.findings.slice(0, 3)) {
        lines.push(`  ${f.severity === "critical" ? "🔴" : "🟡"} ${clean(s.id)}/${clean(f.file)}:${f.line ?? 1}`, `     ${f.message}`);
      }
      if (s.scan.findings.length > 3) lines.push(`     and ${s.scan.findings.length - 3} more in this skill`);
    }
  }

  lines.push(rule, "  The chef's pick");
  const broken = skills.find((s) => s.status === "broken");
  if (flagged[0] && isCritical(flagged[0])) {
    lines.push(`  Read ${clean(flagged[0].id)} before you use it again.`);
  } else if (broken) {
    lines.push(`  Reinstall or remove ${clean(broken.id)}: its SKILL.md is missing or empty.`);
  } else if (listed > LISTING_BUDGET_TOKENS) {
    lines.push(
      "  Clear a few plates. By default Claude Code gives descriptions 1% of",
      `  the context window (~${num(LISTING_BUDGET_TOKENS)} tokens of 200K) and drops the least-used`,
      "  past that. Run /skill-doctor in Claude Code to see which sit unused."
    );
  } else {
    lines.push("  Nothing to clear. Enjoy your meal.");
  }
  lines.push(
    "",
    "  Token counts are estimates (4 characters each). The scan looks for known",
    "  patterns, so a clean result does not prove a skill is safe. Plugin and",
    "  project skills are not included. Nothing left this machine.",
    ""
  );
  return lines.join("\n");
}

export async function runCheck(): Promise<void> {
  console.log(renderCheck(await doctor.handle(), claudeCodeSkillsDir()));
}

// Pretty rendering of skill recommendations for the chat surface.
//
// The MCP server has no terminal — its output is consumed by Claude, which
// renders Markdown in the chat. So "pretty" here means a clean Markdown table
// (for find/profile results) or a checkbox checklist (for starter-pack
// onboarding). Tools return these as a `rendered` string; the chef SKILL.md
// tells Claude to show it verbatim.

export interface RenderRow {
  id: string;
  name: string;
  description: string;
  verified?: boolean;
  tags?: string[];
  match_score?: number;
  /** Provenance, shown after the description ("community (unverified)"). */
  trust?: string;
}

const MAX_DESC = 80;

/** One line, no control characters (catalog text is untrusted), at most `max` long. */
export function clip(text: string, max = MAX_DESC): string {
  const oneLine = text.replace(/[\s\p{Cc}]+/gu, " ").trim();
  if (oneLine.length <= max) return oneLine;
  return oneLine.slice(0, max - 1).trimEnd() + "…";
}

// Escape the Markdown table cell separator so descriptions with "|" don't
// break the table layout.
function cell(text: string): string {
  return text.replace(/\|/g, "\\|");
}

/** Render rows as a GitHub-flavored Markdown table, most relevant first. */
export function renderSkillTable(rows: RenderRow[]): string {
  if (rows.length === 0) return "_No matches._";
  const header = "| ✓ | Skill | What it does | Tags |";
  const sep = "|---|---|---|---|";
  const lines = rows.map((r) => {
    const check = r.verified ? "✅" : "·";
    const tags = (r.tags ?? []).filter((t) => t !== "starter-pack").slice(0, 3).join(", ");
    // clip() collapses newlines a scraped name might carry; cell() escapes "|".
    return `| ${check} | **${cell(clip(r.name, 60))}** | ${cell(clip(r.description))} | ${cell(tags)} |`;
  });
  return [header, sep, ...lines].join("\n");
}

/**
 * Render rows as a checkbox checklist for starter-pack onboarding, so the user
 * can pick any subset. The first row is marked as the suggested starting point.
 */
export function renderChecklist(rows: RenderRow[]): string {
  if (rows.length === 0) return "_Your starter pack is complete._";
  return rows
    .map((r, i) => {
      const hint = i === 0 ? "  ← _best fit for your work_" : "";
      const trust = r.trust ? ` _(${r.trust})_` : "";
      return `- [ ] **${clip(r.name, 60)}** — ${clip(r.description, 200)}${trust}${hint}`;
    })
    .join("\n");
}

const COMPACT_DESC = 110;
// Boilerplate lead-ins that carry no information about WHAT the skill does
// ("Use this skill whenever the user wants to create, read, edit… Word documents").
const LEAD_IN = /^(use|invoke|trigger|activate)\s+(this\s+)?(skill|tool|agent)?\s*(whenever|when|if|to|for|any\s*time)?\s*(the\s+)?(user|you)?\s*(wants?\s+to|needs?\s+to|requests?\s+to|asks?\s+(you\s+)?to|is\s+asking\s+(you\s+)?to|asks?\s+for|wants?|needs?)?\s*[:,-]?\s*/i;

/** The part of a description that says what the skill does, clipped. */
export function pitch(description: string, max: number): string {
  const oneLine = description.replace(/\s+/g, " ").trim();
  const trimmed = oneLine.replace(LEAD_IN, "");
  return clip(trimmed.length >= 12 ? trimmed : oneLine, max);
}

/**
 * What a skill does, as a sentence for a person to read in a picker: the catalog's own
 * English + Korean "when" line if it has one, else the description. Unlike pitch(), the
 * lead-in only goes when a verb follows ("wants to create…"), so it never starts mid-sentence.
 */
export function summary(e: { description: string; when?: { en: string; ko: string } }): string {
  if (e.when?.en && e.when.ko) return `Use it ${clip(e.when.en, 110)} · ${clip(e.when.ko, 80)}`;
  const oneLine = clip(e.description, Infinity);
  const lead = LEAD_IN.exec(oneLine)?.[0] ?? "";
  const body = /\bto\s*$/i.test(lead) ? oneLine.slice(lead.length) : oneLine;
  // The first sentence says what it does; the rest is trigger wording meant for Claude.
  const first = /^.{20,}?[.!?](?=\s)/.exec(body)?.[0] ?? body;
  return clip(first.charAt(0).toUpperCase() + first.slice(1), 110);
}

/**
 * One candidate as a single line: `id|description` (verified entries read
 * `id|✓ description`). This is the whole per-candidate payload of find_skill: the
 * id is all install_skill needs, and the description is what Claude judges on.
 * Roughly 4× fewer tokens than the old object-plus-table form.
 */
export function compactLine(r: {
  id: string;
  description: string;
  verified?: boolean;
  source_trust?: string;
  author?: { name: string };
}): string {
  const body = pitch(r.description, COMPACT_DESC).replace(/\|/g, "/");
  const by = r.author?.name ? ` [${r.source_trust === "official" ? "official, " : ""}by ${clip(r.author.name, 30).replace(/\|/g, "/")}]` : "";
  return `${r.id.replace(/\|/g, "/")}|${r.verified ? "✓ " : ""}${body}${by}`;
}

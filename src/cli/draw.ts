// Turns facts into lines of text. Pure: no terminal, no decisions.
import { stripVTControlCharacters } from "node:util";
import { clip, displayWidth, graphemes } from "./check.js";
import type { Action, Card, Overview, Tone } from "./facts.js";

export interface Style {
  /** Columns the frame may use. */
  width: number;
  /** Rows of the terminal. */
  rows: number;
  /** 0 = no styling at all. */
  colors: 0 | 16 | 256;
  /** The terminal cannot be trusted with box characters. */
  ascii: boolean;
}

export interface Frame {
  lines: string[];
  /** Where the text cursor goes; hidden when absent. */
  cursor?: { row: number; col: number };
}

type Paint = "accent" | "strong" | "dim" | "good" | "danger" | "plain";

// Foreground only, and no black, white or yellow, so both light and dark backgrounds work.
function paint(style: Style, kind: Paint, text: string): string {
  if (style.colors === 0 || kind === "plain" || text === "") return text;
  const code = { accent: style.colors === 256 ? "38;5;166" : "35", strong: "1", dim: "2", good: "32", danger: "31" }[kind];
  return `\x1b[${code}m${text}\x1b[0m`;
}

const pad = (s: string, width: number): string => s + " ".repeat(Math.max(0, width - displayWidth(s)));

/** Break into lines of at most `width` columns, cutting words only when they are longer than a line. */
export function wrap(text: string, width: number, maxLines = Infinity): string[] {
  const out: string[] = [];
  let line = "";
  for (const word of text.split(" ").filter(Boolean)) {
    if (line && displayWidth(line) + 1 + displayWidth(word) <= width) {
      line += " " + word;
      continue;
    }
    if (line) out.push(line);
    line = "";
    for (const g of graphemes(word)) {
      if (displayWidth(line) + displayWidth(g) > width) {
        out.push(line);
        line = "";
      }
      line += g;
    }
  }
  if (line) out.push(line);
  if (out.length <= maxLines) return out;
  return [...out.slice(0, maxLines - 1), clip(out.slice(maxLines - 1).join(" "), width)];
}

export function header(style: Style, right = ""): string[] {
  const gap = style.width - 4 - "omakase".length - displayWidth(right);
  return [`  ${paint(style, "accent", "omakase")}${" ".repeat(Math.max(1, gap))}${paint(style, "dim", right)}`, ""];
}

/** Dim lines under the header: what just happened, or what is true overall. */
export function notes(style: Style, texts: string[]): string[] {
  return texts.length === 0 ? [] : [...texts.flatMap((n) => wrap(n, style.width - 4, 8).map((l) => "  " + paint(style, "dim", l))), ""];
}

export function card(style: Style, c: Card): string[] {
  const inner = style.width - 4;
  const edge: Paint = c.tone === "danger" ? "danger" : "accent";
  const [tl, tr, bl, br, h, v] = style.ascii ? ["+", "+", "+", "+", "-", "|"] : ["╭", "╮", "╰", "╯", "─", "│"];
  const bar = paint(style, edge, v!);
  // Pieces are measured before they are painted.
  const line = (...pieces: [Paint, string][]): string => {
    const used = pieces.reduce((w, [, s]) => w + displayWidth(s), 0);
    return `${bar} ${pieces.map(([k, s]) => paint(style, k, s)).join("")}${" ".repeat(Math.max(0, inner - used))} ${bar}`;
  };

  const badge = clip(c.badge, inner);
  const room = inner - displayWidth(badge) - 2;
  const top =
    displayWidth(c.title) <= room
      ? [line(["strong", pad(c.title, room + 2)], [c.tone, badge])]
      : [...wrap(c.title, inner, 2).map((l) => line(["strong", l])), line([c.tone, badge])];
  const labelW = Math.max(0, ...c.rows.map(([l]) => displayWidth(l))) + 2;
  return [
    paint(style, edge, tl + h!.repeat(inner + 2) + tr),
    ...top,
    ...(c.body ? [line(), ...wrap(c.body, inner, 8).map((l) => line(["plain", l]))] : []),
    ...(c.code ? [line(), ...wrap(c.code, inner - 2, 4).map((l) => line(["plain", "  " + l]))] : []),
    ...(c.foot ? [line(), ...wrap(c.foot, inner, 8).map((l) => line(["plain", l]))] : []),
    ...(c.rows.length > 0 ? [line()] : []),
    ...c.rows.flatMap(([label, value]) =>
      wrap(value, inner - labelW, 8).map((l, i) => line(["dim", pad(i === 0 ? label : "", labelW)], ["plain", l]))
    ),
    paint(style, edge, bl + h!.repeat(inner + 2) + br),
  ];
}

/** The keys, on as many lines as they need. ">" marks what Enter will do. */
export function actions(style: Style, all: Action[], selected: number): string[] {
  const out: string[] = [];
  let line = "";
  let used = 0;
  for (const [i, a] of all.entries()) {
    const width = 4 + a.key.length - 1 + displayWidth(a.label);
    if (used > 0 && (used + 3 + width > style.width - 1 || a.below !== all[i - 1]!.below)) {
      out.push(line);
      line = "";
      used = 0;
    }
    const on = i === selected;
    line += (used > 0 ? "   " : " ") + `${paint(style, "accent", `${on ? ">" : " "} ${a.key}`)} ${paint(style, on ? "strong" : "plain", a.label)}`;
    used += width + (used > 0 ? 3 : 1);
  }
  return [...out, line];
}

export const menuKey = (i: number): string => (i < 9 ? String(i + 1) : i === 9 ? "0" : " ");

export function menu(style: Style, m: { title: string; sub?: string; options: string[]; hint: string | string[]; ticked?: Set<number> }, selected: number): string[] {
  const width = style.width - 4;
  const tick = (i: number): string => (m.ticked ? `[${m.ticked.has(i) ? "x" : " "}] ` : "");
  return [
    ...wrap(m.title, width).map((l) => "  " + paint(style, "strong", l)),
    ...(m.sub ? wrap(m.sub, width).map((l) => "  " + paint(style, "dim", l)) : []),
    "",
    ...m.options.map((o, i) => {
      const on = i === selected;
      return `${paint(style, "accent", `${on ? ">" : " "} ${menuKey(i)}`)} ${paint(style, on ? "strong" : "plain", tick(i) + clip(o, width - tick(i).length))}`;
    }),
    "",
    ...(typeof m.hint === "string" ? ["  " + paint(style, "dim", clip(m.hint, width))] : m.hint),
  ];
}

/** A question with a line to type on. The cursor sits after the text, where Korean input shows its syllable. */
export function prompt(style: Style, p: { title: string; hint: string; value: string }): Frame {
  const title = wrap(p.title, style.width - 4).map((l) => "  " + paint(style, "strong", l));
  let shown = p.value;
  while (displayWidth(shown) > style.width - 8) shown = graphemes(shown).slice(1).join("");
  const lines = [...title, "", `  ${paint(style, "accent", ">")} ${shown}`, "", ...wrap(p.hint, style.width - 4).map((l) => "  " + paint(style, "dim", l))];
  return { lines, cursor: { row: title.length + 1, col: 4 + displayWidth(shown) } };
}

/** Skills to look at, name left and reason right; a reason with no room beside the name goes under it, whole. */
export function overview(style: Style, o: Overview): string[] {
  const width = style.width - 4;
  const dim = (text: string): string[] => wrap(text, width).map((l) => "  " + paint(style, "dim", l));
  const row = ([name, reason, tone]: Overview["rows"][number]): string[] => {
    const right = (l: string, used: number): string => " ".repeat(width - 2 - used - displayWidth(l)) + paint(style, tone, l);
    const left = clip(name, width - 2);
    const used = displayWidth(left);
    return used + 2 + displayWidth(reason) <= width - 2
      ? [`    ${left}${right(reason, used)}`]
      : [`    ${left}`, ...wrap(reason, width - 2).map((l) => "    " + right(l, 0))];
  };
  return [
    ...wrap(o.title, width).map((l) => "  " + paint(style, "strong", l)),
    ...(o.rows.length > 0 ? ["", ...o.rows.flatMap(row)] : []),
    ...(o.more ? wrap(o.more, width - 2).map((l) => "    " + paint(style, "dim", l)) : []),
    ...(o.notes.length > 0 ? ["", ...o.notes.flatMap(dim)] : []),
  ];
}

export interface ListItem {
  title: string;
  /** Why it is in its group; on the right. */
  detail: string;
  tone: Tone;
  /** Index into the headings. */
  group: number;
}

/** The keys with a count at the right end of the last line, or under it when there is no room. */
export function footer(style: Style, keys: Action[], right: string): string[] {
  const lines = actions(style, keys, -1);
  const last = lines.pop() ?? "";
  const gap = style.width - 2 - displayWidth(stripVTControlCharacters(last)) - displayWidth(right);
  if (right === "") return [...lines, last];
  const count = paint(style, "dim", right);
  return gap >= 2 ? [...lines, last + " ".repeat(gap) + count] : [...lines, last, " ".repeat(Math.max(0, style.width - 2 - displayWidth(right))) + count];
}

/** Ticked skills in groups, one line each. When rows run out, the part around the cursor is drawn. */
export function list(
  style: Style,
  l: { items: ListItem[]; headings: { text: string; tone: Tone }[]; ticked: Set<number>; cursor: number; keys: Action[] },
  /** Lines already used above the list. */
  above = 0
): string[] {
  const width = style.width - 2;
  const heading = (group: number): string => {
    const { text, tone } = l.headings[group]!;
    const n = l.items.filter((item) => item.group === group).length;
    return `  ${paint(style, tone === "plain" ? "strong" : tone, text)} ${paint(style, "dim", String(n))}`;
  };
  const row = (item: ListItem, i: number): string => {
    const on = i === l.cursor;
    const room = width - 6 - 2;
    // Both fit, or the name gives way first, down to twelve columns.
    const name = clip(item.title, Math.max(12, room - displayWidth(item.detail)));
    const detail = clip(item.detail, room - displayWidth(name));
    const gap = " ".repeat(width - 6 - displayWidth(name) - displayWidth(detail));
    return `${paint(style, "accent", on ? ">" : " ")} [${l.ticked.has(i) ? "x" : " "}] ${paint(style, on ? "strong" : "plain", name)}${gap}${paint(style, item.tone === "plain" ? "dim" : item.tone, detail)}`;
  };

  const all: { text: string; item?: number }[] = [];
  for (const [i, item] of l.items.entries()) {
    if (item.group !== l.items[i - 1]?.group) all.push(...(i > 0 ? [{ text: "" }] : []), { text: heading(item.group) });
    all.push({ text: row(item, i), item: i });
  }

  const count = (from: number, to: number): string => `${from}-${to} / ${l.items.length}`;
  const keyRows = footer(style, l.keys, count(l.items.length, l.items.length)).length;
  const room = Math.max(3, style.rows - above - keyRows - 1);
  if (all.length <= room) return [...all.map((x) => x.text), "", ...footer(style, l.keys, "")];
  const at = all.findIndex((x) => x.item === l.cursor);
  const from = Math.max(0, Math.min(at - Math.floor(room / 2), all.length - room));
  const shown = all.slice(from, from + room);
  // Scrolled into the middle of a group: keep its name on top.
  const first = shown[0]?.item;
  if (first !== undefined && first !== l.cursor) shown[0] = { text: heading(l.items[first]!.group) };
  const seen = shown.flatMap((x) => (x.item === undefined ? [] : [x.item]));
  return [...shown.map((x) => x.text), "", ...footer(style, l.keys, count(seen[0]! + 1, seen.at(-1)! + 1))];
}

/** Drop blank lines, then lines from the top, until the frame fits: the keys at the bottom must stay visible. */
export function fit(frame: Frame, rows: number): Frame {
  const lines = [...frame.lines];
  let row = frame.cursor?.row ?? -1;
  const drop = (i: number): void => {
    lines.splice(i, 1);
    if (i < row) row--;
  };
  while (lines.length > rows) {
    const blank = lines.indexOf("");
    drop(blank >= 0 ? blank : 0);
  }
  return { lines, ...(frame.cursor ? { cursor: { row: Math.max(0, row), col: frame.cursor.col } } : {}) };
}

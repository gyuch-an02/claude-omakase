// npx claude-omakase tui: one skill at a time, over the counter. This file is the
// order of the screens; what they say is in facts.ts, how they look in draw.ts.
import { readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import * as blocklist from "../blocklist.js";
import { DEFAULT_CATALOG_URL, load as loadCatalog } from "../catalog/cache.js";
import { plainFsError } from "../installer/code-skills.js";
import * as onboarding from "../onboarding.js";
import { claudeCodeSkillsDir } from "../paths.js";
import { groupsOf, workPicks } from "../role-picks.js";
import * as doctor from "../tools/doctor.js";
import * as findSkill from "../tools/find-skill.js";
import * as installSkill from "../tools/install-skill.js";
import * as setProfile from "../tools/set-profile.js";
import * as uninstallSkill from "../tools/uninstall-skill.js";
import * as updateSkill from "../tools/update-skill.js";
import type { Entry } from "../types.js";
import { graphemes, shortPath } from "./check.js";
import * as draw from "./draw.js";
import * as facts from "./facts.js";
import type { Action, Card, Names } from "./facts.js";
import { works } from "./roles.js";
import { Leave, letter, Screen } from "./screen.js";
import { strings, type Text } from "./strings.js";

type Skill = doctor.SkillHealth;

const MAX_CARDS = 6;

export class Counter {
  skills: Skill[] = [];
  names: Names = new Map();
  /** Titles installed in this visit, for the goodbye line. */
  installed: string[] = [];
  /** Title of the install under way, if the person leaves in the middle of it. */
  installing: string | null = null;
  /** Half-downloaded folders of the work under way. */
  stray: () => string[] = () => [];
  /** Where copies went, repeated on leaving so the paths stay in the terminal. */
  backups: string[] = [];
  private note: string[] = [];
  private failed = false;

  constructor(
    private readonly screen: Screen,
    private readonly t: Text
  ) {}

  async run(): Promise<void> {
    await this.refresh();
    if (this.skills.length === 0) {
      if ((await this.pickByWork()) !== "end") return;
    } else if (!(await this.attention())) return;
    await this.home();
  }

  // --- building blocks ---

  private takeNote(): string[] {
    const n = this.note;
    this.note = [];
    return n;
  }

  /** A choice that cannot be saved is said on the next screen; the visit goes on. */
  private async save(op: () => unknown): Promise<void> {
    try {
      await op();
    } catch (e) {
      this.note.push(this.t("notSaved", { error: facts.friendlyError(plainFsError(e).message, this.t) }));
    }
  }

  private count(): string {
    return this.skills.length > 0 ? this.t("skills", { n: this.skills.length }) : "";
  }

  private async work<T>(label: string, what: string, job: Promise<T>): Promise<T> {
    this.screen.draw((s) => ({ lines: [...draw.header(s, this.count()), ...draw.notes(s, [what ? `${label}: ${what}` : label])] }));
    return this.screen.busy(job);
  }

  private async refresh(): Promise<void> {
    const load = async (): Promise<void> => {
      this.names = new Map((await loadCatalog()).entries.map((e) => [e.id, e]));
      this.skills = (await doctor.handle()).skills;
    };
    await this.work(this.t("checking"), "", load());
  }

  /** Letters choose at once; arrows move and Enter chooses. Null means Esc. */
  private async act(choices: Action[], body: (s: draw.Style) => string[]): Promise<string | null> {
    let selected = Math.max(0, choices.findIndex((c) => !c.danger));
    const above = choices.filter((c) => !c.below);
    for (;;) {
      this.screen.draw((s) => {
        const keys = draw.actions(s, above, selected);
        const rest = choices.filter((c) => c.below);
        return {
          lines: [
            ...body(s),
            "",
            ...keys,
            ...(rest.length > 0 ? [""] : []),
            ...(rest.length > 0 ? draw.actions(s, rest, selected - above.length) : []),
          ],
        };
      });
      const k = await this.screen.key();
      if (k.name === "escape") return null;
      if (k.name === "enter") return choices[selected]!.key;
      if (k.name === "left" || k.name === "up") selected = (selected + choices.length - 1) % choices.length;
      if (k.name === "right" || k.name === "down") selected = (selected + 1) % choices.length;
      if (k.name === "char") {
        const hit = choices.find((c) => c.key === letter(k.char));
        if (hit) return hit.key;
      }
    }
  }

  private onCard(card: Card, right: string, choices: Action[]): Promise<string | null> {
    const note = this.takeNote();
    return this.act(choices, (s) => [...draw.header(s, right), ...draw.notes(s, note), ...draw.card(s, card)]);
  }

  /** Enter alone never confirms: the safe answer is highlighted and earlier key presses are dropped. */
  private async confirm(title: string, body: string, rows: [string, string][], yes: string): Promise<boolean> {
    this.screen.flush();
    const card: Card = { title, badge: "", tone: "danger", body, rows };
    const choices = [{ key: "y", label: yes, danger: true }, { key: "n", label: this.t("keep") }];
    return (await this.onCard(card, this.count(), choices)) === "y";
  }

  private async menu(title: string, sub: string | undefined, options: string[]): Promise<number | null> {
    let selected = 0;
    const note = this.takeNote();
    for (;;) {
      this.screen.draw((s) => ({
        lines: [...draw.header(s), ...draw.notes(s, note), ...draw.menu(s, { title, sub, options, hint: this.t("pressNumber") }, selected)],
      }));
      const k = await this.screen.key();
      if (k.name === "escape") return null;
      if (k.name === "enter") return selected;
      if (k.name === "up" || k.name === "left") selected = (selected + options.length - 1) % options.length;
      if (k.name === "down" || k.name === "right") selected = (selected + 1) % options.length;
      if (k.name === "char") {
        const i = options.findIndex((_, n) => n < 10 && draw.menuKey(n) === k.char);
        if (i >= 0) return i;
      }
    }
  }

  /** Numbers and Space tick, Enter goes on; with nothing ticked it takes the highlighted row. False means Esc. */
  private async tick(title: string, sub: string, options: string[], ticked: Set<number>): Promise<boolean> {
    const { t } = this;
    let selected = 0;
    const note = this.takeNote();
    const keys = [{ key: "1-9", label: t("tickNumber") }, { key: "enter", label: t("goOn") }];
    for (;;) {
      this.screen.draw((s) => ({
        lines: [
          ...draw.header(s),
          ...draw.notes(s, note),
          ...draw.menu(s, { title, sub, options, ticked, hint: draw.footer(s, keys, ticked.size > 0 ? t("picked", { n: ticked.size }) : "") }, selected),
        ],
      }));
      const k = await this.screen.key();
      if (k.name === "escape") return false;
      if (k.name === "enter") {
        if (ticked.size === 0) ticked.add(selected);
        return true;
      }
      if (k.name === "up" || k.name === "left") selected = (selected + options.length - 1) % options.length;
      if (k.name === "down" || k.name === "right") selected = (selected + 1) % options.length;
      if (k.name !== "char") continue;
      const hit = k.char === " " ? selected : options.findIndex((_, i) => draw.menuKey(i) === k.char);
      if (hit < 0) continue;
      selected = hit;
      if (!ticked.delete(hit)) ticked.add(hit);
    }
  }

  private async ask(title: string): Promise<string | null> {
    let value = "";
    const note = this.takeNote();
    for (;;) {
      this.screen.draw((s) => {
        const top = [...draw.header(s), ...draw.notes(s, note)];
        const p = draw.prompt(s, { title, hint: this.t("typeAndEnter"), value });
        return { lines: [...top, ...p.lines], cursor: { row: top.length + p.cursor!.row, col: p.cursor!.col } };
      });
      const k = await this.screen.key();
      if (k.name === "escape") return null;
      if (k.name === "enter" && value.trim()) return value.trim();
      if (k.name === "char") value += k.char;
      if (k.name === "backspace") value = graphemes(value).slice(0, -1).join("");
      if (k.name === "clear") value = "";
    }
  }

  // --- adding ---

  /** "end": saw every card. "enough": asked to stop. */
  private async serve(entries: Entry[]): Promise<"end" | "enough"> {
    const { t } = this;
    let changed = false;
    let stopped = false;
    for (const [i, e] of entries.entries()) {
      const right = t("of", { i: i + 1, n: String(entries.length) });
      const choice = await this.onCard(facts.offerCard(e, t), right, [
        { key: "y", label: t("install") },
        { key: "n", label: t("next") },
        { key: "x", label: t("never") },
        { key: "q", label: t("enough") },
      ]);
      if (choice === "x") await this.save(() => blocklist.add(e.id));
      if (choice === "y") {
        let result = await this.install(e, false);
        const show = (): Promise<string | null> =>
          this.onCard(facts.resultCard(e, result, t), right, [
            { key: "n", label: t("next") },
            ...(facts.partialPossible(result) ? [{ key: "m", label: t("mainOnly"), danger: true }] : []),
            { key: "q", label: t("enough") },
          ]);
        let after = await show();
        if (after === "m") {
          result = await this.install(e, true);
          after = await show();
        }
        changed ||= result.ok;
        stopped = after !== "n";
      } else stopped = choice === "q" || choice === null;
      if (stopped) break;
    }
    if (changed) await this.refresh();
    if (!stopped) this.note.push(t("lastOne"));
    return stopped ? "enough" : "end";
  }

  private async install(e: Entry, partial: boolean): Promise<facts.OpResult> {
    const title = facts.entryTitle(e, this.t);
    this.installing = title;
    const job = this.watched(e.id, (id) => installSkill.handle({ id, force: false, partial, inputs: {} }));
    const result = await this.work(this.t("installing"), title, job);
    this.installing = null;
    if (result.ok) this.installed.push(title);
    else this.failed = true;
    return result;
  }

  /** An install or update, remembering the temporary folder it makes. */
  private watched(skill: string, op: (id: string) => Promise<unknown>): Promise<facts.OpResult> {
    const root = claudeCodeSkillsDir();
    const prefix = `.tmp-${skill.replace(/[^a-zA-Z0-9._-]/g, "-").slice(0, 40)}`;
    const staged = (): string[] => {
      try {
        return readdirSync(root).filter((f) => f.startsWith(prefix));
      } catch {
        return [];
      }
    };
    const before = new Set(staged());
    this.stray = () => staged().filter((f) => !before.has(f)).map((f) => join(root, f));
    return facts.tryOp(skill, op);
  }

  private async pickByWork(): Promise<"end" | "enough" | "back"> {
    const { t } = this;
    const all = works(t.korean);
    const ticked = new Set<number>();
    let text: string | null = null;
    while (text === null) {
      if (!(await this.tick(t("welcome"), t("welcomeSub"), [...all.map((g) => g.label), t("somethingElse")], ticked))) return "back";
      if (!ticked.has(all.length)) break;
      text = await this.ask(t("describeWork"));
    }
    const groups = all.filter((_, i) => ticked.has(i));
    // Without a typed role, one Claude saved earlier stays.
    const typed = text === null ? {} : { role: text };
    await this.save(() =>
      setProfile.handle({
        ...typed,
        ...(groups.length > 0 ? { role_group: [...new Set([...groups.flatMap((g) => g.roles), ...groupsOf(typed)])] } : {}),
      })
    );
    // An unknown job gets the everyday picks.
    if (groups.length === 0 && groupsOf(typed).join() === "everyday") this.note.push(t("general"));
    const picks = await facts.availablePicks(workPicks(groups, text ?? undefined), new Set(this.skills.map((s) => s.id)));
    const entries = picks.slice(0, MAX_CARDS);
    if (entries.length === 0) {
      this.note.push(t("nothingLeft"));
      return "end";
    }
    this.failed = false;
    const how = await this.serve(entries);
    // Claude would otherwise offer the same starter skills again next session.
    if (!this.failed) onboarding.markAnswered();
    return how;
  }

  private async add(): Promise<void> {
    const { t } = this;
    const how = await this.menu(t("addHow"), undefined, [t("bySearch"), t("byWork")]);
    if (how === null) return;
    if (how === 1) {
      await this.pickByWork();
      return;
    }
    for (;;) {
      const query = await this.ask(t("searchAsk"));
      if (query === null) return;
      // Same search path as the MCP find_skill tool: declined skills excluded.
      const found = await this.work(t("searching"), "", findSkill.findCandidates({ task_description: query, limit: 8 }));
      const have = new Set(this.skills.map((s) => s.id));
      const entries = found.results.map((r) => r.entry).filter((e) => !have.has(e.id));
      if (entries.length > 0) {
        await this.serve(entries);
        return;
      }
      this.note = [t("nothingFound")];
    }
  }

  // --- what is already there ---

  /** Go through what needs a decision. False means the person left. */
  private async attention(): Promise<boolean> {
    const { t } = this;
    const seen = new Set<string>();
    for (;;) {
      const s = facts.needsAttention(this.skills).find((x) => !seen.has(x.id));
      if (!s) return true;
      const { card, actions } = facts.attentionCard(s, this.names, t);
      const choice = await this.onCard(
        card,
        this.count(),
        [
          ...actions,
          { key: "a", label: t("add"), below: true },
          { key: "s", label: t("seeAll"), below: true },
          { key: "q", label: t("leave"), below: true },
        ]
      );
      if (choice === "q" || choice === null) return false;
      if (choice === "k") seen.add(s.id);
      if (choice === "a") await this.add();
      if (choice === "s") await this.list(this.skills);
      if (choice === "r") await this.remove([s]);
      if (choice === "u") {
        await this.update([s]);
        seen.add(s.id);
      }
      if (choice === "l") {
        const next = await this.onCard(facts.whyCard(s, this.names, t, false)!, this.count(), actions.filter((a) => a.key !== "l"));
        if (next === "r") await this.remove([s]);
        if (next === "k") seen.add(s.id);
      }
    }
  }

  private async home(): Promise<void> {
    const { t } = this;
    for (;;) {
      const all = facts.overview(this.skills, this.names, t);
      const note = this.takeNote();
      const updatable = this.skills.filter(facts.canUpdate);
      const choice = await this.act(
        [
          { key: "a", label: t("add") },
          ...(this.skills.length > 0 ? [{ key: "s", label: t("seeAll") }] : []),
          ...(updatable.length > 0 ? [{ key: "u", label: t("update") }] : []),
          { key: "q", label: t("leave") },
        ],
        (s) => [...draw.header(s, this.count()), ...draw.notes(s, note), ...draw.overview(s, all)]
      );
      if (choice === "a") await this.add();
      else if (choice === "s") await this.list(this.skills);
      else if (choice === "u") await this.list(updatable.sort((a, b) => Number(b.update_available) - Number(a.update_available)));
      else return;
    }
  }

  private async list(all: Skill[]): Promise<void> {
    const { t } = this;
    const headings = [
      { text: t("grLook"), tone: "danger" as const },
      { text: t("grOurs"), tone: "plain" as const },
      { text: t("grYours"), tone: "plain" as const },
    ];
    const urgent = facts.needsAttention(all);
    const rows = [...urgent, ...all.filter((s) => !urgent.includes(s))]
      .map((s) => {
        const { group, text, tone } = facts.skillStatus(s, this.names, t);
        return { s, item: { title: facts.skillName(s, this.names, t), detail: text, tone, group: ["look", "ours", "yours"].indexOf(group) } };
      })
      .sort((a, b) => a.item.group - b.item.group);
    const shown = rows.map((r) => r.s);
    const items = rows.map((r) => r.item);
    const ticked = new Set<number>();
    let cursor = 0;
    let hint: string[] = this.takeNote();
    for (;;) {
      this.screen.draw((s) => {
        const above = [...draw.header(s, this.count()), ...draw.notes(s, hint)];
        const keys = [
          { key: "space", label: t("tick") },
          { key: "r", label: t("remove") },
          { key: "u", label: t("update") },
          ...(shown[cursor]!.scan.findings.length > 0 ? [{ key: "l", label: t("seeWhy") }] : []),
          { key: "esc", label: t("back") },
        ];
        return { lines: [...above, ...draw.list(s, { items, headings, ticked, cursor, keys }, above.length)] };
      });
      const k = await this.screen.key();
      hint = [];
      if (k.name === "escape") return;
      if (k.name === "up") cursor = (cursor + items.length - 1) % items.length;
      if (k.name === "down") cursor = (cursor + 1) % items.length;
      const char = k.name === "char" ? letter(k.char) : "";
      if (char === "q") return;
      if (k.name === "enter" || char === " ") {
        if (!ticked.delete(cursor)) ticked.add(cursor);
      }
      const why = char === "l" ? facts.whyCard(shown[cursor]!, this.names, t, true) : undefined;
      if (why) {
        const next = await this.onCard(why, this.count(), [{ key: "r", label: t("remove"), danger: true }, { key: "k", label: t("keep") }]);
        if (next === "r" && (await this.remove([shown[cursor]!]))) return;
      }
      if (char !== "r" && char !== "u") continue;
      const chosen = shown.filter((_, i) => ticked.has(i));
      if (chosen.length === 0) hint = [t("tickFirst")];
      else if (char === "u" && !chosen.some(facts.canUpdate)) hint = [t("onlyOurs")];
      else if (await (char === "r" ? this.remove(chosen) : this.update(chosen.filter(facts.canUpdate)))) return;
    }
  }

  /** One result line per skill, then a fresh look at the folder. */
  private async batch(chosen: Skill[], done: "removed" | "updated", op: (s: Skill) => Promise<facts.OpResult>): Promise<void> {
    const results: string[] = [];
    for (const s of chosen) {
      const name = facts.skillName(s, this.names, this.t);
      const r = await op(s);
      if (r.ok) results.push(this.t(r.same ? "upToDate" : done, { name }));
      else if (done === "updated" && facts.needsYes(r)) results.push(this.t("keptYours", { name }));
      else results.push(this.t("failed", { name, error: facts.friendlyError(r.error ?? "", this.t) }));
      if (r.backup) {
        const copy = this.t("backup", { path: shortPath(r.backup) });
        results.push(copy);
        this.backups.push(`${name}: ${copy}`);
      }
      if (r.warning) results.push(`${this.t("note")}: ${facts.friendlyWarning(r.warning, this.t)}`);
    }
    await this.refresh();
    this.note = results;
  }

  /** The names a confirmation is about, few enough to fit a short terminal. */
  private nameRows(chosen: Skill[]): [string, string][] {
    const rows = chosen.slice(0, 6).map((s): [string, string] => ["-", facts.skillName(s, this.names, this.t)]);
    return chosen.length > 6 ? [...rows, ["+", String(chosen.length - 6)]] : rows;
  }

  private async remove(chosen: Skill[]): Promise<boolean> {
    const { t } = this;
    const name = (s: Skill): string => facts.skillName(s, this.names, t);
    const foreign = chosen.filter((s) => !s.receipt_exists);
    const [one] = chosen;
    const single = chosen.length === 1 && one;
    const body = single
      ? foreign.length > 0 ? t("notOurs") : one.in_catalog ? t("canReinstall") : ""
      : foreign.length > 0 ? t("notOursMany", { names: foreign.map(name).join(", ") }) : "";
    const title = single ? t("removeAsk", { name: name(one) }) : t("removeMany", { n: chosen.length });
    const rows: [string, string][] = single ? [[t("folder"), shortPath(one.skill_dir)]] : this.nameRows(chosen);
    if (!(await this.confirm(title, body, rows, t("yesRemove")))) return false;
    await this.batch(chosen, "removed", (s) =>
      // Parsed, because the schema holds the check that an id cannot point outside its folder.
      this.work(t("removing"), name(s), facts.tryOp(s.id, async (id) =>
        uninstallSkill.handle(uninstallSkill.uninstallSkillInput.parse({ id, force: !s.receipt_exists }))
      ))
    );
    return true;
  }

  private async update(chosen: Skill[]): Promise<boolean> {
    const { t } = this;
    if (!(await this.confirm(t("updateAsk"), t("changesKept"), this.nameRows(chosen), t("yesUpdate")))) return false;
    await this.batch(chosen, "updated", async (s) => {
      const name = facts.skillName(s, this.names, t);
      const run = (force: boolean): Promise<facts.OpResult> =>
        this.work(t("updating"), name, this.watched(s.id, (id) => updateSkill.handle({ id, force })));
      const r = await run(false);
      if (!facts.needsYes(r)) return r;
      const edited = facts.editedFiles(r);
      const replace = edited === undefined
        ? await this.confirm(t("unsureAsk", { name }), t("unsureBody"), [], t("yesReplace"))
        : await this.confirm(t("editedAsk", { name }), t("editedBody"), [[t("changed"), edited]], t("yesReplace"));
      return replace ? run(true) : r;
    });
    return true;
  }
}

/** What stays in the terminal afterwards: what went wrong, what was installed, where copies are. */
export function closing({ installed, installing, backups }: Pick<Counter, "installed" | "installing" | "backups">, t: Text, error?: unknown): string[] {
  return [
    ...(error ? [facts.friendlyError(plainFsError(error).message, t)] : []),
    ...(installing ? [t("byeInstalling", { name: installing })] : []),
    ...(installed.length > 0 ? [t("byeInstalled", { names: installed.join(", ") })] : []),
    ...(!installing && installed.length === 0 ? [t("bye")] : []),
    ...backups,
  ];
}

export async function runTui(): Promise<void> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    console.error("This screen needs an interactive terminal. For a plain report, run: npx claude-omakase check");
    process.exitCode = 1;
    return;
  }
  // Same catalog the MCP server follows. Without it, the bundled copy would
  // replace a newer one in the shared cache.
  process.env["CLAUDE_OMAKASE_CATALOG_URL"] ??= DEFAULT_CATALOG_URL;
  const t = strings();
  const screen = new Screen(process.stdin, process.stdout);
  // The catalog loader logs to stderr, which would land in the middle of a frame.
  const { error } = console;
  console.error = () => {};
  let closed = false;
  const close = (): void => {
    if (closed) return;
    closed = true;
    console.error = error;
    screen.close();
  };
  const onSignal = (): void => {
    close();
    process.exit(1);
  };
  process.once("SIGTERM", onSignal);
  process.once("SIGHUP", onSignal);

  const counter = new Counter(screen, t);
  let failure: unknown;
  try {
    await counter.run();
  } catch (e) {
    if (!(e instanceof Leave)) failure = e;
  }
  close();
  for (const dir of counter.stray()) rmSync(dir, { recursive: true, force: true });
  for (const line of closing(counter, t, failure)) console.log(line);
  // A download may still be running; do not let it finish an install nobody is waiting for.
  process.exit(failure ? 1 : 0);
}

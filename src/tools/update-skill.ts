import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { load } from "../catalog/cache.js";
import { install, isSafeId, localChanges, sha256 } from "../installer/code-skills.js";
import { claudeCodeSkillsDir, installedRecordsDir } from "../paths.js";
import { isScriptFile } from "../safety.js";
import { scanSkillDir } from "../scan.js";
import { assertReceiptsWritable, isCommunity, readFirst, readReceipt, writeReceipt } from "./install-skill.js";

export const updateSkillInput = z.object({
  id: z.string().min(1).refine(isSafeId, "id must be a safe relative skill id").describe("Catalog entry id to update."),
  approved: z
    .string()
    .optional()
    .describe("The `version` from the first reply, once the user has seen what changes and said yes. Leave out on the first call."),
  force: z
    .boolean()
    .optional()
    .describe("Replace files the user edited (a copy is kept). Only after the user has seen why the update was refused and agreed."),
});

export const updateSkillDescription = `Update a Claude skill that Omakase installed, by id, from the catalog.

Behavior:
  - Only updates skills with an Omakase install receipt. A skill without one is
    either not installed (use install_skill, with the user's OK) or the user's
    own (never overwrite it).
  - Finds the catalog entry by id; requires install.skill_files.
  - The first call replaces nothing: it says which files the update adds, changes and
    removes, and names new scripts and warnings. Tell the user, and after their yes call
    again with approved set to the \`version\` it returned.
  - Refuses when the user edited or added files in the skill, and lists them, or
    when an old receipt can't tell. Relay it; pass force: true only if they agree. The edited folder is copied
    aside first and its path comes back as backup_dir: tell the user.
  - Then replaces the files in ~/.claude/skills/<id>/ and refreshes the receipt.`;

/**
 * With `ask` (the MCP tool), a call without the right `approved` only reports what would change.
 * The TUI and web UI ask the user themselves first.
 */
export async function handle(
  args: z.infer<typeof updateSkillInput>,
  opts: { ask?: boolean } = {}
): Promise<{
  ok: boolean;
  id: string;
  updated: boolean;
  message: string;
  /** Names the exact new files, for `approved`. Only when the user still has to say yes. */
  version?: string;
  backup_dir?: string;
  warning?: string;
  next_step?: string;
}> {
  const receiptPath = join(installedRecordsDir(), `${args.id}.json`);
  if (!existsSync(receiptPath)) {
    throw new Error(
      `${args.id} was not installed by Omakase (no install receipt). Not updating: it is either not installed (use install_skill with the user's approval) or the user's own skill, which an update would overwrite.`
    );
  }
  const catalog = await load();
  const entry = catalog.entries.find((e) => e.id === args.id);
  if (!entry) {
    throw new Error(`${args.id} is no longer in the catalog, so there is nothing to update it from. Your installed copy still works.`);
  }
  if (!entry.install.skill_files || entry.install.skill_files.length === 0) {
    throw new Error("no skill_files for this entry");
  }

  assertReceiptsWritable();
  const previous = readReceipt(args.id) ?? {}; // unreadable receipt: rewritten from scratch below
  const dir = join(claudeCodeSkillsDir(), args.id);
  const changed = localChanges(dir, previous.file_hashes);
  const asking = opts.ask && !args.approved;
  const unsure = !changed && existsSync(dir);
  if (unsure && !args.force && !asking) {
    throw new Error(
      `${args.id} was installed by an older Omakase that did not note which files it wrote, so Omakase can't tell whether you edited them. Not updating, so any edits stay. To update anyway, ask Claude to replace it (update_skill with force: true); your version is copied to a backup folder first. This is asked once per skill.`
    );
  }
  const edited = changed && changed.length > 0 ? `${changed.length} file(s) in ${args.id}: ${few(changed)}` : undefined;
  if (edited && !args.force && !asking) {
    throw new Error(
      `You changed ${edited}. Not updating, so your edits stay. To update anyway, ask Claude to replace them (update_skill with force: true); your version is copied to a backup folder first.`
    );
  }

  let changes = "";
  let version = "";
  const { skillDir, hashes, commit, backupDir, warning, held, unchanged = false } = await install(entry, {
    force: true,
    update: true,
    ...(previous.file_hashes ? { knownHashes: previous.file_hashes } : {}),
    review: (next, files, warnings) => {
      version = sha256(JSON.stringify(Object.entries(next).sort())).slice(0, 16);
      const before = installedHashes(dir, previous.file_hashes);
      const added = Object.keys(next).filter((f) => before[f] === undefined);
      const replaced = Object.keys(next).filter((f) => before[f] !== undefined && before[f] !== next[f]);
      const removed = Object.keys(before).filter((f) => next[f] === undefined);
      const scripts = files.filter((f) => added.includes(f.path) && isScriptFile(f)).map((f) => f.path);
      const known = new Set(scanSkillDir(dir).findings.map((f) => `${f.rule} ${f.file.replaceAll("\\", "/")}`));
      const alerts = [...new Set(warnings.filter((w) => !known.has(`${w.rule} ${w.file}`)).map((w) => `${w.file}: ${w.message}`))];
      changes = [
        ["New warnings", alerts],
        ["New scripts", scripts],
        ["Changed files", replaced],
        ["Added files", added],
        ["Removed files", removed],
      ].flatMap(([label, names]) => (names!.length > 0 ? [`${label as string} (${names!.length}): ${few(names as string[])}.`] : [])).join(" ");
      if (!opts.ask) return true;
      // Same files as before: nothing to approve, and the user's edits stay.
      return changes ? args.approved === version : !edited || args.force === true;
    },
  });
  if (held && changes) {
    return {
      ok: true,
      id: entry.id,
      updated: false,
      version,
      ...(warning ? { warning } : {}),
      message: `An update for "${entry.name}" is ready. Nothing was replaced yet${args.approved ? ", because the files changed again since the user said yes" : ""}. ${changes}`,
      next_step:
        "Tell the user in plain words what would change, new warnings and scripts first, and ask. " +
        (edited
          ? `Say too that they edited ${edited}, and that the update replaces these; a copy is kept. `
          : unsure
            ? "Say too that an older Omakase installed this skill, so any edits of theirs would be replaced; a copy is kept. "
            : "") +
        `On their yes, call update_skill again with approved: "${version}"${edited || unsure ? " and force: true" : ""}.`,
    };
  }
  await writeReceipt({
    ...previous,
    id: entry.id,
    kind: entry.type,
    installed_at: previous.installed_at ?? new Date().toISOString(),
    source_version: entry.version,
    entry_snapshot: entry,
    skill_dir: skillDir,
    file_hashes: hashes,
    commit, // left out of the file when unknown, so an old one does not stay behind
  });

  return {
    ok: true,
    id: entry.id,
    updated: !unchanged && !held,
    ...(backupDir ? { backup_dir: backupDir } : {}),
    ...(warning ? { warning } : {}),
    message:
      (unchanged || held ? `"${entry.name}" is already up to date.${held ? " The user's edits stay." : ""}` : `Updated skill "${entry.name}" at ${skillDir}.${changes ? ` ${changes}` : ""}`) +
      (backupDir ? ` The previous version was saved at ${backupDir}.` : "") +
      (warning ? ` WARNING: ${warning}` : ""),
    ...(!unchanged && !held && isCommunity(entry) ? { next_step: readFirst(skillDir) } : {}),
  };
}

/** The first names of a list. They come from disk or a stranger's repo: no control characters. */
function few(names: string[]): string {
  return names.slice(0, 5).join(", ").replace(/\p{Cc}/gu, "?") + (names.length > 5 ? ", …" : "");
}

/** What the update replaces: the receipt's hashes, or the files' own when the receipt has none, without files that are gone. */
function installedHashes(dir: string, known: Record<string, string> | undefined): Record<string, string> {
  const names = Object.keys(known ?? {}).concat(known ? [] : (localChanges(dir, {}) ?? []));
  const present = names.filter((f) => statSync(join(dir, f), { throwIfNoEntry: false })?.isFile());
  return Object.fromEntries(present.map((f) => [f, known?.[f] ?? sha256(readFileSync(join(dir, f)))]));
}

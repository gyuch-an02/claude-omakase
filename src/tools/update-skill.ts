import { existsSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { load } from "../catalog/cache.js";
import { install, isSafeId, localChanges } from "../installer/code-skills.js";
import { claudeCodeSkillsDir, installedRecordsDir } from "../paths.js";
import { assertReceiptsWritable, readReceipt, writeReceipt } from "./install-skill.js";

export const updateSkillInput = z.object({
  id: z.string().min(1).refine(isSafeId, "id must be a safe relative skill id").describe("Catalog entry id to update."),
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
  - Refuses when the user edited or added files in the skill, and lists them, or
    when an old receipt can't tell. Relay it; pass force: true only if they agree. The edited folder is copied
    aside first and its path comes back as backup_dir: tell the user.
  - Redownloads the skill files into ~/.claude/skills/<id>/ and refreshes the receipt.`;

export async function handle(
  args: z.infer<typeof updateSkillInput>
): Promise<{ ok: boolean; id: string; updated: boolean; message: string; backup_dir?: string; warning?: string }> {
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
  if (!changed && existsSync(dir) && !args.force) {
    throw new Error(
      `${args.id} was installed by an older Omakase that did not note which files it wrote, so Omakase can't tell whether you edited them. Not updating, so any edits stay. To update anyway, ask Claude to replace it (update_skill with force: true); your version is copied to a backup folder first. This is asked once per skill.`
    );
  }
  if (changed && changed.length > 0 && !args.force) {
    // File names come from disk: no control characters in the terminal.
    const names = changed.slice(0, 5).join(", ").replace(/\p{Cc}/gu, "?");
    throw new Error(
      `You changed ${changed.length} file(s) in ${args.id}: ${names}${changed.length > 5 ? ", …" : ""}. Not updating, so your edits stay. To update anyway, ask Claude to replace them (update_skill with force: true); your version is copied to a backup folder first.`
    );
  }

  const { skillDir, hashes, backupDir, warning, unchanged = false } = await install(entry, {
    force: true,
    update: true,
    ...(previous.file_hashes ? { knownHashes: previous.file_hashes } : {}),
  });
  await writeReceipt({
    ...previous,
    id: entry.id,
    kind: entry.type,
    installed_at: previous.installed_at ?? new Date().toISOString(),
    source_version: entry.version,
    entry_snapshot: entry,
    skill_dir: skillDir,
    file_hashes: hashes,
  });

  return {
    ok: true,
    id: entry.id,
    updated: !unchanged,
    ...(backupDir ? { backup_dir: backupDir } : {}),
    ...(warning ? { warning } : {}),
    message:
      (unchanged ? `"${entry.name}" is already up to date.` : `Updated skill "${entry.name}" at ${skillDir}.`) +
      (backupDir ? ` The previous version was saved at ${backupDir}.` : "") +
      (warning ? ` WARNING: ${warning}` : ""),
  };
}

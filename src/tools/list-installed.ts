import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { claudeCodeSkillsDir, installedRecordsDir } from "../paths.js";
import { isInternalSkillId } from "../internal-skills.js";
import * as onboarding from "../onboarding.js";
import * as profileLib from "../profile.js";
import type { InstalledRecord } from "../types.js";

export const listInstalledInput = z.object({}).strict();

export const listInstalledDescription = `Report which Claude skills are currently installed for the user.

When to call:
  - Before suggesting an install — you may discover the user already has the skill.
  - When the user asks "what do I have installed?"
  - As a precondition to recommend_skills, so recommendations exclude what's already there.

Reads two sources:
  - Omakase install receipts under ~/.local/share/claude-omakase/installed/
  - ~/.claude/skills/ directory listing (may include skills installed by other tools)`;

export async function handle() {
  const profile = await profileLib.load();
  const receipts = readReceipts();
  const skills = readSkillsDir();

  // A skill installed via Omakase has BOTH a receipt and a ~/.claude/skills dir,
  // so receipts.length + skills.length double-counts. Count distinct ids — the
  // same union recommend_skills uses.
  const userReceiptIds = receipts.map((r) => r.id).filter((id) => !isInternalSkillId(id));
  const userSkillIds = skills.filter((id) => !isInternalSkillId(id));
  const installedCount = new Set([...userReceiptIds, ...userSkillIds]).size;

  // Skills that came with a plugin don't make the user "onboarded": what counts is
  // whether we know their work and whether they answered the picker.
  const askRole =
    profile.role || profile.occupation || profile.role_group?.length
      ? ""
      : "If they have mentioned what they do, save it with set_profile (role and role_group); otherwise ask once what they mostly do. Then ";

  return {
    next_step: profile.quiet
      ? "The user turned skill suggestions off. Say nothing about skills unless they ask."
      : onboarding.isAnswered()
      ? `The user has ${installedCount} skill(s) and has already answered the starter pack. Say nothing about skills until a workflow trigger fires or they ask.`
      : installedCount === 0
        ? `No skills installed. This is a first session — if the user asked for a specific task, call recommend_skills with that as context; otherwise: ${askRole}call recommend_skills with NO context to present the starter pack.`
        : `The user already has ${installedCount} skill(s). ${askRole}call recommend_skills with NO context once; if mode is "starter-pack-gap", offer the missing ones. Otherwise stay quiet until a workflow trigger fires.`,
    installed_count: installedCount,
    raw_skills_dir: userSkillIds,
    // Claude reads this whole reply: leave out the file hashes and catalog copies (70 KB for 12 skills).
    receipts: receipts
      .filter((r) => !isInternalSkillId(r.id))
      .map(({ id, kind, installed_at, source_version, skill_dir }) => ({ id, kind, installed_at, source_version, skill_dir })),
  };
}

function readReceipts(): InstalledRecord[] {
  const dir = installedRecordsDir();
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
    return [];
  }
  const out: InstalledRecord[] = [];
  for (const file of readdirSync(dir)) {
    if (!file.endsWith(".json")) continue;
    try {
      const raw = readFileSync(join(dir, file), "utf8");
      const record = JSON.parse(raw) as InstalledRecord | null;
      if (typeof record?.id === "string") out.push(record);
    } catch {
      // skip corrupt receipts
    }
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

function isDirOrSymlinkDir(root: string, entry: { name: string; isDirectory(): boolean; isSymbolicLink(): boolean }): boolean {
  if (entry.isDirectory()) return true;
  if (!entry.isSymbolicLink()) return false;
  try {
    return statSync(join(root, entry.name)).isDirectory();
  } catch {
    return false;
  }
}

function readSkillsDir(): string[] {
  const dir = claudeCodeSkillsDir();
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((e) => isDirOrSymlinkDir(dir, e))
    .map((e) => e.name)
    .filter((id) => !id.startsWith("."))
    .filter((id) => !isInternalSkillId(id))
    .sort();
}

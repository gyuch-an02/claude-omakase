// User profile — role, languages, usecases. Used by recommend_skills.
// Stored locally only. No telemetry.

import { existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { omakaseConfigDir, profilePath } from "./paths.js";
import type { Profile } from "./types.js";

export async function load(): Promise<Profile> {
  const path = profilePath();
  if (!existsSync(path)) return {};
  try {
    const raw = await readFile(path, "utf8");
    return clean(JSON.parse(raw));
  } catch {
    return {};
  }
}

// profile.json can be hand-edited or damaged: keep only fields of the right shape,
// so `null` does not crash callers and "python" is not spread into letters.
function clean(raw: unknown): Profile {
  if (typeof raw !== "object" || raw === null) return {};
  const src = raw as Record<string, unknown>;
  const out: Profile = {};
  for (const k of ["role", "occupation", "updated_at"] as const) {
    if (typeof src[k] === "string") out[k] = src[k];
  }
  if (typeof src["quiet"] === "boolean") out.quiet = src["quiet"];
  for (const k of ["role_group", "languages", "ides", "tools", "usecases"] as const) {
    // 0.10 and older saved a single role_group.
    const v = k === "role_group" && typeof src[k] === "string" ? [src[k]] : src[k];
    if (Array.isArray(v)) out[k] = v.filter((x): x is string => typeof x === "string");
  }
  return out;
}

export async function save(profile: Profile): Promise<void> {
  const dir = omakaseConfigDir();
  mkdirSync(dir, { recursive: true });
  const next: Profile = { ...profile, updated_at: new Date().toISOString() };
  // Atomic write: a crash mid-write must not truncate profile.json (which load()
  // would silently swallow as {}, resetting the user's role/languages).
  const finalPath = profilePath();
  const tmp = join(dir, `.profile.${process.pid}.${Date.now()}.tmp`);
  try {
    await writeFile(tmp, JSON.stringify(next, null, 2) + "\n", "utf8");
    renameSync(tmp, finalPath);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

// "Not now" on a skill offer: the same skill is not offered again for a week.
// ("Never" is permanent and lives in blocklist.ts.)

import { join } from "node:path";
import { loadJson, writeStateAtomic } from "../hooks/_shared.mjs";
import { omakaseStateDir } from "./paths.js";

const SNOOZE_MS = 7 * 24 * 60 * 60 * 1000;

function file(): string {
  return join(omakaseStateDir(), "snoozed.json");
}

/** Skill id → when the user passed on it (ms). */
function load(): Record<string, number> {
  return loadJson<Record<string, number> | null>(file(), null) ?? {};
}

export function isSnoozed(id: string, now = Date.now()): boolean {
  const at = Number(load()[id]);
  return at > 0 && now - at < SNOOZE_MS;
}

export function snooze(id: string, now = Date.now()): void {
  const fresh = Object.entries(load()).filter(([, at]) => now - Number(at) < SNOOZE_MS);
  writeStateAtomic(file(), { ...Object.fromEntries(fresh), [id]: now });
}

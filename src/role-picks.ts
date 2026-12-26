// Role defaults from profiles/*.json: which catalog entries to put first in the
// starter-pack picker for a researcher, an office worker, a DevOps engineer…
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Profile } from "./types.js";

const PROFILES_DIR = fileURLToPath(new URL("../profiles", import.meta.url));

interface RoleDefault {
  role: string;
  match: string[];
  recommend: string[];
}

function loadRoleDefaults(): RoleDefault[] {
  return readdirSync(PROFILES_DIR)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((f) => JSON.parse(readFileSync(join(PROFILES_DIR, f), "utf8")) as RoleDefault);
}

// Whole Latin words only ("ml" must not hit "html"). Korean terms still match with
// a particle attached ("연구원입니다"), because only [a-z0-9] counts as a boundary.
function mentions(text: string, term: string): boolean {
  const t = term.toLowerCase();
  for (let i = text.indexOf(t); i !== -1; i = text.indexOf(t, i + 1)) {
    const before = text[i - 1] ?? " ";
    const after = text[i + t.length] ?? " ";
    if (!/[a-z0-9]/.test(before) && !/[a-z0-9]/.test(after)) return true;
  }
  return false;
}

/** Catalog ids recommended for the user's role, in profile order, without repeats. */
export function rolePicks(profile: Profile): string[] {
  const who = [profile.role, profile.occupation].filter(Boolean).join(" ").toLowerCase();
  if (!who) return [];
  const matched = loadRoleDefaults().filter((d) => d.match.some((term) => mentions(who, term)));
  // "PhD student" is a researcher: the general profile only serves when nothing narrower fits.
  const specific = matched.filter((d) => d.role !== "everyday");
  return [...new Set((specific.length > 0 ? specific : matched).flatMap((d) => d.recommend))];
}

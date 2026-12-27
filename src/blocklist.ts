// Skills the user explicitly told us to stop recommending ("never recommend
// again"). Persisted locally so the choice survives across sessions. Both
// find_skill and recommend_skills exclude these ids.

import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { omakaseStateDir } from "./paths.js";
import type { Entry } from "./types.js";

function file(): string {
  return join(omakaseStateDir(), "declined.json");
}

/** Set of skill ids the user has permanently declined. */
export function load(): Set<string> {
  try {
    const data = JSON.parse(readFileSync(file(), "utf8"));
    return new Set(Array.isArray(data.declined) ? data.declined : []);
  } catch {
    return new Set();
  }
}

export function has(id: string): boolean {
  return load().has(id);
}

const key = (name: string) => name.trim().toLowerCase().replace(/[\s_]+/g, "-");
const extendsName = (long: string, short: string) => short.includes("-") && long.startsWith(`${short}-`);
const twins = (a: string, b: string) => a === b || extendsName(a, b) || extendsName(b, a);

/**
 * Test for entries to leave out of searches: the declined ones and their near twins, which have
 * the same name or, from two words up, extend it ("sql-optimization" → "sql-optimization-patterns").
 * undefined when nothing was declined.
 */
export function excluder(entries: Entry[]): ((e: Entry) => boolean) | undefined {
  const ids = load();
  if (ids.size === 0) return undefined;
  const names = entries.filter((e) => ids.has(e.id)).map((e) => key(e.name));
  return (e) => {
    if (ids.has(e.id)) return true;
    const name = key(e.name);
    return names.some((n) => twins(n, name));
  };
}

/** Add an id to the permanent declined list (idempotent). */
export function add(id: string): void {
  const set = load();
  if (set.has(id)) return;
  save(set.add(id));
}

/** Take back a "never" for exactly this id (no-op when it is not blocked). */
export function unblock(id: string): void {
  const set = load();
  if (set.delete(id)) save(set);
}

/** Take back a "never", by id or name, also when a near twin is what blocks it. Returns the ids that were blocked. */
export function remove(idOrName: string, entries: Entry[]): string[] {
  const set = load();
  const name = (id: string) => key(entries.find((e) => e.id === id)?.name ?? id);
  const lifted = [...set].filter((id) => id === idOrName || twins(name(id), name(idOrName)));
  if (lifted.length > 0) save(new Set([...set].filter((id) => !lifted.includes(id))));
  return lifted;
}

function save(set: Set<string>): void {
  const dir = omakaseStateDir();
  mkdirSync(dir, { recursive: true });
  // Atomic write: a concurrent decline or a crash mid-write must not leave a
  // truncated declined.json (which load() would silently treat as empty, losing
  // every prior decline).
  const finalPath = file();
  const tmp = join(dir, `.declined.${process.pid}.${Date.now()}.tmp`);
  try {
    writeFileSync(tmp, JSON.stringify({ declined: [...set] }, null, 2) + "\n", "utf8");
    renameSync(tmp, finalPath);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

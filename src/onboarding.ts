// Whether the user has already answered the starter-pack picker, so the pack is
// offered once and not every session. hooks/ reads the same file: `answered` is the contract.

import { existsSync } from "node:fs";
import { join } from "node:path";
import { loadJson, writeStateAtomic } from "../hooks/_shared.mjs";
import { omakaseStateDir } from "./paths.js";

// A cancel is ambiguous: Esc by the user, or a headless session with nobody there.
// shortcut: three unattended sessions also count as an answer; tell them apart if clients ever report it.
const CANCELS_AS_ANSWER = 3;

interface State {
  answered: boolean;
  cancels: number;
}

function file(): string {
  return join(omakaseStateDir(), "onboarding.json");
}

function load(): State {
  const raw = loadJson<Partial<State> | null>(file(), null);
  return { answered: raw?.answered === true, cancels: Number(raw?.cancels) || 0 };
}

// Best effort: a read-only disk must not turn a finished install into an error.
function save(state: State): void {
  writeStateAtomic(file(), { ...state, updated_at: new Date().toISOString() });
}

export function isAnswered(): boolean {
  return load().answered;
}

export function markAnswered(): void {
  save({ answered: true, cancels: 0 });
}

export function recordCancel(): void {
  const cancels = load().cancels + 1;
  save({ answered: cancels >= CANCELS_AS_ANSWER, cancels });
}

/** The user's work changed, so there is something new to offer. */
export function reopen(): void {
  if (existsSync(file())) save({ answered: false, cancels: 0 });
}

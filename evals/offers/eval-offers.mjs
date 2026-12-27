#!/usr/bin/env node
// Replay the labelled prompts (prompts.json) through the UserPromptSubmit gate.
//
//   node evals/offers/eval-offers.mjs                    # tuning prompts
//   node evals/offers/eval-offers.mjs --split blind      # look at this once, after tuning
//   node evals/offers/eval-offers.mjs --hooks <dir>      # another copy of hooks/, for a before/after
//
// A prompt with an empty `accept` list must stay silent. Any other prompt should get one of
// the listed skills; a different skill is a wrong offer, silence is a miss.

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HOOKS = fileURLToPath(new URL("../../hooks", import.meta.url));

/** Offers for one split, each prompt as a fresh user in a fresh session. Never touches the real user's files. */
export async function evaluateOffers(split, hooksDir = HOOKS) {
  const root = mkdtempSync(join(tmpdir(), "omk-offers-"));
  const saved = { ...process.env };
  for (const k of ["CLAUDE_CONFIG_DIR", "CLAUDE_OMAKASE_SKILLS_DIR", "XDG_DATA_HOME", "XDG_CONFIG_HOME", "XDG_CACHE_HOME"]) {
    process.env[k] = join(root, k);
  }
  for (const k of Object.keys(process.env)) if (k.startsWith("OMAKASE_")) delete process.env[k];
  try {
    const { evaluatePromptSubmit } = await import(pathToFileURL(join(hooksDir, "engine.mjs")).href);
    const rows = JSON.parse(readFileSync(new URL("prompts.json", import.meta.url), "utf8"))
      .filter((r) => r.split === split)
      .map((r) => {
        const d = evaluatePromptSubmit({ prompt: r.prompt, commit: false });
        return { ...r, reason: d.reason, offered: d.skillId ?? null };
      });
    const should = rows.filter((r) => r.accept.length > 0);
    const quiet = rows.filter((r) => r.accept.length === 0);
    const offers = rows.filter((r) => r.offered);
    const wrong = offers.filter((r) => !r.accept.includes(r.offered));
    return { rows, should: should.length, quiet: quiet.length, offers: offers.length, right: offers.length - wrong.length, wrong, falseOffers: quiet.filter((r) => r.offered).length };
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
    rmSync(root, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const opt = (name, fallback) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : fallback);
  const split = opt("--split", "tune");
  const r = await evaluateOffers(split, opt("--hooks", HOOKS));
  const pct = (a, b) => (b ? `${((100 * a) / b).toFixed(1)}%` : "-") + ` (${a}/${b})`;
  console.log(`${split}: recall ${pct(r.right, r.should)} | precision ${pct(r.right, r.offers)} | false offers ${pct(r.falseOffers, r.quiet)}`);
  for (const w of r.wrong) console.log(`  WRONG  ${w.offered}  <-  ${w.prompt}`);
  for (const m of r.rows.filter((x) => x.accept.length && !x.offered)) console.log(`  missed (${m.reason})  ${m.prompt}`);
  if (process.argv.includes("--all")) for (const m of r.rows.filter((x) => x.offered)) console.log(`  offer  ${m.offered}  <-  ${m.prompt}`);
}

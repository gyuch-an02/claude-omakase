#!/usr/bin/env node
// Is main's catalog.json snapshot fresh enough to ship?
//
//   node scripts/check-snapshot.mjs <snapshot catalog.json> <published catalog.json> [--max-lag-days N]
//
// main's catalog.json is a release-time snapshot (the plugin hooks' offline
// fallback and the eval input); the daily refresh publishes to the `catalog`
// branch instead. Refreshing main's copy was a manual step in the release PR and
// v0.9.6 shipped without it: a 2026-12-06 snapshot where 1,850 of 5,435 entries
// had no search_terms, while the published catalog had them all. ci.yml runs
// this on pull requests that bump package.json's version.
//
// Exit 1 when the snapshot lags the published catalog by more than N days
// (default 3 — a release PR may stay open over a few daily publishes) or when it
// has more entries without search_terms than the published catalog.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const DAY_MS = 86_400_000;

const missingTerms = (catalog) =>
  catalog.entries.filter((e) => !Array.isArray(e.search_terms) || e.search_terms.length === 0).length;

export function snapshotFreshness(snapshot, published, { maxLagDays = 3 } = {}) {
  const lagDays = (Date.parse(published.generated_at) - Date.parse(snapshot.generated_at)) / DAY_MS;
  const snapshotMissing = missingTerms(snapshot);
  const publishedMissing = missingTerms(published);
  const problems = [];
  if (!(lagDays <= maxLagDays)) {
    problems.push(`snapshot generated ${snapshot.generated_at}, published ${published.generated_at} (${lagDays.toFixed(1)} days behind)`);
  }
  if (snapshotMissing > publishedMissing) {
    problems.push(`${snapshotMissing} snapshot entries lack search_terms vs ${publishedMissing} published`);
  }
  return { ok: problems.length === 0, lagDays, snapshotMissing, publishedMissing, problems };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const i = args.indexOf("--max-lag-days");
  const maxLagDays = i >= 0 ? Number(args.splice(i, 2)[1]) : 3;
  const [snapPath, pubPath] = args;
  if (!snapPath || !pubPath) {
    console.error("usage: check-snapshot.mjs <snapshot> <published> [--max-lag-days N]");
    process.exit(2);
  }
  const read = (p) => JSON.parse(readFileSync(p, "utf8"));
  const r = snapshotFreshness(read(snapPath), read(pubPath), { maxLagDays });
  if (r.ok) {
    console.log(`snapshot is fresh (${r.lagDays.toFixed(1)} days behind, ${r.snapshotMissing} without search_terms)`);
  } else {
    for (const p of r.problems) console.error(`::error::stale catalog snapshot: ${p}`);
    console.error(
      "Refresh it in this release PR: git fetch origin catalog && git show FETCH_HEAD:catalog.json | gzip -9n > catalog.json.gz"
    );
    process.exitCode = 1;
  }
}

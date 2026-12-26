import { test } from "node:test";
import assert from "node:assert/strict";
import { snapshotFreshness } from "./check-snapshot.mjs";

const cat = (generated_at, entries) => ({ generated_at, entries });
const withTerms = { id: "a", search_terms: ["x"] };

test("snapshotFreshness: the v0.9.6 case — an old snapshot missing terms the published catalog has", () => {
  const snap = cat("2026-12-06T07:36:18Z", [withTerms, { id: "b" }, { id: "c", search_terms: [] }]);
  const pub = cat("2026-12-14T14:12:27Z", [withTerms, { id: "b", search_terms: ["y"] }]);
  const r = snapshotFreshness(snap, pub);
  assert.equal(r.ok, false);
  assert.equal(r.snapshotMissing, 2);
  assert.equal(r.publishedMissing, 0);
  assert.equal(r.problems.length, 2);
});

test("snapshotFreshness: a snapshot taken from the catalog branch a day ago passes", () => {
  const snap = cat("2026-12-13T14:00:00Z", [withTerms]);
  const pub = cat("2026-12-14T14:00:00Z", [withTerms, { id: "new" }]);
  // The published catalog may itself have unenriched entries (no key that day).
  assert.equal(snapshotFreshness(snap, pub).ok, true);
});

test("snapshotFreshness: a missing generated_at is stale, not silently fresh", () => {
  const r = snapshotFreshness(cat(undefined, [withTerms]), cat("2026-12-14T14:00:00Z", [withTerms]));
  assert.equal(r.ok, false);
});

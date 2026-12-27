// Catalog loader. Strategy:
//   0. A published or cached catalog older than the one bundled with this version
//      never wins: right after a release the bundled one can be the newest.
//   1. A cached copy under ~/.cache/claude-omakase/catalog.json newer than the
//      TTL → use it (so a remote is fetched at most once per TTL, not per call).
//   2. Else if CLAUDE_OMAKASE_CATALOG_URL is set → fetch it and cache it (a 304
//      for the cached copy's ETag only renews that copy). The
//      shipped server defaults this to DEFAULT_CATALOG_URL (catalog.json on
//      the repo's `catalog` branch), which is how the daily refresh reaches
//      users without an npm release or a reinstall. "off" disables it.
//   3. Else (or if the fetch fails) the newer of the stale cache and the
//      catalog.json bundled in the npm package.
//   4. Else fail loud with an EMPTY catalog. A live adapter run is only an
//      explicit opt-in via OMAKASE_ALLOW_LIVE_FETCH=1 (never silent).
//
// This is still "serve a pre-built, CI-gated catalog" — never a live scrape of
// upstream sources from the user's machine.

import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, renameSync, rmSync, statSync, utimesSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { bundledCatalogPath, omakaseCacheDir } from "../paths.js";
import { sanitizeCatalog } from "./sanitize.js";
import type { Catalog } from "../types.js";

const TTL_MS = 6 * 60 * 60 * 1000; // 6 hours

export const DEFAULT_CATALOG_URL =
  "https://raw.githubusercontent.com/gyuch-an02/claude-omakase/catalog/catalog.json";

function remoteUrl(): string | null {
  const v = process.env["CLAUDE_OMAKASE_CATALOG_URL"]?.trim();
  return v && v.toLowerCase() !== "off" ? v : null;
}

const cachePath = () => join(omakaseCacheDir(), "catalog.json");

// The parsed & sanitized catalog per file, dropped when the file changes on disk.
// One entry per path: offline, one call reads both the cached and the bundled copy. The
// search index hangs on the returned `entries` array, so a new object costs a new index too.
const memCache = new Map<string, { mtimeMs: number; size: number; catalog: CachedCatalog }>();

// The cache file also says which download it came from. In the same file, so that a copy
// written by an installer or an older version never pairs with a wrong ETag.
type CachedCatalog = Catalog & { remote?: { url: string; etag: string } };

// Public loader: always returns a sanitized catalog so scraped-tag pollution
// (HTML fragments, markup punctuation) never reaches search/recommend.
// `save: false` leaves the disk alone, for commands that promise to change nothing.
export async function load({ save = true }: { save?: boolean } = {}): Promise<Catalog> {
  const remote = remoteUrl();
  const cached = readFreshCache();
  // Without a remote the cache expires within hours and the comparison below takes over.
  if (cached && !(remote && generatedAt(cached) < bundledGeneratedAt())) return cached;

  if (remote) {
    try {
      return await loadRemoteOnce(remote, save);
    } catch (e) {
      console.error(
        `catalog: remote fetch failed, falling back to local catalog: ${(e as Error).message}`
      );
    }
  }

  // Offline with an expired cache: a previously fetched catalog may be newer
  // than the one bundled at publish time (or older, right after an upgrade).
  // Also without a remote: writing the bundled copy over a newer cache would undo a refresh.
  const stale = readCatalogFile(cachePath());
  if (stale && generatedAt(stale) >= bundledGeneratedAt()) return stale;
  const bundled = readCatalogFile(bundledCatalogPath());
  if (bundled) {
    // Refresh the XDG cache copy from the bundled catalog. The proactive hooks
    // (hooks/_shared.mjs catalogPath) read ONLY the cache copy or a path
    // relative to their own install dir — they can't see this package's
    // bundled file. Best-effort: serving the catalog never fails over a cache
    // write.
    if (save) try {
      // After a failed remote fetch, write it already-expired so the remote is
      // retried on the next call instead of being masked for a whole TTL.
      await writeCache(bundled, { expired: Boolean(remote) });
    } catch (e) {
      console.error(`catalog: could not refresh cache copy for hooks: ${(e as Error).message}`);
    }
    return bundled;
  }
  if (stale) return stale;

  // No remote, no fresh cache, no bundled catalog. By design the serving path
  // does NOT fetch sources live (see claude-omakase/CLAUDE.md) — federation is a
  // build-time, human-reviewed step. So we fail LOUD with an empty catalog rather
  // than silently turning the stdio server into a slow live web scraper.
  //
  // The live adapter run is kept only as an explicit, opt-in escape hatch behind
  // OMAKASE_ALLOW_LIVE_FETCH (e.g. local dev before the first `build:catalog`).
  if (process.env["OMAKASE_ALLOW_LIVE_FETCH"] !== "1") {
    console.error(
      "catalog: no remote, no fresh cache, and no bundled catalog.json found. " +
        "Serving an EMPTY catalog. Run `npm run build:catalog` (or ship catalog.json) " +
        "to populate it. To allow a one-off live federation instead, set " +
        "OMAKASE_ALLOW_LIVE_FETCH=1 (slow; bypasses the human catalog review gate)."
    );
    return { version: 1, generated_at: new Date().toISOString(), entries: [] };
  }

  console.error(
    "catalog: OMAKASE_ALLOW_LIVE_FETCH=1 — running a live federation as a fallback. " +
      "This is slow and bypasses the human catalog review gate; prefer a built catalog.json."
  );
  const { fetchAll } = await import("../adapters/index.js");
  const entries = await fetchAll();
  const catalog = sanitizeCatalog({
    version: 1,
    generated_at: new Date().toISOString(),
    entries,
  });
  if (save) await writeCache(catalog);
  return catalog;
}

function generatedAt(catalog: Catalog): number {
  return Date.parse(catalog.generated_at) || 0;
}

// Read from the first bytes: parsing the whole 12 MB file on every call would be slow.
function bundledGeneratedAt(): number {
  try {
    const fd = openSync(bundledCatalogPath(), "r");
    try {
      const head = Buffer.alloc(200);
      readSync(fd, head, 0, head.length, 0);
      return Date.parse(/"generated_at":\s*"([^"]+)"/.exec(head.toString("utf8"))?.[1] ?? "") || 0;
    } finally {
      closeSync(fd);
    }
  } catch {
    return 0; // no bundled catalog
  }
}

// One download at a time, and after a failure none for a while: on a slow or dead
// network every tool call used to wait out the full 15 s timeout.
const REMOTE_RETRY_MS = 5 * 60 * 1000;
let remoteTry: { key: string; at: number; result: Promise<Catalog> } | null = null;

const REMOTE_WAIT_MS = 4000;

// Wait a few seconds, then answer from the local copy: the download goes on and the
// next call finds it in the cache.
async function loadRemoteOnce(url: string, save: boolean): Promise<Catalog> {
  const { at, result } = startRemote(url, save);
  if (!bundledGeneratedAt()) return result;
  let timer: NodeJS.Timeout | undefined;
  const slow = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error("still downloading; the next search will use it")),
      Math.max(0, at + REMOTE_WAIT_MS - Date.now())
    );
  });
  try {
    return await Promise.race([result, slow]);
  } finally {
    clearTimeout(timer);
  }
}

function startRemote(url: string, save: boolean): { at: number; result: Promise<Catalog> } {
  const key = `${url} ${cachePath()} ${save}`;
  if (remoteTry?.key === key && Date.now() - remoteTry.at < REMOTE_RETRY_MS) return remoteTry;
  const attempt = { key, at: Date.now(), result: loadRemote(url, save) };
  remoteTry = attempt;
  attempt.result.then(
    () => {
      if (remoteTry === attempt) remoteTry = null; // the cache file serves it from here
    },
    () => {} // reported by the caller; the rejection stays cached until the retry time
  );
  return attempt;
}

async function loadRemote(url: string, save: boolean): Promise<Catalog> {
  // Timeout so a hung remote can't stall the serving path — the loader's catch
  // logs and falls through to the cached/bundled catalog instead.
  const cached = readCatalogFile(cachePath());
  const known = cached?.remote?.url === url ? cached.remote : undefined;
  const res = await fetch(url, {
    signal: AbortSignal.timeout(15_000),
    ...(known ? { headers: { "If-None-Match": known.etag } } : {}),
  });
  if (res.status === 304 && cached) {
    const upgrade = generatedAt(cached) < bundledGeneratedAt() ? readCatalogFile(bundledCatalogPath()) : null;
    if (save) {
      if (upgrade) await writeCache({ ...upgrade, remote: known });
      else renewCache();
    }
    return upgrade ?? cached;
  }
  if (!res.ok) throw new Error(`catalog fetch ${url}: ${res.status}`);
  const catalog = normalizeCatalog((await res.json()) as unknown);
  if (!catalog) {
    // Throw (not silently accept) so loadRaw's catch logs it and falls through
    // to the cached/bundled catalog instead of serving an empty one.
    throw new Error(`catalog fetch ${url}: response is not a valid catalog`);
  }
  // An empty or gutted remote would otherwise be cached and served for a whole
  // TTL. The publish step refuses <500 entries; mirror that guard here.
  const bundled = readCatalogFile(bundledCatalogPath());
  const bundledCount = bundled?.entries.length ?? 0;
  if (catalog.entries.length === 0 || catalog.entries.length < bundledCount / 2) {
    throw new Error(
      `catalog fetch ${url}: only ${catalog.entries.length} valid entries (bundled has ${bundledCount}); refusing`
    );
  }
  const newest = bundled && generatedAt(bundled) > generatedAt(catalog) ? bundled : sanitizeCatalog(catalog);
  const etag = res.headers.get("etag");
  if (save) await writeCache({ ...newest, remote: etag ? { url, etag } : undefined });
  if (newest !== bundled) memCache.delete(bundledCatalogPath()); // no longer served: free its memory
  return newest;
}

function readFreshCache(): Catalog | null {
  const path = cachePath();
  if (!existsSync(path)) return null;
  if (Date.now() - statSync(path).mtimeMs > TTL_MS) return null;
  return readCatalogFile(path);
}

// Parse a catalog file, returning null when it is missing, bad JSON OR a structurally invalid
// catalog (e.g. missing `entries`). Returning null lets the loader fall through
// to the next source rather than crash downstream on `entries.map`.
function readCatalogFile(path: string): CachedCatalog | null {
  try {
    const st = statSync(path);
    const hit = memCache.get(path);
    if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.catalog;
    const normalized = normalizeCatalog(JSON.parse(readFileSync(path, "utf8")) as unknown);
    if (!normalized) return null;
    const sanitized = sanitizeCatalog(normalized);
    memCache.set(path, { mtimeMs: st.mtimeMs, size: st.size, catalog: sanitized });
    return sanitized;
  } catch {
    return null;
  }
}

function isCatalogShape(x: unknown): x is Catalog {
  return typeof x === "object" && x !== null && Array.isArray((x as { entries?: unknown }).entries);
}

// Drop entries that aren't even entry-shaped: one `null` used to crash every
// catalog tool ("Cannot read properties of null (reading 'tags')").
function normalizeCatalog(x: unknown): Catalog | null {
  if (!isCatalogShape(x)) return null;
  const entries = x.entries.filter(
    (e: unknown) =>
      typeof e === "object" &&
      e !== null &&
      typeof (e as { id?: unknown }).id === "string" &&
      typeof (e as { name?: unknown }).name === "string" &&
      typeof (e as { description?: unknown }).description === "string" &&
      Array.isArray((e as { tags?: unknown }).tags) &&
      typeof (e as { install?: unknown }).install === "object" &&
      (e as { install?: unknown }).install !== null
  );
  return { ...x, entries };
}

// The remote still has what we cached: start a new TTL without rewriting the file.
function renewCache(): void {
  const path = cachePath();
  const before = statSync(path);
  const hit = memCache.get(path);
  const now = new Date();
  utimesSync(path, now, now);
  if (hit && hit.mtimeMs === before.mtimeMs && hit.size === before.size) hit.mtimeMs = statSync(path).mtimeMs;
}

/** `catalog` must be sanitized: later loads are answered with it, without reading the file. */
async function writeCache(catalog: CachedCatalog, opts: { expired?: boolean } = {}): Promise<void> {
  const dir = omakaseCacheDir();
  mkdirSync(dir, { recursive: true });
  const finalPath = cachePath();
  const tmpPath = join(
    dir,
    `.catalog.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`
  );
  try {
    await writeFile(tmpPath, JSON.stringify(catalog) + "\n", "utf8");
    if (opts.expired) {
      const old = new Date(Date.now() - TTL_MS - 1000);
      utimesSync(tmpPath, old, old);
    }
    const { mtimeMs, size } = statSync(tmpPath);
    renameSync(tmpPath, finalPath);
    memCache.set(finalPath, { mtimeMs, size, catalog });
  } catch (e) {
    rmSync(tmpPath, { force: true });
    throw e;
  }
}

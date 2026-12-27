import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { existsSync, readFileSync } from "node:fs";
import { load } from "./cache.js";
import { bundledCatalogPath } from "../paths.js";

// A remote must look like a real catalog (not empty, not gutted vs bundled).
const fullEntries = () =>
  (JSON.parse(readFileSync(bundledCatalogPath(), "utf8")) as { entries: unknown[] }).entries;

test("load: malformed remote catalog (no entries array) falls back instead of crashing", async () => {
  const cacheDir = await mkdtemp(join(tmpdir(), "omakase-cache-"));
  const originalCache = process.env["XDG_CACHE_HOME"];
  const originalRemote = process.env["CLAUDE_OMAKASE_CATALOG_URL"];
  const originalFetch = globalThis.fetch;
  const originalError = console.error;
  const logged: string[] = [];
  console.error = (message?: unknown) => {
    logged.push(String(message));
  };
  // Valid JSON, but structurally bogus: no `entries` array. This used to crash
  // downstream on `entries.map` in sanitizeCatalog.
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ version: 1, generated_at: "x" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  process.env["XDG_CACHE_HOME"] = cacheDir;
  process.env["CLAUDE_OMAKASE_CATALOG_URL"] = "https://example.invalid/catalog.json";

  try {
    const catalog = await load();
    assert.ok(Array.isArray(catalog.entries), "load() must return a usable catalog, not throw");
    assert.ok(logged.some((line) => /falling back/.test(line)), "the malformed remote is logged");
  } finally {
    globalThis.fetch = originalFetch;
    console.error = originalError;
    if (originalCache === undefined) delete process.env["XDG_CACHE_HOME"];
    else process.env["XDG_CACHE_HOME"] = originalCache;
    if (originalRemote === undefined) delete process.env["CLAUDE_OMAKASE_CATALOG_URL"];
    else process.env["CLAUDE_OMAKASE_CATALOG_URL"] = originalRemote;
    await rm(cacheDir, { recursive: true, force: true });
  }
});

test("load: remote catalog failure falls back to bundled catalog", async () => {
  const cacheDir = await mkdtemp(join(tmpdir(), "omakase-cache-"));
  const originalCache = process.env["XDG_CACHE_HOME"];
  const originalRemote = process.env["CLAUDE_OMAKASE_CATALOG_URL"];
  const originalFetch = globalThis.fetch;
  const originalError = console.error;
  const logged: string[] = [];
  console.error = (message?: unknown) => {
    logged.push(String(message));
  };
  globalThis.fetch = async () => {
    throw new TypeError("network failure");
  };
  process.env["XDG_CACHE_HOME"] = cacheDir;
  process.env["CLAUDE_OMAKASE_CATALOG_URL"] = "https://example.invalid/catalog.json";

  try {
    const catalog = await load();

    assert.equal(catalog.version, 1);
    assert.ok(Array.isArray(catalog.entries));
    assert.ok(logged.some((line) => /remote fetch failed, falling back/.test(line)));
  } finally {
    globalThis.fetch = originalFetch;
    console.error = originalError;
    if (originalCache === undefined) {
      delete process.env["XDG_CACHE_HOME"];
    } else {
      process.env["XDG_CACHE_HOME"] = originalCache;
    }
    if (originalRemote === undefined) {
      delete process.env["CLAUDE_OMAKASE_CATALOG_URL"];
    } else {
      process.env["CLAUDE_OMAKASE_CATALOG_URL"] = originalRemote;
    }
    await rm(cacheDir, { recursive: true, force: true });
  }
});

test("load: serving from the bundled catalog seeds the XDG cache copy for the hooks", async () => {
  const cacheDir = await mkdtemp(join(tmpdir(), "omakase-cache-"));
  const originalCache = process.env["XDG_CACHE_HOME"];
  const originalRemote = process.env["CLAUDE_OMAKASE_CATALOG_URL"];
  process.env["XDG_CACHE_HOME"] = cacheDir;
  delete process.env["CLAUDE_OMAKASE_CATALOG_URL"];

  try {
    const catalog = await load();
    assert.ok(Array.isArray(catalog.entries));
    // The proactive hooks can only read the XDG cache copy (or a path relative
    // to their own install dir) — never this package's bundled file. Serving
    // from bundled must therefore refresh the cache copy.
    const cached = JSON.parse(
      await readFile(join(cacheDir, "claude-omakase", "catalog.json"), "utf8")
    );
    assert.ok(Array.isArray(cached.entries), "cache copy seeded from the bundled catalog");
  } finally {
    if (originalCache === undefined) delete process.env["XDG_CACHE_HOME"];
    else process.env["XDG_CACHE_HOME"] = originalCache;
    if (originalRemote === undefined) delete process.env["CLAUDE_OMAKASE_CATALOG_URL"];
    else process.env["CLAUDE_OMAKASE_CATALOG_URL"] = originalRemote;
    await rm(cacheDir, { recursive: true, force: true });
  }
});

test("load: valid remote catalog writes cache atomically without leaving temp files", async () => {
  const cacheDir = await mkdtemp(join(tmpdir(), "omakase-cache-"));
  const originalCache = process.env["XDG_CACHE_HOME"];
  const originalRemote = process.env["CLAUDE_OMAKASE_CATALOG_URL"];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(
      JSON.stringify({
        version: 1,
        generated_at: "2099-06-04T00:00:00.000Z",
        entries: fullEntries(),
      }),
      { status: 200, headers: { "content-type": "application/json" } }
    );
  process.env["XDG_CACHE_HOME"] = cacheDir;
  process.env["CLAUDE_OMAKASE_CATALOG_URL"] = "https://example.invalid/catalog.json";

  try {
    const catalog = await load();

    assert.equal(catalog.generated_at, "2099-06-04T00:00:00.000Z");
    const dir = join(cacheDir, "claude-omakase");
    assert.deepEqual((await readdir(dir)).sort(), ["catalog.json"]);
    assert.equal(
      JSON.parse(await readFile(join(dir, "catalog.json"), "utf8")).generated_at,
      "2099-06-04T00:00:00.000Z"
    );
  } finally {
    globalThis.fetch = originalFetch;
    if (originalCache === undefined) delete process.env["XDG_CACHE_HOME"];
    else process.env["XDG_CACHE_HOME"] = originalCache;
    if (originalRemote === undefined) delete process.env["CLAUDE_OMAKASE_CATALOG_URL"];
    else process.env["CLAUDE_OMAKASE_CATALOG_URL"] = originalRemote;
    await rm(cacheDir, { recursive: true, force: true });
  }
});

test("load: a fresh cache is served without touching the remote; 'off' disables the remote", async () => {
  const cacheDir = await mkdtemp(join(tmpdir(), "omakase-cache-"));
  const originalCache = process.env["XDG_CACHE_HOME"];
  const originalRemote = process.env["CLAUDE_OMAKASE_CATALOG_URL"];
  const originalFetch = globalThis.fetch;
  let fetches = 0;
  globalThis.fetch = async () => {
    fetches++;
    return new Response(
      JSON.stringify({ version: 1, generated_at: "2099-12-01T00:00:00.000Z", entries: fullEntries() }),
      { status: 200 }
    );
  };
  process.env["XDG_CACHE_HOME"] = cacheDir;
  process.env["CLAUDE_OMAKASE_CATALOG_URL"] = "https://example.invalid/catalog.json";
  try {
    assert.equal((await load()).generated_at, "2099-12-01T00:00:00.000Z");
    await load();
    assert.equal(fetches, 1, "second load is served from the cache within the TTL");

    await rm(join(cacheDir, "claude-omakase"), { recursive: true, force: true });
    process.env["CLAUDE_OMAKASE_CATALOG_URL"] = "off";
    await load();
    assert.equal(fetches, 1, "'off' never fetches");
  } finally {
    globalThis.fetch = originalFetch;
    if (originalCache === undefined) delete process.env["XDG_CACHE_HOME"];
    else process.env["XDG_CACHE_HOME"] = originalCache;
    if (originalRemote === undefined) delete process.env["CLAUDE_OMAKASE_CATALOG_URL"];
    else process.env["CLAUDE_OMAKASE_CATALOG_URL"] = originalRemote;
    await rm(cacheDir, { recursive: true, force: true });
  }
});

test("load: an empty or gutted remote is refused, and junk entries are dropped", async () => {
  const cacheDir = await mkdtemp(join(tmpdir(), "omakase-cache-"));
  const originalCache = process.env["XDG_CACHE_HOME"];
  const originalRemote = process.env["CLAUDE_OMAKASE_CATALOG_URL"];
  const originalFetch = globalThis.fetch;
  const originalError = console.error;
  console.error = () => {};
  process.env["XDG_CACHE_HOME"] = cacheDir;
  process.env["CLAUDE_OMAKASE_CATALOG_URL"] = "https://example.invalid/catalog.json";
  const serve = (entries: unknown[]) => {
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ version: 1, generated_at: "2099-01-01T00:00:00.000Z", entries }), { status: 200 });
  };
  try {
    serve([]);
    assert.notEqual((await load()).generated_at, "2099-01-01T00:00:00.000Z", "empty remote not served");

    await rm(join(cacheDir, "claude-omakase"), { recursive: true, force: true });
    process.env["CLAUDE_OMAKASE_CATALOG_URL"] = "https://example.invalid/other.json"; // the failed one is not retried yet
    serve([null, ...fullEntries()]);
    const c = await load();
    assert.equal(c.generated_at, "2099-01-01T00:00:00.000Z");
    assert.ok(c.entries.every((e) => e && typeof e.id === "string"), "null entry dropped");
  } finally {
    globalThis.fetch = originalFetch;
    console.error = originalError;
    if (originalCache === undefined) delete process.env["XDG_CACHE_HOME"];
    else process.env["XDG_CACHE_HOME"] = originalCache;
    if (originalRemote === undefined) delete process.env["CLAUDE_OMAKASE_CATALOG_URL"];
    else process.env["CLAUDE_OMAKASE_CATALOG_URL"] = originalRemote;
    await rm(cacheDir, { recursive: true, force: true });
  }
});

test("load: a dead network is not waited for on every call, and never replaces a newer cache", async () => {
  const cacheDir = await mkdtemp(join(tmpdir(), "omakase-cache-"));
  const saved = { x: process.env["XDG_CACHE_HOME"], u: process.env["CLAUDE_OMAKASE_CATALOG_URL"], f: globalThis.fetch, e: console.error };
  console.error = () => {};
  process.env["XDG_CACHE_HOME"] = cacheDir;
  const path = join(cacheDir, "claude-omakase", "catalog.json");
  await mkdir(join(cacheDir, "claude-omakase"), { recursive: true });
  const old = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const good = { id: "a", name: "a", description: "d", tags: [], install: {} };
  await writeFile(path, JSON.stringify({ version: 1, generated_at: "2099-01-01", entries: [good, { id: "b", name: "b" }] }), "utf8");
  await utimes(path, old, old);
  let fetches = 0;
  globalThis.fetch = async () => {
    fetches++;
    throw new TypeError("network failure");
  };
  try {
    delete process.env["CLAUDE_OMAKASE_CATALOG_URL"]; // as in `claude-omakase check`
    assert.deepEqual((await load()).entries.map((e) => e.id), ["a"], "newer expired cache served; entry without install dropped");
    assert.match(await readFile(path, "utf8"), /2099-01-01/);
    process.env["CLAUDE_OMAKASE_CATALOG_URL"] = "https://example.invalid/dead.json";
    await Promise.all([load(), load()]);
    await load();
    assert.equal(fetches, 1);
  } finally {
    globalThis.fetch = saved.f;
    console.error = saved.e;
    if (saved.x === undefined) delete process.env["XDG_CACHE_HOME"];
    else process.env["XDG_CACHE_HOME"] = saved.x;
    if (saved.u === undefined) delete process.env["CLAUDE_OMAKASE_CATALOG_URL"];
    else process.env["CLAUDE_OMAKASE_CATALOG_URL"] = saved.u;
    await rm(cacheDir, { recursive: true, force: true });
  }
});

test("load: a published or cached catalog older than the bundled one never wins; save: false writes nothing", async () => {
  const cacheDir = await mkdtemp(join(tmpdir(), "omakase-cache-"));
  const saved = { x: process.env["XDG_CACHE_HOME"], u: process.env["CLAUDE_OMAKASE_CATALOG_URL"], f: globalThis.fetch };
  process.env["XDG_CACHE_HOME"] = cacheDir;
  process.env["CLAUDE_OMAKASE_CATALOG_URL"] = "https://example.invalid/older.json";
  const dir = join(cacheDir, "claude-omakase");
  const bundled = (JSON.parse(await readFile(bundledCatalogPath(), "utf8")) as { generated_at: string }).generated_at;
  const older = JSON.stringify({ version: 1, generated_at: "2020-01-01T00:00:00.000Z", entries: fullEntries() });
  let fetches = 0;
  globalThis.fetch = async () => {
    fetches++;
    return new Response(older);
  };
  try {
    assert.equal((await load({ save: false })).generated_at, bundled);
    assert.equal(existsSync(dir), false, "nothing written");
    delete process.env["CLAUDE_OMAKASE_CATALOG_URL"];
    await load({ save: false });
    assert.equal(existsSync(dir), false, "nothing written without a remote either");

    // Just upgraded: the cache is minutes old, but from before the release.
    process.env["CLAUDE_OMAKASE_CATALOG_URL"] = "https://example.invalid/older.json";
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "catalog.json"), older, "utf8");
    fetches = 0;
    assert.equal((await load()).generated_at, bundled);
    assert.equal((await load()).generated_at, bundled);
    assert.equal(fetches, 1, "the older remote is not downloaded again on every call");
  } finally {
    globalThis.fetch = saved.f;
    if (saved.x === undefined) delete process.env["XDG_CACHE_HOME"];
    else process.env["XDG_CACHE_HOME"] = saved.x;
    if (saved.u === undefined) delete process.env["CLAUDE_OMAKASE_CATALOG_URL"];
    else process.env["CLAUDE_OMAKASE_CATALOG_URL"] = saved.u;
    await rm(cacheDir, { recursive: true, force: true });
  }
});

test("load: the parsed catalog is reused offline, after a refresh and after a 304", async () => {
  const cacheDir = await mkdtemp(join(tmpdir(), "omakase-cache-"));
  const saved = { x: process.env["XDG_CACHE_HOME"], u: process.env["CLAUDE_OMAKASE_CATALOG_URL"], f: globalThis.fetch, e: console.error };
  console.error = () => {};
  process.env["XDG_CACHE_HOME"] = cacheDir;
  process.env["CLAUDE_OMAKASE_CATALOG_URL"] = "https://example.invalid/reuse.json";
  const path = join(cacheDir, "claude-omakase", "catalog.json");
  const expire = () => utimes(path, new Date(0), new Date(0));
  try {
    globalThis.fetch = async () => {
      throw new TypeError("network failure");
    };
    // ok(a === b): a failing equal() would print both catalogs.
    const offline = await load();
    assert.ok((await load()) === offline, "second offline call");
    assert.ok((await load()) === offline, "third offline call");

    // A new object per call would also rebuild the search index, which hangs on `entries`.
    process.env["CLAUDE_OMAKASE_CATALOG_URL"] = "https://example.invalid/etag.json";
    const [first, ...rest] = fullEntries() as { tags: string[] }[];
    const entries = [{ ...first!, tags: ["<a", "good-tag"] }, ...rest];
    const sent: (string | null)[] = [];
    let generated_at = "2099-01-01T00:00:00.000Z";
    globalThis.fetch = async (_url, init) => {
      const known = new Headers(init?.headers).get("if-none-match");
      sent.push(known);
      if (known) return new Response(null, { status: 304 });
      return new Response(JSON.stringify({ version: 1, generated_at, entries }), { headers: { etag: 'W/"one"' } });
    };
    const fresh = await load();
    assert.deepEqual(fresh.entries[0]!.tags, ["good-tag"]);
    assert.ok((await load()).entries === fresh.entries, "from the cache file just written");
    await expire();
    await load(); // reads the file again: its date changed
    const renewed = await load();
    assert.deepEqual(sent, [null, 'W/"one"'], "one download, then one conditional request");
    assert.deepEqual(renewed.entries[0]!.tags, ["good-tag"]);
    assert.ok((await load()).entries === renewed.entries, "after the 304");

    // Upgraded to a version whose bundled catalog is newer than an unchanged remote.
    generated_at = "2020-01-01T00:00:00.000Z";
    await writeFile(path, JSON.stringify({ version: 1, generated_at, entries, remote: { url: "https://example.invalid/etag.json", etag: 'W/"one"' } }));
    assert.equal((await load()).generated_at, offline.generated_at);
    assert.equal((await load()).generated_at, offline.generated_at);
    assert.equal(sent.length, 3, "asked once");

    // Another address: its ETag is not the one we know.
    process.env["CLAUDE_OMAKASE_CATALOG_URL"] = "https://example.invalid/moved.json";
    await expire();
    await load();
    assert.equal(sent.at(-1), null);
  } finally {
    globalThis.fetch = saved.f;
    console.error = saved.e;
    if (saved.x === undefined) delete process.env["XDG_CACHE_HOME"];
    else process.env["XDG_CACHE_HOME"] = saved.x;
    if (saved.u === undefined) delete process.env["CLAUDE_OMAKASE_CATALOG_URL"];
    else process.env["CLAUDE_OMAKASE_CATALOG_URL"] = saved.u;
    await rm(cacheDir, { recursive: true, force: true });
  }
});

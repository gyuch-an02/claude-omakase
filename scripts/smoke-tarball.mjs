#!/usr/bin/env node
// Packs the npm package, installs it into an empty folder and runs every command in it:
//
//   node scripts/smoke-tarball.mjs
//
// Catches a missing `files` entry, a bundled module that looks for its files in the wrong
// folder, a broken bin or stray stdout text. Never touches your own Claude folder.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), "omakase-smoke-"));
const claude = join(tmp, "claude");
const env = {
  ...process.env,
  HOME: tmp,
  USERPROFILE: tmp,
  CLAUDE_CONFIG_DIR: claude,
  CLAUDE_OMAKASE_SKILLS_DIR: join(claude, "skills"),
  XDG_CACHE_HOME: join(tmp, "cache"),
  XDG_CONFIG_HOME: join(tmp, "config"),
  XDG_DATA_HOME: join(tmp, "data"),
  CLAUDE_OMAKASE_CATALOG_URL: "off",
};

// npm and the bins are .cmd files on Windows, which only a shell can start.
const shell = process.platform === "win32";
function run(command, args, options = {}) {
  // A quoted bare "npm" makes npm.cmd look for itself in the current folder, so quote only what has other characters.
  const q = (s) => (shell && !/^[\w.-]+$/.test(s) ? `"${s}"` : s);
  const r = spawnSync(q(command), args.map(q), { cwd: tmp, env, shell, encoding: "utf8", timeout: 120_000, ...options });
  assert.equal(r.status, 0, `${command} ${args.join(" ")}\n${r.error ?? ""}\n${r.stdout}\n${r.stderr}`);
  return r.stdout;
}

try {
  run("npm", ["pack", "--pack-destination", tmp], { cwd: root, env: process.env });
  const tgz = readdirSync(tmp).find((f) => f.endsWith(".tgz"));
  run("npm", ["install", "--no-audit", "--no-fund", "--prefix", tmp, join(tmp, tgz)], { env: process.env });
  const modules = join(tmp, "node_modules");
  assert.deepEqual(readdirSync(modules).filter((f) => !f.startsWith(".")), ["claude-omakase"], "installs no other package");
  const pkgDir = join(modules, "claude-omakase");
  const pkg = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8"));
  assert.deepEqual(Object.keys(pkg.bin).sort(), ["claude-omakase", "claude-omakase-install", "omakase"], "a new bin needs a check here");
  const bin = (name) => join(modules, ".bin", name);

  // The server, as an MCP client starts it; it exits when its input ends.
  const call = (id, method, params) => ({ jsonrpc: "2.0", id, method, params });
  const input = [
    call(1, "initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "smoke", version: "1" } }),
    { jsonrpc: "2.0", method: "notifications/initialized" },
    call(2, "tools/list", {}),
    call(3, "prompts/list", {}),
    call(4, "tools/call", { name: "find_skill", arguments: { task_description: "pdf form" } }),
  ].map((m) => JSON.stringify(m) + "\n").join("");
  const replies = run(bin("claude-omakase"), [], { input }).trim().split("\n").map((l) => JSON.parse(l));
  const result = (id) => replies.find((m) => m.id === id)?.result;
  assert.equal(result(1)?.serverInfo.version, pkg.version);
  assert.ok(result(2).tools.length >= 10);
  assert.match(JSON.stringify(result(2)), /human-resources/, "profiles/ is found");
  assert.ok(result(3).prompts.length >= 3);
  assert.ok(JSON.parse(result(4).content[0].text).total_in_catalog >= 500, "catalog.json is found");

  assert.equal(run(bin("omakase"), ["--version"]).trim(), pkg.version);

  mkdirSync(join(claude, "skills", "smoke-skill"), { recursive: true });
  writeFileSync(join(claude, "skills", "smoke-skill", "SKILL.md"), "---\nname: smoke-skill\ndescription: A test.\n---\nHello\n");
  assert.match(run(bin("omakase"), ["check"]), /smoke-skill/);

  run(bin("claude-omakase-install"), []);
  const hooks = join(claude, "hooks", "omakase");
  assert.ok(existsSync(join(claude, "skills", "omakase-chef", "SKILL.md")));
  run(process.execPath, [join(hooks, "omakase-suggest.mjs")], { input: "{}" });

  // The opt-in live fetch (OMAKASE_ALLOW_LIVE_FETCH) reads handpicked/.
  const adapters = await import(pathToFileURL(join(pkgDir, "dist", "adapters", "index.js")).href);
  assert.ok((await adapters.fetchAll(["handpicked"])).length > 0, "handpicked/ is found");

  console.log(`Tarball smoke OK: v${pkg.version}, ${result(2).tools.length} tools, bins ${Object.keys(pkg.bin).join(", ")}`);
} finally {
  rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
}

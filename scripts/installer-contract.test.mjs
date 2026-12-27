// Structural regression guards for bugs that unit tests can't pin down because
// they live in the SEAMS between files:
//
//   1. The installers (install.sh + src/cli/install.ts) once copied the three
//      hook entry points but not _shared.mjs / retrieval.mjs that they import —
//      every installed hook died with ERR_MODULE_NOT_FOUND. These tests derive
//      the hooks' real import closure from source and assert both installers
//      ship all of it, so adding a new hook module without updating the
//      installers fails CI.
//
//   2. catalog-refresh.yml once declared the same env key twice; YAML
//      last-key-wins silently downgraded the skillsmp request budget. The
//      duplicate-key scan below fails on any repeated key in the same mapping
//      block of any workflow file.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));

function shHookFiles() {
  const sh = readFileSync(join(repoRoot, "install.sh"), "utf8");
  const m = sh.match(/^HOOK_FILES="([^"]+)"/m);
  assert.ok(m, "install.sh must declare HOOK_FILES");
  return m[1].split(/\s+/).filter(Boolean);
}

function tsHookFiles() {
  const ts = readFileSync(join(repoRoot, "src", "cli", "install.ts"), "utf8");
  const m = ts.match(/const HOOK_FILES = \[([^\]]+)\]/);
  assert.ok(m, "src/cli/install.ts must declare HOOK_FILES");
  return [...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]);
}

// Transitive closure of local ./x.mjs imports, starting from the given files.
function importClosure(startFiles) {
  const hooksDir = join(repoRoot, "hooks");
  const seen = new Set();
  const queue = [...startFiles];
  while (queue.length > 0) {
    const file = queue.shift();
    if (seen.has(file)) continue;
    seen.add(file);
    const body = readFileSync(join(hooksDir, file), "utf8");
    for (const m of body.matchAll(/from\s+"\.\/([^"]+\.mjs)"/g)) {
      if (!seen.has(m[1])) queue.push(m[1]);
    }
  }
  return seen;
}

test("installer contract: install.sh and cli/install.ts ship the same hook files", () => {
  assert.deepEqual(shHookFiles().sort(), tsHookFiles().sort());
});

test("installer contract: install.sh downloads every role profile", () => {
  const sh = readFileSync(join(repoRoot, "install.sh"), "utf8");
  const listed = sh.match(/^PROFILES="([^"]+)"/m)?.[1].split(" ");
  assert.deepEqual(listed, readdirSync(join(repoRoot, "profiles")).filter((f) => f.endsWith(".json")).sort());
});

test("installer contract: HOOK_FILES covers every hook's transitive local imports", () => {
  const shipped = new Set(shHookFiles());
  // Entry points = the shipped files that are actual hooks (omakase-*.mjs);
  // everything they import locally must be shipped too, or the installed copy
  // dies with ERR_MODULE_NOT_FOUND from ~/.claude/hooks/omakase/.
  const entryPoints = [...shipped].filter((f) => f.startsWith("omakase-"));
  assert.ok(entryPoints.length >= 3, "expected the three omakase-* hook entry points");
  for (const file of importClosure(entryPoints)) {
    assert.ok(shipped.has(file), `hooks/${file} is imported by a shipped hook but missing from HOOK_FILES in BOTH installers`);
  }
});

test("installer contract: every shipped hook file exists in hooks/", () => {
  const present = new Set(readdirSync(join(repoRoot, "hooks")));
  for (const file of shHookFiles()) {
    assert.ok(present.has(file), `HOOK_FILES lists hooks/${file}, which does not exist`);
  }
});

test("installer contract: both installers seed the hooks' catalog cache", () => {
  const sh = readFileSync(join(repoRoot, "install.sh"), "utf8");
  const ts = readFileSync(join(repoRoot, "src", "cli", "install.ts"), "utf8");
  // The hooks can only read ~/.cache/claude-omakase/catalog.json (or a path
  // relative to their own install dir, which the installers don't populate) —
  // an installer that stops seeding it silently kills the suggest hook.
  assert.match(sh, /seed_catalog_cache\b[\s\S]*\bseed_catalog_cache\b/, "install.sh must define AND call seed_catalog_cache");
  assert.match(ts, /seedCatalogCache\(\);/, "cli/install.ts must call seedCatalogCache()");
});

// --- plugin packaging contract ---
// The repo doubles as a Claude Code plugin (+ its own marketplace). These seams
// break silently: a hook command pointing at a renamed file, a stale version,
// or a skill dir that drifted from the installers' copy source.

function pluginJson() {
  return JSON.parse(readFileSync(join(repoRoot, ".claude-plugin", "plugin.json"), "utf8"));
}

test("plugin contract: no committed file is over the plugin directory's 5 MiB limit", () => {
  const files = execFileSync("git", ["ls-files", "-z"], { cwd: repoRoot, encoding: "utf8" }).split("\0").filter(Boolean);
  const big = files.filter((f) => existsSync(join(repoRoot, f)) && statSync(join(repoRoot, f)).size > 5 * 1024 * 1024);
  assert.deepEqual(big, []);
});

test("plugin contract: installing the plugin downloads no npm packages", () => {
  // Claude Code installs a plugin's npm packages when package.json sits beside a lock file:
  // 140 MB that nothing in the plugin uses (the hooks have no imports, the server comes from npx).
  // It skips a package.json that has "overrides", even an empty one:
  // https://code.claude.com/docs/en/plugins/loading ("No overrides or patches").
  const pkg = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8"));
  assert.ok(pkg.overrides, 'keep "overrides" in package.json');
  // With runtime dependencies /plugin would also show "packages not installed", and npx would download them.
  assert.equal(pkg.dependencies, undefined, "scripts/build.mjs bundles what the server needs: add packages to devDependencies");
});

test("plugin contract: with only catalog.json.gz beside them, the hooks still have a catalog", () => {
  const dir = mkdtempSync(join(tmpdir(), "omk-plugin-"));
  try {
    cpSync(join(repoRoot, "hooks"), join(dir, "hooks"), { recursive: true });
    cpSync(join(repoRoot, "catalog.json.gz"), join(dir, "catalog.json.gz"));
    const shared = pathToFileURL(join(dir, "hooks", "_shared.mjs")).href;
    const code = `import(${JSON.stringify(shared)}).then((m) => console.log(m.loadCatalogEntries().length))`;
    const env = { ...process.env, XDG_CACHE_HOME: join(dir, "cache") };
    const count = Number(execFileSync(process.execPath, ["-e", code], { env, encoding: "utf8" }));
    assert.ok(count >= 500, `got ${count} entries`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("plugin contract: plugin.json version matches package.json", () => {
  const pkg = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8"));
  assert.equal(
    pluginJson().version,
    pkg.version,
    "bump .claude-plugin/plugin.json together with package.json — plugin users only update on a version change"
  );
});

test("plugin contract: .mcp.json pins the MCP server to the exact package.json version", () => {
  const pkg = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8"));
  const mcp = JSON.parse(readFileSync(join(repoRoot, ".mcp.json"), "utf8"));
  const args = mcp?.mcpServers?.omakase?.args ?? [];
  assert.ok(
    args.includes(`claude-omakase@${pkg.version}`),
    `.mcp.json must pin claude-omakase@${pkg.version} so plugin hooks and MCP server versions never drift (got: ${JSON.stringify(args)})`
  );
});

test("plugin contract: hooks.json references only files shipped in hooks/", () => {
  const cfg = JSON.parse(readFileSync(join(repoRoot, "hooks", "hooks.json"), "utf8"));
  const present = new Set(readdirSync(join(repoRoot, "hooks")));
  const commands = Object.values(cfg.hooks)
    .flat()
    .flatMap((g) => g.hooks)
    .map((h) => h.command);
  assert.ok(commands.length >= 3, "expected the three omakase hook registrations");
  for (const cmd of commands) {
    const m = /\$\{CLAUDE_PLUGIN_ROOT\}\/hooks\/([A-Za-z0-9._-]+\.mjs)/.exec(cmd);
    assert.ok(m, `hooks.json command must reference \${CLAUDE_PLUGIN_ROOT}/hooks/<file>.mjs: ${cmd}`);
    assert.ok(present.has(m[1]), `hooks.json references hooks/${m[1]}, which does not exist`);
  }
});

test("plugin contract: hooks.json registers the same events/matcher as the installer snippet", () => {
  const cfg = JSON.parse(readFileSync(join(repoRoot, "hooks", "hooks.json"), "utf8"));
  assert.deepEqual(
    Object.keys(cfg.hooks).sort(),
    ["PostToolUse", "SessionStart", "UserPromptSubmit"],
    "plugin hooks must cover the same three events as the manual settings.json snippet"
  );
  const postToolUse = cfg.hooks.PostToolUse[0];
  // The repetition hook handles Bash AND the edit tools; registering Bash only
  // silently kills the recurring-document-edit signal for plugin users.
  for (const tool of ["Bash", "Edit", "Write", "MultiEdit", "NotebookEdit"]) {
    assert.match(postToolUse.matcher, new RegExp(`\\b${tool}\\b`), `PostToolUse matcher must include ${tool}`);
  }
});

test("docs contract: the manual hooks snippets use the plugin's PostToolUse matchers, usage tracking in the background", () => {
  // Manual installers copy this snippet; a stale matcher (no Skill|Read) means no
  // usage tracking, so the prune check offers to remove skills they use daily.
  const cfg = JSON.parse(readFileSync(join(repoRoot, "hooks", "hooks.json"), "utf8"));
  const [work, usage] = cfg.hooks.PostToolUse;
  assert.equal(usage.matcher, "Skill|Read");
  // That branch only records usage and prints nothing, so no tool call should wait for it.
  assert.equal(usage.hooks[0].async, true);
  assert.equal(work.hooks[0].async, undefined, "a repetition note must reach Claude in the same turn");
  for (const f of ["README.md", "install.sh", "src/cli/install.ts"]) {
    const text = readFileSync(join(repoRoot, f), "utf8");
    assert.ok(text.includes(`"matcher": "${work.matcher}"`), `${f} must use matcher "${work.matcher}"`);
    assert.match(text, /"matcher": "Skill\|Read"[\s\S]{0,160}"async": true/, f);
  }
});

test("plugin contract: the chef skill lives at the plugin's default skills path", () => {
  // Plugins auto-load skills/<name>/SKILL.md; the installers copy from the same
  // location (src/cli/install.ts URL + install.sh raw URL). If the directory
  // moves again, BOTH distribution channels break at once.
  const present = new Set(readdirSync(join(repoRoot, "skills", "omakase-chef")));
  assert.ok(present.has("SKILL.md"), "skills/omakase-chef/SKILL.md must exist");
  const ts = readFileSync(join(repoRoot, "src", "cli", "install.ts"), "utf8");
  assert.match(ts, /skills\/omakase-chef\/SKILL\.md/, "cli/install.ts must copy from skills/omakase-chef/");
  const sh = readFileSync(join(repoRoot, "install.sh"), "utf8");
  assert.match(sh, /skills\/omakase-chef\/SKILL\.md/, "install.sh must download from skills/omakase-chef/");
});

test("plugin contract: marketplace.json points at this plugin", () => {
  const mp = JSON.parse(
    readFileSync(join(repoRoot, ".claude-plugin", "marketplace.json"), "utf8")
  );
  const entry = mp.plugins.find((p) => p.name === pluginJson().name);
  assert.ok(entry, "marketplace.json must list the plugin by its plugin.json name");
  assert.equal(entry.source, "./", "the marketplace entry must source the repo root");
});

test("workflows: no duplicate keys within a YAML mapping block", () => {
  const dir = join(repoRoot, ".github", "workflows");
  for (const file of readdirSync(dir).filter((f) => /\.ya?ml$/.test(f))) {
    const lines = readFileSync(join(dir, file), "utf8").split("\n");
    // keysAtIndent[indent] = Set of keys seen in the CURRENT mapping block at
    // that indent. A line at a shallower indent, or a new list item, starts a
    // new block and clears deeper levels.
    const keysAtIndent = new Map();
    lines.forEach((raw, i) => {
      const line = raw.replace(/\t/g, "  ");
      if (!line.trim() || line.trim().startsWith("#")) return;
      const m = /^(\s*)(- )?([A-Za-z_][A-Za-z0-9_.-]*):(\s|$)/.exec(line);
      if (!m) return;
      const indent = m[1].length + (m[2] ? m[2].length : 0);
      const key = m[3];
      for (const level of [...keysAtIndent.keys()]) {
        if (level > indent || (m[2] && level >= indent)) keysAtIndent.delete(level);
      }
      const set = keysAtIndent.get(indent) ?? new Set();
      assert.ok(
        !set.has(key),
        `${file}:${i + 1}: duplicate YAML key "${key}" in the same mapping block — last one silently wins`
      );
      set.add(key);
      keysAtIndent.set(indent, set);
    });
  }
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../../dist/cli/install.js", import.meta.url));
const sh = fileURLToPath(new URL("../../install.sh", import.meta.url));

function sandbox(t: { after(fn: () => void): void }) {
  const root = mkdtempSync(join(tmpdir(), "omakase-install-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = { ...process.env, CLAUDE_CONFIG_DIR: join(root, "claude"), XDG_CACHE_HOME: join(root, "cache") };
  return { root, env, run: (cmd: string, ...args: string[]) => spawnSync(cmd, args, { encoding: "utf8", env }) };
}

test("installers: --help and unknown options install nothing", { skip: process.platform === "win32" }, (t) => {
  const { root, run } = sandbox(t);
  for (const cmd of [[process.execPath, cli], ["bash", sh]] as const) {
    assert.equal(run(...cmd, "--help").status, 0);
    assert.equal(run(...cmd, "--nope").status, 1);
  }
  assert.ok(!existsSync(join(root, "claude")));
});

test("claude-omakase-install: no colour in a pipe, keeps a newer catalog, seeds an expired one", (t) => {
  const { root, env, run } = sandbox(t);
  const cached = join(root, "cache", "claude-omakase", "catalog.json");
  const r = run(process.execPath, cli);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!r.stdout.includes("\x1b"));
  assert.ok(r.stdout.includes(join(root, "claude", "hooks", "omakase")), "uninstall lines use the real folder");
  assert.equal(statSync(cached).mtimeMs, 0);

  // A role pick (legal.json) is offered from the installed copy, which has no package around it.
  const hook = join(root, "claude", "hooks", "omakase", "omakase-suggest.mjs");
  const offer = spawnSync(process.execPath, [hook], {
    encoding: "utf8",
    env: { ...env, HOME: root, USERPROFILE: root, XDG_DATA_HOME: join(root, "data"), XDG_CONFIG_HOME: join(root, "config"), CLAUDE_OMAKASE_SKILLS_DIR: join(root, "skills") },
    input: JSON.stringify({ session_id: "s", prompt: "계약서 검토해줘" }),
  });
  assert.match(offer.stdout, /review-contract/, offer.stderr);

  mkdirSync(join(root, "cache", "claude-omakase"), { recursive: true });
  const newer = JSON.stringify({ version: 1, generated_at: "2999-01-01T00:00:00Z", entries: [] });
  writeFileSync(cached, newer);
  assert.equal(run(process.execPath, cli).status, 0);
  assert.equal(readFileSync(cached, "utf8"), newer);
});

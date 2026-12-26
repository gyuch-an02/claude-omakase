import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseArgs } from "./args.js";

test("parseArgs: commands, aliases, and the nearest command for a typo", () => {
  assert.deepEqual(parseArgs(["manage"]), { command: "tui" });
  assert.deepEqual(parseArgs(["-h"]), { command: "help" });
  assert.deepEqual(parseArgs(["check", "--help"]), { command: "help" });
  assert.match((parseArgs(["chekc"]) as { error: string }).error, /Did you mean "check"/);
  assert.doesNotMatch((parseArgs(["zzzzzzzz"]) as { error: string }).error, /Did you mean/);
  assert.match((parseArgs(["check", "docx"]) as { error: string }).error, /takes no options/);
  assert.ok(!(parseArgs(["\x1b[31m"]) as { error: string }).error.includes("\x1b"));
});

test("the built CLI: help and version print, a typo and a piped tui fail", () => {
  const server = fileURLToPath(new URL("../../dist/server.js", import.meta.url));
  const run = (...args: string[]) => spawnSync(process.execPath, [server, ...args], { encoding: "utf8", input: "", timeout: 20_000 });
  assert.match(run("--help").stdout, /Usage: npx claude-omakase/);
  assert.match(run("--version").stdout, /^\d+\.\d+\.\d+\n$/);
  for (const arg of ["chekc", "tui"]) {
    const r = run(arg);
    assert.equal(r.status, 1, arg);
    assert.equal(r.stdout, "", arg);
    assert.ok(r.stderr.length > 0, arg);
  }
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// End-to-end MCP contract test: spawn the BUILT server exactly as `npx
// claude-omakase` would, drive a real stdio JSON-RPC handshake, and assert that
// (a) initialize succeeds, (b) tools/list returns every tool, and (c) stdout
// carries nothing but valid JSON-RPC. This is the contract a clean-env client
// relies on — handler unit tests never exercise the actual stdio transport.

const SERVER = fileURLToPath(new URL("../../dist/server.js", import.meta.url));
const EXPECTED_TOOLS = [
  "find_skill",
  "list_installed_skills",
  "install_skill",
  "uninstall_skill",
  "update_skill",
  "doctor_skills",
  "recommend_skills",
  "offer_skill",
  "set_profile",
  "propose_new_skill",
];

test("MCP stdio handshake: initialize + tools/list over a real process", async (t) => {
  if (!existsSync(SERVER)) {
    assert.fail(`built server missing at ${SERVER} — run \`npm run build\` first`);
  }

  const child = spawn(process.execPath, [SERVER], { stdio: ["pipe", "pipe", "pipe"] });
  t.after(() => child.kill("SIGKILL"));

  const stdoutChunks: string[] = [];
  child.stdout.on("data", (d) => stdoutChunks.push(d.toString("utf8")));

  const send = (obj: unknown) => child.stdin.write(JSON.stringify(obj) + "\n");
  send({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "probe", version: "1" } },
  });
  send({ jsonrpc: "2.0", method: "notifications/initialized" });
  send({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
  send({ jsonrpc: "2.0", id: 3, method: "prompts/list", params: {} });

  // Wait until the tools/list and prompts/list responses show up, or time out.
  const responses = await collectUntil(stdoutChunks, (msgs) => msgs.some((m) => m.id === 3), 8000);

  // (c) Every non-empty stdout line must be valid JSON — no banners/logs leaking.
  const lines = stdoutChunks.join("").split("\n").filter((l) => l.trim().length > 0);
  for (const line of lines) {
    assert.doesNotThrow(() => JSON.parse(line), `non-JSON on stdout would break the client: ${line}`);
  }

  // (a) initialize
  const init = responses.find((m) => m.id === 1) as
    | { result?: { serverInfo?: { name?: string }; capabilities?: { prompts?: unknown }; instructions?: string } }
    | undefined;
  assert.ok(init?.result, "initialize returned a result");
  assert.equal(init.result.serverInfo?.name, "claude-omakase");
  assert.ok(init.result.capabilities?.prompts, "server advertises prompts capability");
  assert.match(init.result.instructions ?? "", /proactive skill curator/i);

  // (b) tools/list returns the full toolset
  const list = responses.find((m) => m.id === 2) as
    | { result?: { tools?: Array<{ name: string }> } }
    | undefined;
  assert.ok(list?.result?.tools, "tools/list returned tools");
  const names = list.result.tools.map((tdef) => tdef.name);
  for (const expected of EXPECTED_TOOLS) {
    assert.ok(names.includes(expected), `tools/list is missing ${expected}`);
  }

  // (d) prompts/list returns omakase prompts
  const promptList = responses.find((m) => m.id === 3) as
    | { result?: { prompts?: Array<{ name: string }> } }
    | undefined;
  assert.ok(promptList?.result?.prompts, "prompts/list returned prompts");
  const promptNames = promptList.result.prompts.map((p) => p.name);
  assert.ok(promptNames.includes("omakase_session_start"));
  assert.ok(promptNames.includes("omakase_check_health"));
  assert.ok(promptNames.includes("omakase_suggest"));
});

// Accumulate stdout, parsing complete JSON lines, until `done` is satisfied.
async function collectUntil(
  chunks: string[],
  done: (msgs: Array<Record<string, unknown>>) => boolean,
  timeoutMs: number
): Promise<Array<Record<string, unknown>>> {
  const start = Date.now();
  for (;;) {
    const msgs: Array<Record<string, unknown>> = [];
    for (const line of chunks.join("").split("\n")) {
      const t = line.trim();
      if (!t) continue;
      try {
        msgs.push(JSON.parse(t));
      } catch {
        /* partial line, ignore */
      }
    }
    if (done(msgs)) return msgs;
    if (Date.now() - start > timeoutMs) {
      throw new Error(`timed out waiting for response; stdout so far: ${chunks.join("")}`);
    }
    await new Promise((r) => setTimeout(r, 50));
  }
}

test("the search index is built after the tool list is sent, so it never delays the first reply", async (t) => {
  const cache = mkdtempSync(join(tmpdir(), "omk-warm-"));
  const child = spawn(process.execPath, [SERVER], {
    stdio: ["pipe", "pipe", "ignore"],
    env: { ...process.env, XDG_CACHE_HOME: cache, CLAUDE_OMAKASE_CATALOG_URL: "off" },
  });
  t.after(async () => {
    child.kill("SIGKILL");
    await new Promise((r) => (child.exitCode === null && child.signalCode === null ? child.once("exit", r) : r(null)));
    rmSync(cache, { recursive: true, force: true });
  });
  const chunks: string[] = [];
  child.stdout.on("data", (d) => chunks.push(d.toString("utf8")));
  const send = (obj: unknown) => child.stdin.write(JSON.stringify(obj) + "\n");
  const loaded = join(cache, "claude-omakase", "catalog.json"); // loading the catalog writes it
  send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "probe", version: "1" } } });
  await collectUntil(chunks, (msgs) => msgs.some((m) => m.id === 1), 8000);
  await new Promise((r) => setTimeout(r, 1500));
  assert.ok(!existsSync(loaded), "not started by itself: it would block the replies");
  send({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
  await collectUntil(chunks, (msgs) => msgs.some((m) => m.id === 2) && existsSync(loaded), 8000);
});

test("a user who turned suggestions off: a new session's instructions say so", async (t) => {
  const config = mkdtempSync(join(tmpdir(), "omk-quiet-"));
  t.after(() => rmSync(config, { recursive: true, force: true }));
  mkdirSync(join(config, "claude-omakase"));
  const instructions = async (): Promise<string> => {
    const child = spawn(process.execPath, [SERVER], { stdio: ["pipe", "pipe", "ignore"], env: { ...process.env, XDG_CONFIG_HOME: config } });
    try {
      const chunks: string[] = [];
      child.stdout.on("data", (d) => chunks.push(d.toString("utf8")));
      child.stdin.write(
        JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "probe", version: "1" } } }) + "\n"
      );
      return JSON.stringify(await collectUntil(chunks, (msgs) => msgs.some((m) => m.id === 1), 8000));
    } finally {
      child.kill("SIGKILL");
    }
  };
  assert.doesNotMatch(await instructions(), /suggestions OFF/);
  writeFileSync(join(config, "claude-omakase", "profile.json"), '{"quiet":true}');
  assert.match(await instructions(), /suggestions OFF/);
});

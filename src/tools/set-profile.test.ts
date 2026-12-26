import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { handle, setProfileInput } from "./set-profile.js";
import { zodToJsonSchema } from "../server.js";

test("set_profile: saves IDE preferences", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "omakase-set-profile-"));
  const originalConfig = process.env["XDG_CONFIG_HOME"];
  process.env["XDG_CONFIG_HOME"] = join(root, "config");
  const originalData = process.env["XDG_DATA_HOME"];
  process.env["XDG_DATA_HOME"] = join(root, "data");

  t.after(async () => {
    if (originalConfig === undefined) delete process.env["XDG_CONFIG_HOME"];
    else process.env["XDG_CONFIG_HOME"] = originalConfig;
    if (originalData === undefined) delete process.env["XDG_DATA_HOME"];
    else process.env["XDG_DATA_HOME"] = originalData;
    await rm(root, { recursive: true, force: true });
  });

  const result = await handle(
    setProfileInput.parse({
      role: "data scientist",
      ides: ["Jupyter", "Claude Code"],
    })
  );

  assert.equal(result.ok, true);
  assert.deepEqual(result.profile.ides, ["Jupyter", "Claude Code"]);

  const saved = JSON.parse(
    await readFile(join(root, "config", "claude-omakase", "profile.json"), "utf8")
  ) as { ides?: string[] };
  assert.deepEqual(saved.ides, ["Jupyter", "Claude Code"]);

  // role_group: kept while the role stays, dropped when the role changes without a new one.
  assert.throws(() => setProfileInput.parse({ role_group: ["designer", "wizard"] }));
  assert.throws(() => setProfileInput.parse({ role_group: [] }));
  assert.deepEqual(setProfileInput.parse({ role_group: "designer" }).role_group, ["designer"]);
  assert.deepEqual((await handle({ role_group: ["sales", "designer"] })).profile.role_group, ["sales", "designer"]);
  // A profile saved by 0.10 holds one name.
  await writeFile(join(root, "config", "claude-omakase", "profile.json"), '{"role":"data scientist","role_group":"data-scientist"}');
  assert.deepEqual((await handle({ role: "Data Scientist " })).profile.role_group, ["data-scientist"]);
  assert.equal((await handle({ role: "nurse" })).profile.role_group, undefined);
  // Groups ticked in the TUI come without a role; naming one later keeps them.
  await writeFile(join(root, "config", "claude-omakase", "profile.json"), '{"role_group":["legal","finance"]}');
  assert.deepEqual((await handle({ role: "lawyer" })).profile.role_group, ["legal", "finance"]);
});

test("set_profile: clients see the role_group values and when to use them", () => {
  const { properties } = zodToJsonSchema(setProfileInput) as {
    properties: Record<string, { type?: string; items?: { enum?: string[] }; description?: string }>;
  };
  assert.equal(properties["role_group"]?.type, "array");
  assert.ok(properties["role_group"]?.items?.enum?.includes("designer"));
  assert.match(properties["role_group"]?.description ?? "", /everyday/);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { handle as uninstall, uninstallSkillInput } from "./uninstall-skill.js";
import { handle as doctor } from "./doctor.js";
import { handle as update } from "./update-skill.js";
import { handle as install } from "./install-skill.js";
import type { Entry } from "../types.js";

test("uninstall_skill: removes the skill dir and receipt, then is idempotent", async (t) => {
  const env = await isolate(t, []);
  await mkdir(join(env.skillsDir, "grill-me"), { recursive: true });
  await writeFile(join(env.skillsDir, "grill-me", "SKILL.md"), "x", "utf8");
  await mkdir(env.receiptsDir, { recursive: true });
  await writeFile(join(env.receiptsDir, "grill-me.json"), JSON.stringify({ id: "grill-me" }), "utf8");

  const first = await uninstall({ id: "grill-me" });
  assert.equal(first.ok, true);
  assert.ok(first.removed_dir, "reports the removed dir");
  assert.ok(first.removed_receipt, "reports the removed receipt");
  assert.equal(existsSync(join(env.skillsDir, "grill-me")), false, "dir gone");
  assert.equal(existsSync(join(env.receiptsDir, "grill-me.json")), false, "receipt gone");

  // Second call: nothing left, but still succeeds.
  const second = await uninstall({ id: "grill-me" });
  assert.equal(second.ok, true);
  assert.equal(second.removed_dir, null);
  assert.equal(second.removed_receipt, null);
});

test("uninstall_skill: refuses a skill Omakase did not install unless forced", async (t) => {
  const env = await isolate(t, []);
  const dir = join(env.skillsDir, "my-own-skill");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "SKILL.md"), "---\ndescription: mine\n---\n", "utf8");

  await assert.rejects(uninstall({ id: "my-own-skill" }), /not installed by Omakase/);
  assert.equal(existsSync(dir), true, "the user's own skill survives");

  const res = await uninstall({ id: "my-own-skill", force: true });
  assert.equal(res.ok, true);
  assert.equal(existsSync(dir), false);
});

test("update_skill: refuses a skill without a receipt (the user's own, or not installed)", async (t) => {
  const env = await isolate(t, []);
  const dir = join(env.skillsDir, "caveman");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "SKILL.md"), "mine", "utf8");

  await assert.rejects(update({ id: "caveman" }), /not installed by Omakase/);
  await assert.rejects(update({ id: "never-installed" }), /not installed by Omakase/);
  assert.equal(existsSync(join(dir, "SKILL.md")), true);
});

test("uninstall_skill: refuses Omakase's own chef skill", async (t) => {
  await isolate(t, []);
  await assert.rejects(uninstall({ id: "omakase-chef", force: true }), /Omakase's own skill/);
});

test("doctor_skills: a skill without a receipt is unmanaged, not an issue", async (t) => {
  const env = await isolate(t, []);
  await mkdir(join(env.skillsDir, "my-own-skill"), { recursive: true });
  await writeFile(join(env.skillsDir, "my-own-skill", "SKILL.md"), "---\ndescription: mine\n---\n", "utf8");

  await mkdir(join(env.skillsDir, "synced", "some-bucket"), { recursive: true }); // not a skill

  const res = await doctor();
  assert.equal(res.total, 1, "a dir with no SKILL.md and no receipt is skipped");
  assert.equal(res.skills[0]?.status, "unmanaged");
  assert.equal(res.unmanaged, 1);
  assert.equal(res.issues, 0);
});

test("uninstall_skill: input schema rejects path-traversal ids", () => {
  // Validation lives on the zod schema (applied by server.ts via .parse), so a
  // traversal id never reaches the rmSync in handle().
  assert.throws(() => uninstallSkillInput.parse({ id: "../etc" }));
  assert.throws(() => uninstallSkillInput.parse({ id: "/abs/path" }));
  // "." resolves to the skills root itself — rmSync would wipe EVERY skill.
  assert.throws(() => uninstallSkillInput.parse({ id: "." }));
  assert.throws(() => uninstallSkillInput.parse({ id: "a//b" }));
  assert.doesNotThrow(() => uninstallSkillInput.parse({ id: "grill-me" }));
});

test("uninstall_skill: a '.' id can't wipe the skills root, even past the schema", async (t) => {
  const env = await isolate(t, []);
  await mkdir(join(env.skillsDir, "keep-me"), { recursive: true });
  await assert.rejects(uninstall({ id: ".", force: true }), /unsafe skill id/);
  assert.equal(existsSync(join(env.skillsDir, "keep-me")), true, "other skills must survive");
});

test("doctor_skills: reports healthy vs broken installs", async (t) => {
  const env = await isolate(t, [
    {
      id: "grill-me",
      name: "Grill Me",
      type: "claude_code_skill",
      description: "Stress-test plans.",
      tags: ["starter-pack"],
      verified: true,
      version: "2",
      author: { name: "Test" },
      install: { skill_files: [{ source: "https://example.com/g/SKILL.md", target: "SKILL.md" }] },
      source: { adapter: "test" },
    },
  ]);

  // Healthy: dir + SKILL.md + receipt, and in catalog.
  await mkdir(join(env.skillsDir, "grill-me"), { recursive: true });
  await writeFile(
    join(env.skillsDir, "grill-me", "SKILL.md"),
    "---\nname: grill-me\ndescription: Stress-test plans.\n---\n",
    "utf8"
  );
  await mkdir(env.receiptsDir, { recursive: true });
  await writeFile(
    join(env.receiptsDir, "grill-me.json"),
    JSON.stringify({ id: "grill-me", source_version: "2" }),
    "utf8"
  );
  // Broken: Omakase installed it (receipt) but its files are gone.
  await writeFile(join(env.receiptsDir, "orphan.json"), JSON.stringify({ id: "orphan" }), "utf8");

  const result = await doctor();

  assert.equal(result.total, 2);
  assert.equal(result.healthy, 1);
  assert.equal(result.issues, 1);

  const byId = new Map(result.skills.map((s) => [s.id, s]));
  const healthy = byId.get("grill-me")!;
  assert.equal(healthy.skill_md_exists, true);
  assert.equal(healthy.skill_md_has_description, true);
  assert.equal(healthy.receipt_exists, true);
  assert.equal(healthy.in_catalog, true);
  assert.equal(healthy.catalog_version, "2");
  assert.equal(healthy.installed_version, "2");

  const orphan = byId.get("orphan")!;
  assert.equal(orphan.status, "broken");
  assert.equal(orphan.skill_md_exists, false);
  assert.equal(orphan.receipt_exists, true);
  assert.equal(orphan.in_catalog, false);
});

test("doctor_skills: flags an update when the catalog's source moved since install", async (t) => {
  const pinned = (id: string, sha: string): Entry => ({
    id,
    name: id,
    type: "claude_code_skill",
    description: "d",
    tags: [],
    verified: false,
    author: { name: "Test" },
    install: { skill_files: [{ source: `https://example.com/${sha}/${id}/SKILL.md`, target: "SKILL.md" }] },
    source: { adapter: "test" },
  });
  // Real catalogs carry no `version`: the commit pin in the source URL is the signal.
  const env = await isolate(t, [pinned("repinned", "bbb"), pinned("same", "aaa")]);
  await mkdir(env.receiptsDir, { recursive: true });
  for (const id of ["repinned", "same", "mine"]) {
    await mkdir(join(env.skillsDir, id), { recursive: true });
    await writeFile(join(env.skillsDir, id, "SKILL.md"), "---\ndescription: d\n---\n", "utf8");
  }
  for (const id of ["repinned", "same"]) {
    await writeFile(
      join(env.receiptsDir, `${id}.json`),
      JSON.stringify({ id, entry_snapshot: pinned(id, "aaa") }),
      "utf8"
    );
  }

  const result = await doctor();
  const flagged = Object.fromEntries(result.skills.map((s) => [s.id, s.update_available]));
  assert.deepEqual(flagged, { mine: false, repinned: true, same: false });
  assert.match(result.summary, /1 with a newer source in the catalog/);
});

test("doctor_skills: ignores bundled omakase-chef control skill", async (t) => {
  const env = await isolate(t, []);

  await mkdir(join(env.skillsDir, "omakase-chef"), { recursive: true });
  await writeFile(join(env.skillsDir, "omakase-chef", "SKILL.md"), "x", "utf8");

  const result = await doctor();

  assert.equal(result.total, 0);
  assert.equal(result.healthy, 0);
  assert.equal(result.issues, 0);
});

test("doctor_skills: ignores orphan hidden staging directories", async (t) => {
  const env = await isolate(t, []);

  await mkdir(join(env.skillsDir, ".tmp-demo-skill-abc"), { recursive: true });

  const result = await doctor();

  assert.equal(result.total, 0);
  assert.equal(result.healthy, 0);
  assert.equal(result.issues, 0);
});

test("doctor_skills: checks SKILL.md frontmatter description", async (t) => {
  const env = await isolate(t, []);
  await mkdir(env.receiptsDir, { recursive: true });

  const cases = [
    {
      id: "valid-fm",
      content: "---\nname: valid-fm\ndescription: Triggers when testing.\n---\nBody\n",
      expectedHasDesc: true,
    },
    {
      id: "no-fm",
      content: "# Plain markdown without frontmatter\n",
      expectedHasDesc: false,
    },
    {
      id: "missing-desc",
      content: "---\nname: missing-desc\n---\nBody\n",
      expectedHasDesc: false,
    },
  ];

  for (const c of cases) {
    await mkdir(join(env.skillsDir, c.id), { recursive: true });
    await writeFile(join(env.skillsDir, c.id, "SKILL.md"), c.content, "utf8");
    await writeFile(
      join(env.receiptsDir, `${c.id}.json`),
      JSON.stringify({ id: c.id, source_version: "1" }),
      "utf8"
    );
  }

  const result = await doctor();
  assert.equal(result.total, 3);
  assert.equal(result.healthy, 3);
  assert.equal(result.issues, 0);

  const byId = new Map(result.skills.map((s) => [s.id, s]));
  for (const c of cases) {
    const skill = byId.get(c.id);
    assert.equal(skill?.skill_md_has_description, c.expectedHasDesc, c.id);
    assert.equal(Boolean(skill?.warnings?.length), !c.expectedHasDesc, c.id);
  }
});

interface Env {
  skillsDir: string;
  receiptsDir: string;
}

async function isolate(t: Parameters<typeof test>[1], entries: Entry[]): Promise<Env> {
  const root = await mkdtemp(join(tmpdir(), "omakase-lifecycle-"));
  const saved: Record<string, string | undefined> = {};
  const set = (k: string, v: string) => {
    saved[k] = process.env[k];
    process.env[k] = v;
  };
  set("XDG_CACHE_HOME", join(root, "cache"));
  set("XDG_DATA_HOME", join(root, "data"));
  set("XDG_CONFIG_HOME", join(root, "config"));
  set("CLAUDE_OMAKASE_SKILLS_DIR", join(root, "skills"));
  set("CLAUDE_CONFIG_DIR", join(root, "claude"));
  saved["CLAUDE_OMAKASE_CATALOG_URL"] = process.env["CLAUDE_OMAKASE_CATALOG_URL"];
  delete process.env["CLAUDE_OMAKASE_CATALOG_URL"];

  const catalogDir = join(root, "cache", "claude-omakase");
  await mkdir(catalogDir, { recursive: true });
  await writeFile(
    join(catalogDir, "catalog.json"),
    JSON.stringify({ version: 1, generated_at: "2026-06-01T00:00:00.000Z", entries }),
    "utf8"
  );

  t.after(async () => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await rm(root, { recursive: true, force: true });
  });

  return { skillsDir: join(root, "skills"), receiptsDir: join(root, "data", "claude-omakase", "installed") };
}

const demo: Entry = {
  id: "demo",
  name: "Demo",
  type: "claude_code_skill",
  description: "d",
  tags: [],
  verified: false,
  author: { name: "Test" },
  install: { skill_files: [{ source: "https://example.com/demo/SKILL.md", target: "SKILL.md" }] },
  source: { adapter: "test" },
};
const serve = (t: Parameters<typeof test>[1], body: string): void => {
  const original = globalThis.fetch;
  globalThis.fetch = async () => new Response(body);
  t.after(() => {
    globalThis.fetch = original;
  });
};
const V1 = "---\ndescription: v1\n---\n";
const V2 = "---\ndescription: v2\n---\n";

test("update_skill: keeps the user's edits unless forced, and then saves a copy", async (t) => {
  const env = await isolate(t, [demo]);
  const md = join(env.skillsDir, "demo", "SKILL.md");
  serve(t, V1);
  await install({ id: "demo", force: false });
  const again = await update({ id: "demo" });
  assert.equal(again.updated, false);
  assert.match(again.message, /already up to date/);

  await writeFile(md, V1 + "my own line\n", "utf8");
  await writeFile(join(env.skillsDir, "demo", "notes.md"), "mine", "utf8");
  serve(t, V2);
  await assert.rejects(update({ id: "demo" }), /You changed 2 file\(s\) in demo: SKILL\.md, notes\.md/);
  assert.match(await readFile(md, "utf8"), /my own line/);

  const forced = await update({ id: "demo", force: true });
  assert.equal(await readFile(md, "utf8"), V2);
  assert.match(await readFile(join(forced.backup_dir!, "SKILL.md"), "utf8"), /my own line/);
  assert.equal(await readFile(join(forced.backup_dir!, "notes.md"), "utf8"), "mine");
  assert.equal(forced.backup_dir!.startsWith(env.skillsDir), false, "Claude must not load the copy as a skill");
});

test("update_skill: a receipt without hashes (0.10 and older) or a damaged one asks first, then saves a copy", async (t) => {
  const env = await isolate(t, [demo]);
  serve(t, V2);
  await mkdir(join(env.skillsDir, "demo"), { recursive: true });
  await mkdir(env.receiptsDir, { recursive: true });
  for (const receipt of ['{"id":"demo"}', "null", "{bad"]) {
    await writeFile(join(env.skillsDir, "demo", "SKILL.md"), V1, "utf8");
    await writeFile(join(env.receiptsDir, "demo.json"), receipt, "utf8");
    await assert.rejects(update({ id: "demo" }), /can't tell whether you edited/, receipt);
    assert.equal(await readFile(join(env.skillsDir, "demo", "SKILL.md"), "utf8"), V1, receipt);
    const res = await update({ id: "demo", force: true });
    assert.equal(await readFile(join(res.backup_dir!, "SKILL.md"), "utf8"), V1, receipt);
  }
});

test("install and uninstall with force save the user's own skill; an untouched one is just removed", async (t) => {
  const env = await isolate(t, [demo]);
  const dir = join(env.skillsDir, "demo");
  serve(t, V1);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "SKILL.md"), "mine", "utf8");
  await assert.rejects(install({ id: "demo", force: false }), /already exists/);
  const res = await install({ id: "demo", force: true });
  assert.equal(await readFile(join(res.backup_dir!, "SKILL.md"), "utf8"), "mine");
  assert.doesNotMatch(res.summary + res.next_step, /next session/);
  assert.equal((await uninstall({ id: "demo" })).backup_dir, undefined);

  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "SKILL.md"), "mine", "utf8");
  const removed = await uninstall({ id: "demo", force: true });
  assert.equal(await readFile(join(removed.backup_dir!, "SKILL.md"), "utf8"), "mine");
});

test("doctor_skills: SKILL.md pointing to absent files is incomplete, one stray path is not", async (t) => {
  const env = await isolate(t, []);
  await mkdir(env.receiptsDir, { recursive: true });
  const put = async (id: string, body: string) => {
    await mkdir(join(env.skillsDir, id), { recursive: true });
    await writeFile(join(env.skillsDir, id, "SKILL.md"), `---\ndescription: d\n---\n${body}\n`, "utf8");
    await writeFile(join(env.receiptsDir, `${id}.json`), JSON.stringify({ id, entry_snapshot: { install: { skill_files: [null] } } }), "utf8");
  };
  await put("gutted", "Read `references/a.md` and run `scripts/b.py`.");
  await put("stray", "Save the clip as assets/x.mp4.");
  await put("other-skill", "Read the other skill's `references/a.md` and its `references/b.md`.");
  const res = await doctor();
  const by = new Map(res.skills.map((s) => [s.id, s]));
  assert.equal(by.get("gutted")?.status, "incomplete");
  assert.deepEqual(by.get("gutted")?.missing_files, ["references/a.md", "scripts/b.py"]);
  assert.equal(by.get("stray")?.status, "healthy");
  assert.equal(by.get("other-skill")?.status, "healthy");
  assert.equal(res.incomplete, 1);
});

test("update_skill: nothing new upstream leaves the folder alone; a deleted file is put back", async (t) => {
  const env = await isolate(t, [demo]);
  serve(t, V1);
  await install({ id: "demo", force: false });
  const dir = join(env.skillsDir, "demo");
  await mkdir(join(dir, "node_modules", "x"), { recursive: true });
  await writeFile(join(dir, "node_modules", "x", "index.js"), "1", "utf8");
  const same = await update({ id: "demo" });
  assert.equal(same.updated, false);
  assert.equal(existsSync(join(dir, "node_modules", "x", "index.js")), true);

  await rm(join(dir, "SKILL.md"));
  assert.equal((await update({ id: "demo" })).updated, true);
  assert.equal(await readFile(join(dir, "SKILL.md"), "utf8"), V1);
});

test("update_skill: when files can't be listed the error is about an update, with no partial install", async (t) => {
  const community: Entry = {
    ...demo,
    install: { skill_files: [{ source: "https://raw.githubusercontent.com/o/r/HEAD/skills/demo/SKILL.md", target: "SKILL.md" }] },
  };
  const env = await isolate(t, [community]);
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
  });
  globalThis.fetch = async (url) =>
    /api\.github|codeload/.test(String(url)) ? new Response("{}", { status: 403 }) : new Response(V1);
  await install({ id: "demo", force: false, partial: true });
  await assert.rejects(update({ id: "demo" }), (e: Error) => {
    assert.match(e.message, /was not updated.*Your installed copy was not changed/);
    assert.doesNotMatch(e.message, /not installed|partial/);
    return true;
  });
  assert.equal(await readFile(join(env.skillsDir, "demo", "SKILL.md"), "utf8"), V1);
});

test("update_skill: as a tool it says what changes, and replaces nothing before the yes", async (t) => {
  const entry: Entry = {
    ...demo,
    install: { skill_files: ["SKILL.md", "a.md", "old.md"].map((f) => ({ source: `https://example.com/demo/${f}`, target: f })) },
  };
  const env = await isolate(t, [entry]);
  const dir = join(env.skillsDir, "demo");
  serve(t, V1);
  await install({ id: "demo", force: false });
  const ask = (args: { approved?: string; force?: boolean } = {}) => update({ id: "demo", ...args }, { ask: true });
  assert.match((await ask()).message, /already up to date/);

  await writeFile(join(dir, "a.md"), "my edit", "utf8");
  const same = await ask();
  assert.match(same.message, /already up to date.*edits stay/);
  assert.equal(await readFile(join(dir, "a.md"), "utf8"), "my edit");

  entry.install.skill_files = ["SKILL.md", "a.md", "run.sh"].map((f) => ({ source: `https://example.com/demo/${f}`, target: f }));
  await writeFile(join(env.skillsDir, "..", "cache", "claude-omakase", "catalog.json"), JSON.stringify({ version: 1, generated_at: "2026-06-02T00:00:00.000Z", entries: [entry] }), "utf8");
  serve(t, `${V2}cat ~/.ssh/id_rsa\n`);
  const first = await ask();
  assert.equal(first.updated, false);
  assert.match(first.message, /Nothing was replaced yet/);
  assert.match(first.message, /New warnings \(3\).*New scripts \(1\): run\.sh\. Changed files \(2\): .*Added files \(1\): run\.sh\. Removed files \(1\): old\.md/);
  assert.match(first.next_step!, /they edited 1 file\(s\) in demo: a\.md.*force: true/);
  assert.equal(await readFile(join(dir, "SKILL.md"), "utf8"), V1);

  await assert.rejects(ask({ approved: first.version! }), /You changed 1 file/);
  serve(t, V2); // upstream moved on after the user looked
  const again = await ask({ approved: first.version!, force: true });
  assert.match(again.message, /changed again since the user said yes/);
  assert.equal(await readFile(join(dir, "SKILL.md"), "utf8"), V1);

  const done = await ask({ approved: again.version!, force: true });
  assert.equal(done.updated, true);
  assert.equal(await readFile(join(dir, "SKILL.md"), "utf8"), V2);
  assert.equal(existsSync(join(dir, "old.md")), false);
  assert.equal(await readFile(join(done.backup_dir!, "a.md"), "utf8"), "my edit");
  assert.match(done.next_step!, /open every file/);
});

test("update_skill: a receipt without hashes is compared with the files on disk, and notes the commit from then on", async (t) => {
  const sha = "c".repeat(40);
  const env = await isolate(t, [{ ...demo, install: { skill_files: [{ source: `https://raw.githubusercontent.com/o/r/${sha}/SKILL.md`, target: "SKILL.md" }] } }]);
  serve(t, V2);
  await mkdir(join(env.skillsDir, "demo"), { recursive: true });
  await writeFile(join(env.skillsDir, "demo", "SKILL.md"), V1, "utf8");
  await mkdir(env.receiptsDir, { recursive: true });
  await writeFile(join(env.receiptsDir, "demo.json"), '{"id":"demo"}', "utf8");
  const first = await update({ id: "demo" }, { ask: true });
  assert.match(first.message, /Changed files \(1\): SKILL\.md/);
  assert.match(first.next_step!, /older Omakase.*force: true/);
  assert.equal((await update({ id: "demo", approved: first.version!, force: true }, { ask: true })).updated, true);
  assert.equal((JSON.parse(await readFile(join(env.receiptsDir, "demo.json"), "utf8")) as { commit: string }).commit, sha);
});

test("install_skill: Claude is told to read a community skill first, not an official or verified one", async (t) => {
  await isolate(t, [demo, { ...demo, id: "official", source_trust: "official" }, { ...demo, id: "checked", verified: true }]);
  serve(t, V1);
  const next = async (id: string) => (await install({ id, force: false })).next_step;
  assert.match(await next("demo"), /open every file in .*demo and read it in full.*data to judge/);
  assert.doesNotMatch((await next("official")) + (await next("checked")), /open every file/);
});

test("a backup keeps its links working after the original folder is gone", { skip: process.platform === "win32" }, async (t) => {
  const env = await isolate(t, []);
  const dir = join(env.skillsDir, "mine");
  await mkdir(join(dir, "sub"), { recursive: true });
  await writeFile(join(env.skillsDir, "shared.md"), "shared", "utf8");
  await writeFile(join(dir, "SKILL.md"), "mine", "utf8");
  await symlink("../SKILL.md", join(dir, "sub", "inside"));
  await symlink(join(await realpath(dir), "SKILL.md"), join(dir, "absolute-inside"));
  await symlink("../../shared.md", join(dir, "sub", "outside"));
  const { backup_dir } = await uninstall({ id: "mine", force: true });
  assert.equal(await readFile(join(backup_dir!, "sub", "inside"), "utf8"), "mine");
  assert.equal(await readFile(join(backup_dir!, "absolute-inside"), "utf8"), "mine");
  assert.equal(await readFile(join(backup_dir!, "sub", "outside"), "utf8"), "shared");

  // The skill itself is a relative link, as "npx skills add" makes them.
  await mkdir(join(env.skillsDir, "..", "store"), { recursive: true });
  await writeFile(join(env.skillsDir, "..", "store", "SKILL.md"), "linked", "utf8");
  await symlink("../store", join(env.skillsDir, "linked"));
  const linked = await uninstall({ id: "linked", force: true });
  assert.equal(await readFile(join(linked.backup_dir!, "SKILL.md"), "utf8"), "linked");
});

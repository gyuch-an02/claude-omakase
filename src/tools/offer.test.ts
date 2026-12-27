import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { handle as offer } from "./offer.js";
import { handle as findSkill } from "./find-skill.js";
import { handle as listInstalled } from "./list-installed.js";
import { handle as recommend, recommendInput } from "./recommend.js";
import { handle as setProfile } from "./set-profile.js";
import * as blocklist from "../blocklist.js";
import { isSnoozed } from "../snooze.js";
import type { Entry } from "../types.js";

function fakeServer(opts: {
  elicitation?: boolean;
  result?: { action: string; content?: Record<string, unknown> };
  onElicit?: () => void;
}) {
  return {
    getClientCapabilities: () => (opts.elicitation ? { elicitation: {} } : {}),
    elicitInput: async () => {
      opts.onElicit?.();
      return opts.result ?? { action: "decline" };
    },
  } as never;
}

test("offer_skill: elicit 'install' installs the skill", async (t) => {
  const env = await withState(t, [entry("pr-helper")]);
  const res = await offer(
    { id: "pr-helper" },
    fakeServer({ elicitation: true, result: { action: "accept", content: { choice: "install" } } })
  );
  assert.equal(res.mode, "installed");
  assert.ok(existsSync(join(env.skillsDir, "pr-helper", "SKILL.md")));
});

test("offer_skill: elicit 'never' blocklists and excludes from find_skill", async (t) => {
  await withState(t, [entry("pr-helper", ["pullrequest", "review"])]);

  // Sanity: findable before blocking.
  const before = await findSkill({ task_description: "pullrequest review", limit: 5 });
  assert.ok(before.matches.some((m) => m.startsWith("pr-helper|")), "found before blocking");

  const res = await offer(
    { id: "pr-helper" },
    fakeServer({ elicitation: true, result: { action: "accept", content: { choice: "never" } } })
  );
  assert.equal(res.mode, "never");
  assert.equal(blocklist.has("pr-helper"), true);

  const after = await findSkill({ task_description: "pullrequest review", limit: 5 });
  assert.equal(after.matches.some((m) => m.startsWith("pr-helper|")), false, "excluded after 'never'");
  assert.match(after.next_step, /said never: .*\(pr-helper\)/, "named, so the user can ask for it back");
});

test("offer_skill: 'never' also covers near twins, not unrelated names", async (t) => {
  const names = ["sql-optimization", "sql-optimization-patterns", "sql-review"];
  await withState(t, names.map((n) => ({ ...entry(`x-${n}`, ["sql"]), name: n })));
  await offer({ id: "x-sql-optimization", decision: "never" }, fakeServer({}));
  const { matches } = await findSkill({ task_description: "sql", limit: 5 });
  assert.deepEqual(matches.map((m) => m.split("|")[0]), ["x-sql-review"]);
});

test("offer_skill: no elicitation capability → mode ask", async (t) => {
  let elicited = false;
  await withState(t, [entry("pr-helper")]);
  const res = await offer({ id: "pr-helper" }, fakeServer({ elicitation: false, onElicit: () => (elicited = true) }));
  assert.equal(res.mode, "ask");
  assert.ok(res.skill?.id === "pr-helper");
  assert.equal(elicited, false);
});

test("offer_skill: explicit decision 'never' blocklists without eliciting", async (t) => {
  let elicited = false;
  await withState(t, [entry("pr-helper")]);
  const res = await offer(
    { id: "pr-helper", decision: "never" },
    fakeServer({ elicitation: true, onElicit: () => (elicited = true) })
  );
  assert.equal(res.mode, "never");
  assert.equal(blocklist.has("pr-helper"), true);
  assert.equal(elicited, false, "explicit decision skips the picker");
});

test("offer_skill: picker error surfaces loudly, installs nothing", async (t) => {
  const env = await withState(t, [entry("pr-helper")]);
  const server = {
    getClientCapabilities: () => ({ elicitation: {} }),
    elicitInput: async () => {
      throw new Error("elicitation timed out");
    },
  } as never;
  const res = await offer({ id: "pr-helper" }, server);
  assert.equal(res.mode, "picker-error");
  assert.match(res.next_step ?? "", /picker/i);
  assert.equal(existsSync(join(env.skillsDir, "pr-helper")), false, "nothing installed");
});

test("offer_skill: 'not now' rests the skill for a week, an explicit decision still works", async (t) => {
  const env = await withState(t, [entry("pr-helper"), entry("other")]);
  let shown = 0;
  const server = fakeServer({ elicitation: true, result: { action: "decline" }, onElicit: () => shown++ });
  assert.equal((await offer({ id: "pr-helper" }, server)).mode, "dismissed");
  assert.equal((await offer({ id: "pr-helper" }, server)).mode, "snoozed");
  assert.equal((await offer({ id: "other" }, server)).mode, "dismissed");
  assert.equal(shown, 2);
  assert.equal(isSnoozed("pr-helper", Date.now() + 8 * 86_400_000), false);
  assert.equal((await offer({ id: "pr-helper", decision: "install" }, server)).mode, "installed");
  assert.ok(existsSync(join(env.skillsDir, "pr-helper", "SKILL.md")));
});

test("quiet: offers, starter pack and session hints all stop, an explicit ask still works", async (t) => {
  await withState(t, [entry("pr-helper", ["starter-pack", "review"])]);
  await setProfile({ quiet: true });
  assert.equal((await offer({ id: "pr-helper" }, fakeServer({ elicitation: true }))).mode, "quiet");
  assert.equal((await recommend(recommendInput.parse({}))).mode, "quiet");
  assert.match((await listInstalled()).next_step, /turned skill suggestions off/);
  assert.equal((await recommend(recommendInput.parse({ context: "review" }))).mode, "profile-search");
  await setProfile({ quiet: false });
  assert.equal((await recommend(recommendInput.parse({}))).mode, "starter-pack");
});

test("offer_skill: an installed skill is not offered again", async (t) => {
  const env = await withState(t, [entry("pr-helper")]);
  await mkdir(join(env.skillsDir, "pr-helper"), { recursive: true });
  await writeFile(join(env.skillsDir, "pr-helper", "SKILL.md"), "# mine", "utf8");
  let elicited = false;
  const res = await offer({ id: "pr-helper" }, fakeServer({ elicitation: true, onElicit: () => (elicited = true) }));
  assert.equal(res.mode, "already-installed");
  assert.equal(elicited, false);
});

test("a skill from a plugin or under its plain name counts as installed", async (t) => {
  const named = (id: string, name: string): Entry => ({ ...entry(id, ["paper"]), name });
  const env = await withState(t, [named("x-paper-plot", "paper-plot"), named("y-paper-notes", "paper-notes"), named("z-paper-cite", "paper-cite")]);
  const config = process.env["CLAUDE_CONFIG_DIR"]!;
  await mkdir(join(config, "plugins", "papers", "skills", "paper-plot"), { recursive: true });
  await writeFile(
    join(config, "plugins", "installed_plugins.json"),
    JSON.stringify({ plugins: { "papers@x": [{ installPath: join(config, "plugins", "papers") }] } }),
    "utf8"
  );
  await mkdir(join(env.skillsDir, "paper-notes"), { recursive: true });

  for (const id of ["x-paper-plot", "y-paper-notes"]) assert.equal((await offer({ id }, fakeServer({}))).mode, "already-installed");
  assert.equal((await offer({ id: "z-paper-cite" }, fakeServer({}))).mode, "ask");
  const { matches, next_step } = await findSkill({ task_description: "paper", limit: 5 });
  assert.equal(matches.length, 3);
  assert.deepEqual(matches.filter((m) => m.endsWith(" [installed]")).map((m) => m.split("|")[0]).sort(), ["x-paper-plot", "y-paper-notes"]);
  assert.match(next_step, /marked \[installed\]/);

  await writeFile(join(config, "settings.json"), JSON.stringify({ enabledPlugins: { "papers@x": false } }), "utf8");
  assert.equal((await offer({ id: "x-paper-plot" }, fakeServer({}))).mode, "ask", "a plugin turned off does not count");
});

test("offer_skill: a 'never' can be taken back, by name or by installing after all", async (t) => {
  const named = (id: string, name: string): Entry => ({ ...entry(id, ["sql"]), name });
  const env = await withState(t, [named("a-sql-tuning", "SQL Tuning"), named("b-sql-tuning-tips", "sql-tuning-tips")]);
  const found = async () => (await findSkill({ task_description: "sql", limit: 5 })).matches.length;
  await offer({ id: "a-sql-tuning", decision: "never" }, fakeServer({}));
  assert.equal(await found(), 0);

  const unknown = await offer({ id: "query thing", decision: "allow" }, fakeServer({}));
  assert.deepEqual(unknown.mode === "not-blocked" && unknown.blocked, ["a-sql-tuning"]);
  // The user names the near twin that the block hides as well.
  const allowed = await offer({ id: "sql tuning tips", decision: "allow" }, fakeServer({}));
  assert.deepEqual(allowed.mode === "allowed" && allowed.allowed, ["a-sql-tuning"]);
  assert.equal(await found(), 2);
  assert.equal(existsSync(join(env.skillsDir, "a-sql-tuning")), false, "allowing installs nothing");

  await offer({ id: "a-sql-tuning", decision: "never" }, fakeServer({}));
  assert.equal((await offer({ id: "a-sql-tuning", decision: "install" }, fakeServer({}))).mode, "installed");
  assert.equal(blocklist.has("a-sql-tuning"), false);
});

test("offer_skill: a failed install keeps every 'never'", async (t) => {
  const broken = { ...entry("a-tool"), install: { skill_files: [{ source: "http://x.example/SKILL.md", target: "SKILL.md" }] } } as Entry;
  await withState(t, [broken, entry("b-tool")]);
  blocklist.add("a-tool");
  blocklist.add("b-tool");
  await assert.rejects(offer({ id: "a-tool", decision: "install" }, fakeServer({})));
  assert.deepEqual([...blocklist.load()], ["a-tool", "b-tool"]);
});

test("offer_skill: already-declined short-circuits", async (t) => {
  await withState(t, [entry("pr-helper")]);
  blocklist.add("pr-helper");
  const res = await offer({ id: "pr-helper" }, fakeServer({ elicitation: true }));
  assert.equal(res.mode, "already-declined");
});

test("offer_skill: picker message discloses trust status, source, and whole-folder scope", async (t) => {
  const communityEntry: Entry = {
    ...entry("acme-pdf"),
    verified: false,
    homepage: "https://marketplace.example/acme-pdf",
    stars: 5200,
    requirements: ["bin:python3", "env:ACME_KEY"],
    install: {
      skill_files: [
        {
          source: "https://raw.githubusercontent.com/acme/skills/HEAD/skills/pdf/SKILL.md",
          target: "SKILL.md",
        },
      ],
    },
  };
  await withState(t, [communityEntry]);

  let capturedMessage = "";
  const server = {
    getClientCapabilities: () => ({ elicitation: {} }),
    elicitInput: async (params: { message: string }) => {
      capturedMessage = params.message;
      return { action: "accept", content: { choice: "not_now" } };
    },
  } as never;

  const res = await offer({ id: "acme-pdf" }, server);
  assert.equal(res.mode, "declined");
  assert.match(capturedMessage, /made by the community, not checked by a person/);
  assert.match(capturedMessage, /whole folder/);
  assert.match(capturedMessage, /https:\/\/github\.com\/acme\/skills/);
  assert.match(capturedMessage, /From acme .*5,200 GitHub stars for its whole repository/);
  assert.match(capturedMessage, /Needs python3, ACME_KEY\./);
  assert.equal(capturedMessage.split("\n").length, 3, "the question and two lines");

  // Non-elicitation fallback also carries structured disclosure fields
  await rm(join(process.env["XDG_DATA_HOME"]!, "claude-omakase", "snoozed.json"));
  const askRes = await offer({ id: "acme-pdf" }, fakeServer({ elicitation: false }));
  assert.equal(askRes.mode, "ask");
  assert.equal(askRes.skill?.trust_label, "made by the community, not checked by a person");
  assert.match(askRes.skill?.install_scope ?? "", /whole folder/);
  assert.equal(askRes.skill?.source_url, "https://github.com/acme/skills/tree/HEAD/skills/pdf");
  assert.match(askRes.next_step, /acme.*5,200 GitHub stars.*python3, ACME_KEY/);
});

// --- helpers ---

function entry(id: string, tags: string[] = ["misc"]): Entry {
  return {
    id,
    name: id,
    type: "claude_code_skill",
    description: `The ${id} skill for ${tags.join(" ")}.`,
    tags,
    verified: true,
    author: { name: "Test" },
    install: { skill_files: [] }, // empty → offline stub install
    source: { adapter: "test" },
  };
}

async function withState(t: Parameters<typeof test>[1], entries: Entry[]): Promise<{ skillsDir: string }> {
  const root = await mkdtemp(join(tmpdir(), "omakase-offer-"));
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
    JSON.stringify({ version: 1, generated_at: "2026-06-02T00:00:00.000Z", entries }),
    "utf8"
  );

  t.after(async () => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await rm(root, { recursive: true, force: true });
  });

  return { skillsDir: join(root, "skills") };
}

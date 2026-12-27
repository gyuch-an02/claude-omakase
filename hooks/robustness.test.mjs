import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// Every path the hooks read or write points into a fresh sandbox.
function sandbox() {
  const root = mkdtempSync(join(tmpdir(), "omk-robust-"));
  const env = {
    ...process.env,
    HOME: root, USERPROFILE: root,
    CLAUDE_CONFIG_DIR: join(root, "claude"),
    CLAUDE_OMAKASE_SKILLS_DIR: join(root, "skills"),
    XDG_DATA_HOME: join(root, "data"),
    XDG_CONFIG_HOME: join(root, "config"),
    XDG_CACHE_HOME: join(root, "cache"),
  };
  const put = (rel, body) => {
    const file = join(root, rel);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, typeof body === "string" ? body : JSON.stringify(body));
  };
  const skill = (id, over) => ({ id, name: id, description: "", tags: [], installs: 50_000, stars: 4_000, ...over });
  put("cache/claude-omakase/catalog.json", {
    version: 1,
    entries: [
      skill("starter-a", { tags: ["starter-pack"], verified: true }),
      skill("pdf-forms", { description: "Fill and extract PDF forms." }),
      skill("ab-testing", { description: "Plan experiments.", search_terms: ["sample size", "split test"] }),
      skill("break", { description: "Render a component under every scenario." }),
      skill("postgres-tuning", { installs: 90_000, description: "Tune a slow postgres query.", search_terms: ["slow query"] }),
      skill("someone-postgres-tuning", { name: "Postgres Tuning", installs: 0, stars: 0 }),
      skill("clickhouse-io", { description: "ClickHouse for a slow query on postgres data.", search_terms: ["slow query"] }),
      skill("lark-sheets", { description: "飞书电子表格：创建和操作电子表格", search_terms: ["pivot table"], tags: ["excel"] }),
    ],
  });
  const run = (hook, input) => {
    const res = spawnSync("node", [fileURLToPath(new URL(`./omakase-${hook}.mjs`, import.meta.url))], {
      input: typeof input === "string" ? input : JSON.stringify(input),
      encoding: "utf8",
      env: { ...env, ...run.env },
    });
    assert.equal(res.status, 0, `${hook} must exit 0: ${res.stderr}`);
    return res.stdout ? JSON.parse(res.stdout).hookSpecificOutput.additionalContext : "";
  };
  run.env = {};
  let n = 0;
  return {
    root,
    put,
    env: run.env,
    start: (id = `s${n++}`) => run("session-start", { session_id: id, source: "startup" }),
    ask: (prompt, id = `s${n++}`) => run("suggest", { session_id: id, prompt }),
    tool: (tool_name, tool_input, id = "s") => run("repetition", { session_id: id, tool_name, tool_input }),
    raw: run,
  };
}
const PROMPT = "fill out these pdf forms for me";

test("an answered starter pack is never offered again; anything else in the file still is", () => {
  for (const body of ['{"answered":"yes"}', '{"answered":false}', "null", "[]", "{bad", ""]) {
    const s = sandbox();
    s.put("data/claude-omakase/onboarding.json", body);
    assert.notEqual(s.start(), "", body);
  }
  const s = sandbox();
  s.put("data/claude-omakase/onboarding.json", { answered: true });
  assert.equal(s.start(), "");
});

test("bundled staples do not hide onboarding, and an unanswered one waits a month", () => {
  const s = sandbox();
  s.put("skills/starter-a/SKILL.md", "# a");
  assert.match(s.start(), /starter pack/);
  const DAY = 24 * 60 * 60 * 1000;
  const age = (days) =>
    s.put("claude/omakase-state/session.json", { lastNudgeAt: 0, lastOnboardingAt: Date.now() - days * DAY });
  age(2);
  assert.equal(s.start(), "", "not daily");
  age(31);
  assert.notEqual(s.start(), "");
});

test("session start saves the role before recommending, and stops asking once it is known", () => {
  const s = sandbox();
  const text = s.start();
  assert.ok(text.indexOf("set_profile") > 0 && text.indexOf("set_profile") < text.indexOf("list_installed_skills"));
  assert.ok(text.length <= 900, `every session pays for this text: ${text.length}`);
  const known = sandbox();
  known.put("config/claude-omakase/profile.json", { role: "nurse" });
  assert.doesNotMatch(known.start(), /set_profile/);
});

test("quiet: true silences all three hooks; a corrupt profile does not", () => {
  const s = sandbox();
  s.put("config/claude-omakase/profile.json", { quiet: true });
  assert.equal(s.start(), "");
  assert.equal(s.ask(PROMPT), "");
  for (let i = 0; i < 4; i++) assert.equal(s.tool("Bash", { command: "pytest" }), "");
  for (const body of ["null", "{bad", '{"quiet":"no"}']) {
    const c = sandbox();
    c.put("config/claude-omakase/profile.json", body);
    assert.notEqual(c.ask(PROMPT), "", body);
  }
});

test("damaged state files never break a hook, and the repetition file heals", () => {
  for (const body of ["null", "5", "[]", "{bad", '{"events":{"pytest":5},"editSessions":[1],"seq":[null]}']) {
    const s = sandbox();
    for (const f of ["session", "prune", "suggest", "nudges", "usage", "repetition"]) {
      s.put(`claude/omakase-state/${f}.json`, body);
    }
    assert.notEqual(s.start("a"), "", body);
    assert.notEqual(s.ask(PROMPT, "a"), "", body);
    for (let i = 0; i < 2; i++) assert.equal(s.tool("Bash", { command: "pytest" }), "");
    assert.match(s.tool("Bash", { command: "pytest" }), /pytest/, body);
  }
});

test("a damaged prune or suggest file is replaced, so the same offer is not repeated", () => {
  const DAY = 24 * 60 * 60 * 1000;
  for (const body of ["5", '"x"', "[]"]) {
    const s = sandbox();
    s.env.OMAKASE_SESSION_COOLDOWN_HOURS = "0";
    s.put("data/claude-omakase/onboarding.json", { answered: true });
    s.put("skills/old-skill/SKILL.md", "# old");
    s.put("data/claude-omakase/installed/old-skill.json", {
      id: "old-skill",
      installed_at: new Date(Date.now() - 45 * DAY).toISOString(),
    });
    s.put("claude/omakase-state/usage.json", { other: Date.now() - 60 * DAY });
    s.put("claude/omakase-state/prune.json", body);
    assert.match(s.start(), /old-skill/, body);
    assert.equal(s.start(), "", body);
  }
  const s = sandbox();
  s.put("claude/omakase-state/suggest.json", '{"seen":[]}');
  assert.notEqual(s.ask(PROMPT), "");
  assert.equal(s.ask(PROMPT), "");
});

test("odd tool input is tolerated", () => {
  const s = sandbox();
  for (const command of [123, ["a"], null, "constructor x; toString; valueOf"]) s.tool("Bash", { command });
  s.tool("Edit", { file_path: 5 });
  s.raw("repetition", { tool_name: "Bash" });
});

test("a state directory that cannot be written means silence, not a nudge on every prompt", (t) => {
  if (process.platform === "win32" || process.getuid?.() === 0) return t.skip("needs enforced permissions");
  const s = sandbox();
  const dir = join(s.root, "claude", "omakase-state");
  mkdirSync(dir, { recursive: true });
  chmodSync(dir, 0o555);
  assert.equal(s.ask(PROMPT), "");
  assert.equal(s.start(), "");
  chmodSync(dir, 0o755);
});

test("one chained or huge command counts once", () => {
  const s = sandbox();
  assert.equal(s.tool("Bash", { command: "pytest a && ".repeat(50_000) + "pytest b" }), "");
  const size = readFileSync(join(s.root, "claude", "omakase-state", "repetition.json")).length;
  assert.ok(size < 1000, `state stays small: ${size}`);
});

test("source files, bare git and Windows lockfiles are ordinary work", () => {
  const s = sandbox();
  for (let i = 0; i < 4; i++) {
    assert.equal(s.tool("Edit", { file_path: "/r/src/LoginForm.jsx" }, `d${i}`), "");
    assert.equal(s.tool("Edit", { file_path: "C:\\r\\package-lock.json" }, `d${i}`), "");
    assert.equal(s.tool("Bash", { command: "git -C /r status" }, `d${i}`), "");
  }
});

test("a third numbered or dated document is a pattern; drafts, rewrites and scratch files are not", () => {
  const writes = (paths) => {
    const s = sandbox();
    return paths.map((file_path) => s.tool("Write", { file_path })).at(-1);
  };
  assert.match(writes(["/h/quiz1.txt", "/h/quiz2.txt", "/h/quiz3.txt"]), /quiz#\.txt/);
  assert.match(writes(["C:\\h\\주간보고_12월1주.md", "C:\\h\\주간보고_12월2주.md", "C:\\h\\주간보고_12월3주.md"]), /주간보고_#월#주\.md/);
  assert.equal(writes(["/h/quiz1.txt", "/h/quiz1.txt", "/h/quiz1.txt"]), "");
  assert.equal(writes(["/h/report_v1.md", "/h/report_v2.md", "/h/report_v3.md"]), "");
  assert.equal(writes(["/tmp/out1.txt", "/tmp/out2.txt", "/tmp/out3.txt"]), "");
  assert.equal(writes(["/r/test1.ts", "/r/test2.ts", "/r/test3.ts"]), "");
});

test("a two-word coincidence, a common one-word name or a Chinese-only skill is not a suggestion", () => {
  for (const prompt of [
    "extract the sample size from each clinical trial report",
    "break the text into parts and check every one",
    "clean up this excel sheet and add a pivot table",
  ]) assert.equal(sandbox().ask(prompt), "", prompt);
});

test("when the best match was refused, the runner-up is not offered instead", () => {
  const prompt = "this postgres query is a slow query, please tune it";
  assert.match(sandbox().ask(prompt), /postgres-tuning/);
  const s = sandbox();
  s.put("data/claude-omakase/declined.json", { declined: ["postgres-tuning"] });
  assert.equal(s.ask(prompt), "");
});

test("a skill passed on this week, or a near twin of a declined one, is not offered", () => {
  const DAY = 24 * 60 * 60 * 1000;
  const prompt = "this postgres query is a slow query, please tune it";
  const ask = (file, body) => {
    const s = sandbox();
    s.put(`data/claude-omakase/${file}.json`, body);
    return s.ask(prompt);
  };
  assert.equal(ask("snoozed", { "postgres-tuning": Date.now() - 6 * DAY }), "");
  assert.notEqual(ask("snoozed", { "postgres-tuning": Date.now() - 8 * DAY }), "");
  for (const body of ["null", "{bad", "[]", "5"]) assert.notEqual(ask("snoozed", body), "", body);
  // Same name from another repo, too little used to be in the hooks' compact index.
  assert.equal(ask("declined", { declined: ["someone-postgres-tuning"] }), "");
  assert.notEqual(ask("declined", { declined: ["clickhouse-io"] }), "");
});

test("a chore the user says they repeat gets one search hint; daily life does not", () => {
  for (const prompt of [
    "I always have to check every lease for clauses that end early",
    "I keep doing this by hand for every migration",
    "매주 출석부를 정리해야 하는데 도와줘",
  ]) {
    const s = sandbox();
    assert.match(s.ask(prompt, "a"), /find_skill/, prompt);
    assert.equal(s.ask(prompt, "a"), "", "once per session");
  }
  for (const prompt of [
    "how do I stop drinking alcohol every night",
    "I keep crying every day and I don't know why",
    "매일 약을 먹어야 하는데 자꾸 까먹어",
    "요즘 매일 우울하고 잠을 못 자",
    "run the tests every time I save a file",
  ]) assert.equal(sandbox().ask(prompt), "", prompt);
});

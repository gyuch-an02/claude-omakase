import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// Spawned hooks inherit the environment; a developer's own paths must not leak in.
for (const k of ["CLAUDE_CONFIG_DIR", "CLAUDE_OMAKASE_SKILLS_DIR", "XDG_DATA_HOME", "XDG_CONFIG_HOME", "XDG_CACHE_HOME"]) {
  delete process.env[k];
}

const HOOK = fileURLToPath(new URL("./omakase-suggest.mjs", import.meta.url));

const ENTRY = {
  id: "python-cli",
  name: "Python CLI",
  type: "claude_code_skill",
  description: "Build CLI tools in Python.",
  tags: ["python", "cli"],
  verified: true,
  author: { name: "test" },
  install: {},
  source: { adapter: "test" },
};

function freshHome() {
  return mkdtempSync(join(tmpdir(), "omk-sug-"));
}

// A temp XDG cache holding a catalog with the given entries. The hook reads this
// before the bundled package copy, so it fully controls what the test sees.
function makeCache(entries) {
  const cache = mkdtempSync(join(tmpdir(), "omk-cache-"));
  mkdirSync(join(cache, "claude-omakase"), { recursive: true });
  writeFileSync(
    join(cache, "claude-omakase", "catalog.json"),
    JSON.stringify({ version: 1, generated_at: "x", entries })
  );
  return cache;
}

function run(prompt, { home, cache, sessionId = "s1", env = {} } = {}) {
  const res = spawnSync("node", [HOOK], {
    input: JSON.stringify({ prompt, session_id: sessionId }),
    encoding: "utf8",
    env: { ...process.env, CLAUDE_CONFIG_DIR: "", HOME: home, USERPROFILE: home, XDG_CACHE_HOME: cache, ...env },
  });
  return res;
}

function ctxOf(stdout) {
  return JSON.parse(stdout.trim()).hookSpecificOutput.additionalContext;
}

const PDF = { ...ENTRY, id: "acme-skills-pdf-forms", name: "pdf-forms", description: "Fill and extract PDF forms.", tags: [] };
const PDF_PROMPT = "extract these pdf forms for me";
const PROMPT = "help me build a python cli";
const fires = (res) => res.stdout.trim() !== "";

test("a prompt naming a verified catalog skill nudges with id and WHY", () => {
  const ctx = ctxOf(run(PROMPT, { home: freshHome(), cache: makeCache([ENTRY]) }).stdout);
  assert.match(ctx, /omakase suggest/);
  assert.match(ctx, /python-cli/);
  assert.match(ctx, /Python CLI/);
  assert.match(ctx, /human-verified/);
});

test("too-short prompts, unrelated prompts, slash commands, and ! shell pass-throughs stay silent", () => {
  const cache = makeCache([ENTRY]);
  for (const p of [
    "py cli",
    "what is the weather forecast tomorrow",
    "/python cli helper please",
    "!npx skills add python cli helper",
  ]) {
    assert.equal(fires(run(p, { home: freshHome(), cache })), false, p);
  }
});

test("one stray matching word is never enough (the '이게' regression)", () => {
  const trace = {
    ...ENTRY,
    id: "trace",
    name: "trace",
    description: "Trace design decisions through session history.",
    tags: [],
    search_terms: ["이게 어디서 왔는지", "어떻게 결정했는지"],
  };
  const cache = makeCache([trace]);
  assert.equal(fires(run("이게 뭐야 설명해줘 좀 자세히", { home: freshHome(), cache })), false);
  assert.equal(fires(run("이게 어떻게 동작하는지 알려줘", { home: freshHome(), cache })), false);
});

test("a whole synonym phrase in the prompt qualifies (Korean prompt, English skill)", () => {
  const email = {
    ...ENTRY,
    id: "email-draft",
    name: "email-draft",
    description: "Draft professional emails.",
    tags: [],
    search_terms: ["이메일 초안"],
  };
  const res = run("교수님께 보낼 이메일 초안 좀 써줘", { home: freshHome(), cache: makeCache([email]) });
  assert.match(ctxOf(res.stdout), /email-draft/);
});

test("popularity is not trust: an unverified skill is never offered, however widely installed", () => {
  const popular = { ...PDF, verified: false, installs: 1_000_000, stars: 300_000, source_trust: "official" };
  const ask = (e) => fires(run(PDF_PROMPT, { home: freshHome(), cache: makeCache([e]) }));
  assert.equal(ask(popular), false);
  assert.equal(ask(PDF), true, "control: verified");
});

test("a chatty prompt: the request points back to what was said before, or names its last word", () => {
  const cache = makeCache([CONTRACT]); // a role pick
  for (const [p, want] of [
    ["A supplier sent over their contract and our lawyer is away. Could you review it by Friday?", true],
    ["거래처에서 용역계약서를 보냈어요. 이거 검토해주세요", true],
    ["we changed the contract type in the api, review it", false],
    ["계약서 페이지에서 에러가 나는데 이거 좀 봐줘", false],
    ["I signed the contract yesterday. Write me a haiku about it", false],
  ]) {
    assert.equal(fires(run(p, { home: freshHome(), cache })), want, p);
  }
});

test("usage tracking uses word boundaries and PostToolUse captures Skill/Read invocations", async () => {
  const home = freshHome();
  mkdirSync(join(home, ".claude", "skills", "art"), { recursive: true });
  mkdirSync(join(home, ".claude", "skills", "pdf-helper"), { recursive: true });

  // Substring "start" must NOT mark "art" as used
  run("please start the development server right now", { home, cache: makeCache([]) });
  const usagePath = join(home, ".claude", "omakase-state", "usage.json");
  let usage = {};
  try {
    usage = JSON.parse(readFileSync(usagePath, "utf8"));
  } catch {
    usage = {};
  }
  assert.equal(usage["art"], undefined, '"start" must not match installed skill "art"');

  // Exact word boundary "art" DOES mark "art" as used
  run("help me generate pixel art assets for the app", { home, cache: makeCache([]) });
  usage = JSON.parse(readFileSync(usagePath, "utf8"));
  assert.ok(typeof usage["art"] === "number");

  // PostToolUse Skill call tracks auto-triggered skills even when prompt never named them
  const repHook = fileURLToPath(new URL("./omakase-repetition.mjs", import.meta.url));
  spawnSync("node", [repHook], {
    input: JSON.stringify({ tool_name: "Skill", tool_input: { skill: "omakase:pdf-helper" } }),
    encoding: "utf8",
    env: { ...process.env, CLAUDE_CONFIG_DIR: "", HOME: home, USERPROFILE: home },
  });
  usage = JSON.parse(readFileSync(usagePath, "utf8"));
  assert.ok(typeof usage["pdf-helper"] === "number", "PostToolUse Skill event records usage");
});

test("at most one nudge per session, even for a different skill", () => {
  const home = freshHome();
  const cache = makeCache([ENTRY, PDF]);
  assert.equal(fires(run(PROMPT, { home, cache })), true);
  assert.equal(fires(run(PDF_PROMPT, { home, cache })), false);
});

test("a skill already shown is not shown again in a later session", () => {
  const home = freshHome();
  const cache = makeCache([ENTRY]);
  assert.equal(fires(run(PROMPT, { home, cache, sessionId: "a" })), true);
  assert.equal(fires(run(PROMPT, { home, cache, sessionId: "b" })), false);
  assert.equal(
    fires(run(PROMPT, { home, cache, sessionId: "c", env: { OMAKASE_SUGGEST_REPEAT_DAYS: "0" } })),
    true,
    "control: repeat window disabled"
  );
});

function fourSkills() {
  return ["alpha", "bravo", "delta", "gamma"].map((w) => ({
    ...ENTRY,
    id: `${w}-helper`,
    name: `${w} helper`,
    description: `Does ${w} things.`,
    tags: [],
  }));
}

test("no daily cap by default: every new session gets its one nudge", () => {
  const home = freshHome();
  const cache = makeCache(fourSkills());
  const env = { OMAKASE_NUDGES_PER_DAY: "" }; // blank = unset, not "0"
  const ask = (w, sessionId) => fires(run(`please prepare the ${w} helper now`, { home, cache, sessionId, env }));
  for (const [i, w] of ["alpha", "bravo", "delta", "gamma"].entries()) {
    assert.equal(ask(w, `s${i}`), true, `session ${i + 1} still gets a nudge`);
  }
  assert.equal(ask("alpha", "s0"), false, "the per-session cap of 1 still holds");
});

test("OMAKASE_NUDGES_PER_DAY re-enables a rolling daily cap", () => {
  const home = freshHome();
  const cache = makeCache(fourSkills());
  const env = { OMAKASE_NUDGES_PER_DAY: "2" };
  const ask = (w, sessionId) => fires(run(`please prepare the ${w} helper now`, { home, cache, sessionId, env }));
  assert.equal(ask("alpha", "s1"), true);
  assert.equal(ask("bravo", "s2"), true);
  assert.equal(ask("delta", "s3"), false, "third session is over the daily budget");
});

test("an installed skill is never suggested — by id, by symlink, or by plain name", () => {
  const cache = makeCache([ENTRY]);

  const byId = freshHome();
  mkdirSync(join(byId, ".claude", "skills", "python-cli"), { recursive: true });
  assert.equal(fires(run(PROMPT, { home: byId, cache })), false);

  // Other installers (npx skills add) leave symlinks, which Dirent.isDirectory() misses.
  const bySymlink = freshHome();
  const target = mkdtempSync(join(tmpdir(), "omk-skill-"));
  mkdirSync(join(bySymlink, ".claude", "skills"), { recursive: true });
  symlinkSync(target, join(bySymlink, ".claude", "skills", "python-cli"));
  assert.equal(fires(run(PROMPT, { home: bySymlink, cache })), false);

  // …and under the skill's name rather than our catalog id.
  const byName = freshHome();
  mkdirSync(join(byName, ".claude", "skills", "pdf-forms"), { recursive: true });
  assert.equal(
    fires(run(PDF_PROMPT, { home: byName, cache: makeCache([PDF]) })),
    false
  );
});

test("a skill that ships inside an installed plugin counts as installed", () => {
  const home = freshHome();
  const installPath = join(home, ".claude", "plugins", "cache", "m", "p", "1.0.0");
  mkdirSync(join(installPath, "skills", "pdf-forms"), { recursive: true });
  writeFileSync(
    join(home, ".claude", "plugins", "installed_plugins.json"),
    JSON.stringify({ version: 2, plugins: { "p@m": [{ installPath }] } })
  );
  assert.equal(
    fires(run(PDF_PROMPT, { home, cache: makeCache([PDF]) })),
    false
  );
});

test("a permanently declined skill ('never') is not suggested", () => {
  const cache = makeCache([ENTRY]);
  // offer_skill writes declines to $XDG_DATA_HOME/claude-omakase/declined.json.
  const data = mkdtempSync(join(tmpdir(), "omk-data-"));
  mkdirSync(join(data, "claude-omakase"), { recursive: true });
  writeFileSync(
    join(data, "claude-omakase", "declined.json"),
    JSON.stringify({ declined: ["python-cli"] })
  );
  assert.equal(fires(run(PROMPT, { home: freshHome(), cache, env: { XDG_DATA_HOME: data } })), false);
  const emptyData = mkdtempSync(join(tmpdir(), "omk-data-"));
  assert.equal(
    fires(run(PROMPT, { home: freshHome(), cache, env: { XDG_DATA_HOME: emptyData } })),
    true,
    "control: suggests when not declined"
  );
});

test("control characters in catalog text are stripped from the nudge", () => {
  const cache = makeCache([{ ...ENTRY, name: "Python\nCLI" }]);
  const ctx = ctxOf(run(PROMPT, { home: freshHome(), cache }).stdout.trim());
  assert.doesNotMatch(ctx, /\n|\t/, "raw newlines/tabs must not reach the nudge");
  assert.match(ctx, /Python CLI/, "collapsed to single spaces");
});

test("state files are valid JSON and survive the pre-0.8 suggest.json shape", () => {
  const home = freshHome();
  const dir = join(home, ".claude", "omakase-state");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "suggest.json"), JSON.stringify({ sessions: { old: { suggested: ["x"] } } }));
  assert.equal(fires(run(PROMPT, { home, cache: makeCache([ENTRY]) })), true);
  assert.ok(JSON.parse(readFileSync(join(dir, "suggest.json"), "utf8")).seen["python-cli"]);
  assert.equal(JSON.parse(readFileSync(join(dir, "nudges.json"), "utf8")).log.length, 1);
});

test("malformed stdin exits cleanly without output", () => {
  const res = spawnSync("node", [HOOK], {
    input: "not json",
    encoding: "utf8",
    env: { ...process.env, CLAUDE_CONFIG_DIR: "", HOME: freshHome(), USERPROFILE: freshHome() },
  });
  assert.equal(res.status, 0);
  assert.equal(res.stdout.trim(), "");
});

test("compact hook index caches trusted entries and invalidates when catalog.json changes", () => {
  const home = freshHome();
  const cache = makeCache([ENTRY]);
  // First run builds catalog-hook-index.json and suggests ENTRY.
  assert.equal(fires(run(PROMPT, { home, cache, sessionId: "s-idx-1" })), true);
  const idxPath = join(home, ".claude", "omakase-state", "catalog-hook-index.json");
  const idx1 = JSON.parse(readFileSync(idxPath, "utf8"));
  assert.equal(idx1.trusted.length, 1);
  assert.equal(idx1.trusted[0].id, "python-cli");

  // Update catalog.json with a second verified entry; size changes so index must rebuild.
  writeFileSync(
    join(cache, "claude-omakase", "catalog.json"),
    JSON.stringify({ entries: [ENTRY, PDF] })
  );
  assert.equal(
    fires(run(PDF_PROMPT, { home, cache, sessionId: "s-idx-2" })),
    true
  );
  const idx2 = JSON.parse(readFileSync(idxPath, "utf8"));
  assert.equal(idx2.trusted.length, 2);
});

// What a skill of Anthropic's work collection looks like: no installs, no audit.
const CONTRACT = {
  ...ENTRY,
  id: "anthropics-knowledge-work-plugins-legal-skills-review-contract", // a role pick in profiles/legal.json
  name: "review-contract",
  description: "Review a contract against your playbook.",
  tags: ["legal"],
  verified: false,
  search_terms: ["contract review"],
  source: { adapter: "anthropic-repos", origin: "https://github.com/anthropics/knowledge-work-plugins/blob/main/legal/skills/review-contract/SKILL.md" },
};

test("a plain work request offers a trusted skill, after the work and only with a yes", () => {
  const cache = makeCache([CONTRACT]);
  for (const p of ["Review this contract and tell me what to push back on", "계약서 검토해줘"]) {
    const ctx = ctxOf(run(p, { home: freshHome(), cache }).stdout);
    assert.match(ctx, /review-contract/, p);
    assert.match(ctx, /Do the request first/);
    assert.match(ctx, /omakase\.offer_skill/);
    assert.match(ctx, /only after a yes/);
    assert.doesNotMatch(ctx, /\b0 installs/);
  }
  const home = freshHome();
  assert.equal(fires(run("계약서 검토해줘", { home, cache })), true);
  assert.equal(fires(run("Review this contract please", { home, cache })), false, "one offer per session");
});

test("the same words in a question, a code edit or an aside stay silent", () => {
  const cache = makeCache([CONTRACT]);
  for (const p of [
    "What should I look for in a contract review?",
    "rename the contract review class to ContractReview",
    "Review the contract component for unused props",
    "Write an email about the contract review",
    "계약서 검토 페이지 버튼 색 바꿔줘",
    "계약서 검토는 보통 누가 해?",
    "이 컴포넌트에 맞게 계약서 검토해줘",
  ]) {
    assert.equal(fires(run(p, { home: freshHome(), cache })), false, p);
  }
});

test("an unaudited skill needs a source we chose: an official badge alone is not enough", () => {
  const other = { ...CONTRACT, id: "acme-review-contract", source_trust: "official", source: { adapter: "skills-sh", origin: "https://github.com/acme/skills" } };
  const ask = (e) => fires(run("Review this contract please", { home: freshHome(), cache: makeCache([e]) }));
  assert.equal(ask(other), false);
  assert.equal(ask({ ...other, source: CONTRACT.source }), true, "control: Anthropic's own repository");
});

test("a twin of an installed skill is not offered", () => {
  const cache = makeCache([CONTRACT]);
  for (const name of ["contract-review", "acme-legal-skills-review-contract", "review-contract-pro"]) {
    const home = freshHome();
    mkdirSync(join(home, ".claude", "skills", name), { recursive: true });
    assert.equal(fires(run("Review this contract please", { home, cache })), false, name);
  }
  const home = freshHome();
  mkdirSync(join(home, ".claude", "skills", "code-review"), { recursive: true });
  assert.equal(fires(run("Review this contract please", { home, cache })), true, "control: another skill");
});

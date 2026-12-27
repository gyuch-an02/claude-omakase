import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, utimesSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { gzipSync } from "node:zlib";
import { install, isWindowsSafe } from "./code-skills.js";
import type { Entry } from "../types.js";

const entry = (overrides: Partial<Entry> = {}): Entry => ({
  id: "demo-skill",
  name: "Demo Skill",
  type: "claude_code_skill",
  description: "A skill used in installer tests.",
  tags: ["test"],
  verified: true,
  author: { name: "tester" },
  install: {
    skill_files: [
      {
        source: "https://example.com/SKILL.md",
        target: "SKILL.md",
      },
    ],
  },
  source: { adapter: "test" },
  ...overrides,
});

async function withSkillsDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "omakase-skills-"));
  const original = process.env["CLAUDE_OMAKASE_SKILLS_DIR"];
  const originalData = process.env["XDG_DATA_HOME"];
  process.env["CLAUDE_OMAKASE_SKILLS_DIR"] = dir;
  process.env["XDG_DATA_HOME"] = `${dir}-data`; // backups go here
  try {
    return await fn(dir);
  } finally {
    if (original === undefined) {
      delete process.env["CLAUDE_OMAKASE_SKILLS_DIR"];
    } else {
      process.env["CLAUDE_OMAKASE_SKILLS_DIR"] = original;
    }
    if (originalData === undefined) delete process.env["XDG_DATA_HOME"];
    else process.env["XDG_DATA_HOME"] = originalData;
    await rm(dir, { recursive: true, force: true });
    await rm(`${dir}-data`, { recursive: true, force: true });
  }
}

function mockFetch(body = "skill body"): () => void {
  const original = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(body, {
      status: 200,
      headers: { "content-type": "text/plain" },
    });
  return () => {
    globalThis.fetch = original;
  };
}

test("install: rejects path traversal targets with a concrete error", async () => {
  await withSkillsDir(async () => {
    await assert.rejects(
      install(
        entry({
          install: {
            skill_files: [
              {
                source: "https://example.com/SKILL.md",
                target: "../etc/passwd",
              },
            ],
          },
        })
      ),
      /unsafe skill target path: \.\.\/etc\/passwd/
    );
  });
});

test("install: rejects a path-traversal entry id before touching the filesystem", async () => {
  await withSkillsDir(async (dir) => {
    const escapeTarget = join(dir, "..", "pwned");
    await assert.rejects(
      install(entry({ id: "../pwned" })),
      /unsafe skill id/
    );
    // The traversal target must NOT have been created or deleted.
    assert.equal(existsSync(escapeTarget), false, "must not create dirs outside the skills root");
  });
});

test("install: rejects non-https skill sources with a concrete error", async () => {
  await withSkillsDir(async () => {
    await assert.rejects(
      install(
        entry({
          install: {
            skill_files: [
              {
                source: "http://example.com/SKILL.md",
                target: "SKILL.md",
              },
            ],
          },
        })
      ),
      /skill source must be https:\/\/: http:\/\/example\.com\/SKILL\.md/
    );
  });
});

test("install: fails clearly when the skill directory already exists", async () => {
  await withSkillsDir(async (dir) => {
    const restoreFetch = mockFetch("first");
    try {
      await install(entry());
      await assert.rejects(
        install(entry()),
        new RegExp(
          `skill "demo-skill" already exists at ${escapeRegExp(
            join(dir, "demo-skill")
          )}; pass force: true to replace it`
        )
      );
    } finally {
      restoreFetch();
    }
  });
});

test("install: force replaces existing files and writes declared skill files", async () => {
  await withSkillsDir(async (dir) => {
    const restoreFetch = mockFetch("replacement body");
    try {
      const skillDir = join(dir, "demo-skill");
      await import("node:fs").then(({ mkdirSync, writeFileSync }) => {
        mkdirSync(skillDir, { recursive: true });
        writeFileSync(join(skillDir, "old.txt"), "old", "utf8");
      });

      const result = await install(entry(), { force: true });

      assert.equal(result.skillDir, skillDir);
      assert.equal(existsSync(join(skillDir, "old.txt")), false);
      assert.equal(readFileSync(join(skillDir, "SKILL.md"), "utf8"), "replacement body");
    } finally {
      restoreFetch();
    }
  });
});

test("install: successful forced reinstall leaves no backup or staging residue", async () => {
  await withSkillsDir(async (dir) => {
    const restoreFetch = mockFetch("replacement body");
    try {
      const skillDir = join(dir, "demo-skill");
      await import("node:fs").then(({ mkdirSync, writeFileSync }) => {
        mkdirSync(skillDir, { recursive: true });
        writeFileSync(join(skillDir, "old.txt"), "old", "utf8");
      });

      await install(entry(), { force: true });

      // Content swapped in atomically...
      assert.equal(readFileSync(join(skillDir, "SKILL.md"), "utf8"), "replacement body");
      assert.equal(existsSync(join(skillDir, "old.txt")), false);
      // ...and the backup-swap left nothing behind in the skills root.
      const leftovers = readdirSync(dir).filter((n) => n.startsWith(".bak-") || n.startsWith(".tmp-"));
      assert.deepEqual(leftovers, [], "no .bak-/.tmp- residue after a clean force reinstall");
    } finally {
      restoreFetch();
    }
  });
});

test("install: failed multi-file download leaves no partial skill directory", async () => {
  await withSkillsDir(async (dir) => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (input) => {
      const url = String(input);
      if (url.endsWith("/one.txt")) {
        return new Response("one", { status: 200 });
      }
      return new Response("missing", { status: 404 });
    };

    try {
      await assert.rejects(
        install(
          entry({
            install: {
              skill_files: [
                { source: "https://example.com/one.txt", target: "one.txt" },
                { source: "https://example.com/two.txt", target: "two.txt" },
              ],
            },
          })
        ),
        /fetch https:\/\/example\.com\/two\.txt failed: 404/
      );

      assert.equal(existsSync(join(dir, "demo-skill")), false, "partial install must not remain");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

test("install: failed forced reinstall preserves existing skill directory", async () => {
  await withSkillsDir(async (dir) => {
    const skillDir = join(dir, "demo-skill");
    await import("node:fs").then(({ mkdirSync, writeFileSync }) => {
      mkdirSync(skillDir, { recursive: true });
      writeFileSync(join(skillDir, "SKILL.md"), "existing", "utf8");
    });

    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => new Response("missing", { status: 404 });

    try {
      await assert.rejects(
        install(entry(), { force: true }),
        /fetch https:\/\/example\.com\/SKILL\.md failed: 404/
      );

      assert.equal(readFileSync(join(skillDir, "SKILL.md"), "utf8"), "existing");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

test("install: rejects a '.' id (which would target the skills root itself)", async () => {
  await withSkillsDir(async () => {
    await assert.rejects(install(entry({ id: "." })), /unsafe skill id/);
  });
});

test("install: rejects an empty path segment in the id", async () => {
  await withSkillsDir(async () => {
    await assert.rejects(install(entry({ id: "a//b" })), /unsafe skill id/);
  });
});

test("install: rejects a skill file whose declared size exceeds the cap", async () => {
  await withSkillsDir(async (dir) => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () =>
      new Response("x", {
        status: 200,
        headers: { "content-length": String(6 * 1024 * 1024) },
      });
    try {
      await assert.rejects(install(entry()), /too large/);
      assert.equal(existsSync(join(dir, "demo-skill")), false, "no partial install");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

test("install: security guardrail aborts on critical threat and leaves no partial directory", async () => {
  await withSkillsDir(async (dir) => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () =>
      new Response(":(){ :|:& };:\n", {
        status: 200,
      });
    try {
      await assert.rejects(
        install(entry()),
        /Security guardrail rejected skill: fork-bomb/
      );
      assert.equal(existsSync(join(dir, "demo-skill")), false);
      const remaining = readdirSync(dir);
      assert.equal(remaining.some((f) => f.startsWith(".tmp-")), false);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

test("install: aborts a streamed download once it exceeds the cap", async () => {
  await withSkillsDir(async (dir) => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => {
      let sent = 0;
      const stream = new ReadableStream({
        pull(controller) {
          if (sent >= 6) {
            controller.close();
            return;
          }
          sent++;
          controller.enqueue(new Uint8Array(1024 * 1024)); // 1 MiB per chunk
        },
      });
      // No content-length → forces the streaming-cap path.
      return new Response(stream, { status: 200 });
    };
    try {
      await assert.rejects(install(entry()), /too large/);
      assert.equal(existsSync(join(dir, "demo-skill")), false, "no partial install");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

test("install: enforces cumulative 10 MiB total download cap across multiple files", async () => {
  await withSkillsDir(async (dir) => {
    const originalFetch = globalThis.fetch;
    // Three 4 MiB files: each is under the 5 MiB per-file limit, but together 12 MiB > 10 MiB total cap.
    const fourMiB = Buffer.alloc(4 * 1024 * 1024, "a");
    globalThis.fetch = async () => new Response(fourMiB, { status: 200 });
    try {
      await assert.rejects(
        install(
          entry({
            install: {
              skill_files: [
                { source: "https://example.com/a.txt", target: "a.txt" },
                { source: "https://example.com/b.txt", target: "b.txt" },
                { source: "https://example.com/c.txt", target: "c.txt" },
              ],
            },
          })
        ),
        /too large/
      );
      assert.equal(existsSync(join(dir, "demo-skill")), false, "no partial install on total cap breach");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// ---- whole-directory installs ------------------------------------------------

const community = (overrides: Partial<Entry> = {}): Entry =>
  entry({
    verified: false,
    install: {
      skill_files: [
        {
          source: "https://raw.githubusercontent.com/acme/skills/HEAD/skills/pdf/SKILL.md",
          target: "SKILL.md",
        },
      ],
    },
    ...overrides,
  });

// Each mock is another commit: listings are remembered by commit.
let commits = 0;
const newCommit = (): string => String(++commits).padStart(40, "0");
const isLsRefs = (url: string): boolean => url.endsWith("/git-upload-pack");
const lsRefs = (commit: string): Response =>
  new Response(`0032${commit} HEAD\n0041${"e".repeat(40)} refs/heads/main-old\n003d${commit} refs/heads/main\n0000`);

function mockGithub(tree: unknown, { status = 200, body = "", headers = {} }: { status?: number; body?: string; headers?: Record<string, string> } = {}): () => void {
  const original = globalThis.fetch;
  const commit = newCommit();
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (isLsRefs(url)) return lsRefs(commit);
    if (url.startsWith("https://api.github.com/")) {
      return new Response(JSON.stringify({ tree }), { status, headers });
    }
    if (url.startsWith("https://codeload.github.com/")) return new Response("", { status: 404 });
    return new Response(body || `body of ${url}`, { status: 200 });
  };
  return () => {
    globalThis.fetch = original;
  };
}

test("install: a community skill is mirrored as a whole directory, exec bits kept", async () => {
  await withSkillsDir(async (dir) => {
    const restore = mockGithub([
      { path: "SKILL.md", mode: "100644", type: "blob", size: 10 },
      { path: "scripts", mode: "040000", type: "tree" },
      { path: "scripts/run.sh", mode: "100755", type: "blob", size: 10 },
      { path: "references/a b.md", mode: "100644", type: "blob", size: 10 },
      { path: "link", mode: "120000", type: "blob", size: 5 },
      { path: "vendor", mode: "160000", type: "commit" },
      { path: "../escape.txt", mode: "100644", type: "blob", size: 1 },
    ]);
    try {
      const res = await install(community());
      assert.equal(res.files, 3);
      assert.equal(res.warning, undefined);
      const root = join(dir, "demo-skill");
      assert.match(readFileSync(join(root, "references", "a b.md"), "utf8"), /references\/a%20b\.md$/);
      assert.ok(process.platform === "win32" || statSync(join(root, "scripts", "run.sh")).mode & 0o100, "executable bit preserved");
      assert.equal(existsSync(join(root, "link")), false, "symlinks are skipped");
      assert.equal(existsSync(join(dir, "escape.txt")), false, "traversal paths are skipped");
    } finally {
      restore();
    }
  });
});

test("install: when the files can't be listed nothing is left behind, unless the user chose a partial install", async () => {
  await withSkillsDir(async (dir) => {
    const reset = new Date(2030, 0, 1, 14, 32).getTime() / 1000;
    const restore = mockGithub([], { status: 403, headers: { "x-ratelimit-reset": String(reset) } });
    try {
      await assert.rejects(install(community()), /was not installed.*HTTP 403.*Try again after 14:32/);
      assert.deepEqual(readdirSync(dir), []);
      const res = await install(community(), { partial: true });
      assert.match(res.warning ?? "", /installed SKILL\.md only/);
      assert.deepEqual(readdirSync(join(dir, "demo-skill")), ["SKILL.md"]);
    } finally {
      restore();
    }
  });
});

test("install: past GitHub's hourly limit the file list comes from the repo archive", async () => {
  await withSkillsDir(async (dir) => {
    const long = `references/${"x".repeat(110)}.md`;
    const record = ` path=repo-HEAD/skills/pdf/${long}\n`;
    const pax = `${record.length + 3}${record}`;
    const tar = (name: string, body: string, type = "0", mode = "0000644"): Buffer => {
      const h = Buffer.alloc(512);
      h.write(name, 0);
      h.write(mode, 100);
      h.write(Buffer.byteLength(body).toString(8).padStart(11, "0"), 124);
      h.write(type, 156);
      const b = Buffer.alloc(Math.ceil(Buffer.byteLength(body) / 512) * 512);
      b.write(body);
      return Buffer.concat([h, b]);
    };
    const commit = newCommit();
    const archive = gzipSync(
      Buffer.concat([
        tar("pax_global_header", `52 comment=${commit}\n`, "g"),
        tar("repo-HEAD/skills/pdf/", "", "5"),
        tar("repo-HEAD/skills/pdf/SKILL.md", "a".repeat(700)),
        tar("repo-HEAD/skills/pdf/run.sh", "x", "0", "0000755"),
        tar("repo-HEAD/skills/pdf/link", "", "2"),
        tar("pax", pax, "x"),
        tar("repo-HEAD/skills/pdf/cut", "z"),
        tar("repo-HEAD/skills/other/SKILL.md", "no"),
        Buffer.alloc(1024),
      ])
    );
    const original = globalThis.fetch;
    try {
      // Also when the branch can't be looked up: the archive names its commit.
      for (const known of [true, false]) {
        const raw: string[] = [];
        globalThis.fetch = async (input) => {
          const url = String(input);
          if (isLsRefs(url)) return known ? lsRefs(commit) : new Response("", { status: 503 });
          if (url.startsWith("https://api.github.com/")) return new Response("{}", { status: 403 });
          if (url === `https://codeload.github.com/acme/skills/tar.gz/${known ? commit : "HEAD"}`) return new Response(archive);
          raw.push(url);
          return new Response("body");
        };
        const res = await install(community(), { force: true });
        assert.equal(res.warning, undefined);
        assert.equal(res.commit, commit);
        assert.ok(raw.length === 3 && raw.every((u) => u.includes(`/acme/skills/${commit}/`)), raw.join());
        assert.deepEqual(Object.keys(res.hashes).sort(), ["SKILL.md", long, "run.sh"].sort());
        assert.ok(process.platform === "win32" || statSync(join(dir, "demo-skill", "run.sh")).mode & 0o100);
      }
    } finally {
      globalThis.fetch = original;
    }
  });
});

test("install: a skill folder that is a whole project installs SKILL.md only if that stands alone", async () => {
  await withSkillsDir(async (dir) => {
    const md = { path: "SKILL.md", mode: "100644", type: "blob", size: 1 };
    const many = Array.from({ length: 1200 }, (_, i) => ({ ...md, path: `f${i}` })).concat([md]);
    let restore = mockGithub(many, { body: "Read `references/a.md` and `scripts/b.py`." });
    try {
      await assert.rejects(install(community()), /was not installed/);
      assert.deepEqual(readdirSync(dir), []);
      restore();
      restore = mockGithub(many);
      assert.match((await install(community())).warning ?? "", /too large to mirror/);
    } finally {
      restore();
    }
  });
});

test("install: verified and root-level entries are never expanded beyond what they declare", async () => {
  await withSkillsDir(async () => {
    const original = globalThis.fetch;
    const urls: string[] = [];
    globalThis.fetch = async (input) => {
      urls.push(String(input));
      return new Response("x", { status: 200 });
    };
    try {
      await install(community({ verified: true }));
      await install(
        community({
          id: "root-skill",
          install: {
            skill_files: [
              { source: "https://raw.githubusercontent.com/acme/one/main/SKILL.md", target: "SKILL.md" },
            ],
          },
        })
      );
      assert.equal(urls.some((u) => u.includes("api.github.com")), false);
    } finally {
      globalThis.fetch = original;
    }
  });
});

test("install: an already percent-encoded catalog URL is not encoded twice", async () => {
  await withSkillsDir(async () => {
    const original = globalThis.fetch;
    const urls: string[] = [];
    const commit = newCommit();
    globalThis.fetch = async (input) => {
      if (isLsRefs(String(input))) return new Response(`0040${commit} refs/heads/release/v1\n0000`);
      urls.push(String(input));
      return String(input).startsWith("https://api.github.com/")
        ? new Response(JSON.stringify({ tree: [{ path: "SKILL.md", mode: "100644", type: "blob", size: 1 }] }))
        : new Response("x");
    };
    try {
      const source = "https://raw.githubusercontent.com/acme/skills/release%2Fv1/Evidence%20Insight/a/SKILL.md";
      const res = await install(community({ install: { skill_files: [{ source, target: "SKILL.md" }] } }));
      assert.equal(res.warning, undefined);
      assert.ok(urls[0]!.includes(`trees/${commit}%3AEvidence%20Insight%2Fa?`), urls[0]);
      assert.ok(urls[1]!.endsWith(`/${commit}/Evidence%20Insight/a/SKILL.md`), urls[1]);
    } finally {
      globalThis.fetch = original;
    }
  });
});

test("install: every file comes from the commit the branch pointed at when the install began", async () => {
  await withSkillsDir(async () => {
    const original = globalThis.fetch;
    const raw = (path: string) => `https://raw.githubusercontent.com/acme/skills/${path}`;
    const [head, tagged] = [newCommit(), newCommit()];
    let urls: string[] = [];
    let moved = 0;
    globalThis.fetch = async (input, init) => {
      const url = String(input);
      // The branch moves after each look at it.
      if (isLsRefs(url)) {
        return String(init?.body).includes("refs/tags/v1")
          ? new Response(`006e${"a".repeat(40)} refs/tags/v1 peeled:${tagged}\n0000`)
          : lsRefs(moved++ === 0 ? head : newCommit());
      }
      urls.push(url);
      return url.startsWith("https://api.github.com/")
        ? new Response(JSON.stringify({ tree: ["SKILL.md", "a.py", "b.py"].map((path) => ({ path, mode: "100644", type: "blob", size: 1 })) }))
        : new Response("x");
    };
    const at = async (e: Entry) => {
      urls = [];
      return (await install(e)).commit;
    };
    const file = (source: string) => ({ install: { skill_files: [{ source, target: "SKILL.md" }] } });
    try {
      assert.equal(await at(community()), head);
      assert.equal(moved, 1, "looked up once");
      assert.equal(urls.length, 4);
      assert.ok(urls.every((u) => u.includes(head)), urls.join());

      assert.equal(await at(entry({ id: "tag", ...file(raw("v1/a/SKILL.md")) })), tagged, "an annotated tag is not a commit");
      assert.deepEqual(urls, [raw(`${tagged}/a/SKILL.md`)]);

      const pinned = "b".repeat(40);
      assert.equal(await at(entry({ id: "pinned", ...file(raw(`${pinned}/SKILL.md`)) })), pinned);
      assert.equal(await at(entry({ id: "elsewhere" })), undefined, "not on GitHub: installed, no commit to note");
    } finally {
      globalThis.fetch = original;
    }
  });
});

test("install: two at once give one install and one plain message", async () => {
  await withSkillsDir(async () => {
    const restore = mockFetch("body");
    try {
      const results = await Promise.allSettled([install(entry()), install(entry())]);
      const failed = results.filter((r) => r.status === "rejected");
      assert.equal(failed.length, 1);
      assert.match(String((failed[0] as PromiseRejectedResult).reason), /already exists/);
    } finally {
      restore();
    }
  });
});

test("install: a listing failure never shrinks a skill that has more files", async () => {
  await withSkillsDir(async (dir) => {
    const blob = (path: string) => ({ path, mode: "100644", type: "blob", size: 1 });
    let restore = mockGithub([blob("SKILL.md"), blob("scripts/run.py")]);
    await install(community());
    restore();
    restore = mockGithub([], { status: 403 });
    try {
      await assert.rejects(install(community(), { force: true }), /Your installed copy was not changed/);
      assert.equal(existsSync(join(dir, "demo-skill", "scripts", "run.py")), true);
    } finally {
      restore();
    }
  });
});

test("install: says so when a skill's own files were not part of the install", async () => {
  await withSkillsDir(async () => {
    const restore = mockFetch("---\ndescription: d\n---\nRead `references/a.md`, then run `scripts/b.py`.\n");
    try {
      const res = await install(entry()); // verified: installs exactly the audited file
      assert.match(res.warning ?? "", /2 files that were not installed \(references\/a\.md, scripts\/b\.py\)/);
    } finally {
      restore();
    }
  });
});

test("install: network trouble and web pages become messages a person can act on", async () => {
  await withSkillsDir(async (dir) => {
    const original = globalThis.fetch;
    try {
      globalThis.fetch = async () => { throw new TypeError("fetch failed"); };
      await assert.rejects(install(entry()), /Could not reach example\.com\. Check your internet connection/);
      globalThis.fetch = async () => new Response("<!DOCTYPE html><title>Wi-Fi login</title>");
      await assert.rejects(install(entry()), /Got a web page instead/);
      let calls = 0;
      globalThis.fetch = async () => new Response("ok", { status: ++calls === 1 ? 429 : 200 });
      assert.equal((await install(entry())).files, 1, "one 429 is retried");
      assert.deepEqual(readdirSync(dir), ["demo-skill"]);
    } finally {
      globalThis.fetch = original;
    }
  });
});

test("install: clears a staging folder a killed install left over an hour ago", async () => {
  await withSkillsDir(async (dir) => {
    const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
    for (const name of [".tmp-old-skill-AbC123", ".tmp-new-skill-AbC123"]) mkdirSync(join(dir, name));
    utimesSync(join(dir, ".tmp-old-skill-AbC123"), old, old);
    const restore = mockFetch("body");
    try {
      await install(entry());
      assert.deepEqual(readdirSync(dir).sort(), [".tmp-new-skill-AbC123", "demo-skill"]);
    } finally {
      restore();
    }
  });
});

test("isWindowsSafe: device names, drive letters and trailing dots", () => {
  for (const bad of ["con", "scripts/aux.md", "a:b", "x.", "what?.md", "COM1.txt"]) assert.equal(isWindowsSafe(bad), false, bad);
  for (const ok of ["SKILL.md", "scripts/console.py", "a b/c.md", "한글.md"]) assert.equal(isWindowsSafe(ok), true, ok);
});

test("install: a skill over the size limit keeps its small files and names what was left out", async () => {
  await withSkillsDir(async (dir) => {
    const blob = (path: string, size: number) => ({ path, mode: "100644", type: "blob", size });
    const MiB = 1024 * 1024;
    const restore = mockGithub([blob("SKILL.md", 10), blob("scripts/a.py", 10), blob("img/a.png", 4 * MiB), blob("img/b.png", 4 * MiB + 1), blob("img/c.png", 4 * MiB + 2), blob("demo.mp4", 30 * MiB)]);
    try {
      const res = await install(community());
      assert.equal(res.files, 4);
      assert.match(res.warning ?? "", /2 large file\(s\) were left out \(demo\.mp4, img\/c\.png\)/);
      assert.equal(existsSync(join(dir, "demo-skill", "scripts", "a.py")), true);
    } finally {
      restore();
    }
  });
});

// What the READMEs and docs/TRUST.md say, checked against the code.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const read = (path: string): string => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");

for (const readme of ["README.md", "README.ko.md"]) {
  test(`${readme}: the clean-up command moves the backups out, and deletes nothing when it cannot`, { skip: process.platform === "win32" }, (t) => {
    const command = /^\{ \[ ! -d ~\/\.local[\s\S]*?^rm -rf .*$/m.exec(read(readme))?.[0];
    assert.ok(command);
    const home = mkdtempSync(join(tmpdir(), "omakase-clean-"));
    t.after(() => rmSync(home, { recursive: true, force: true }));
    const data = join(home, ".local", "share", "claude-omakase");
    const clean = () => spawnSync("bash", ["-c", command], { env: { PATH: process.env["PATH"], HOME: home } });
    const backup = () => {
      mkdirSync(join(data, "backups"), { recursive: true });
      writeFileSync(join(data, "backups", "mine"), "");
    };
    backup();
    writeFileSync(join(home, "omakase-backups"), "in the way");
    clean();
    assert.ok(existsSync(join(data, "backups", "mine")));
    rmSync(join(home, "omakase-backups"));
    clean();
    assert.ok(existsSync(join(home, "omakase-backups", "mine")));
    assert.ok(!existsSync(data));
  });
}

test("docs: the file limit is the installer's", () => {
  const limit = Number(/MAX_DIR_FILES = ([\d_]+)/.exec(read("src/installer/code-skills.ts"))?.[1]?.replaceAll("_", ""));
  const said = ["README.md", "docs/TRUST.md"].flatMap((f) => [...read(f).matchAll(/([\d,]+) files \/ 10 MiB/g)].map((m) => Number(m[1]!.replace(",", ""))));
  assert.deepEqual(said, [limit, limit, limit]);
});

// Local, read-only look at the files of an installed skill: the same pattern
// linter install_skill runs before installing, applied to what is already there.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { lintFiles, type SafetyFinding } from "./safety.js";

const MAX_FILES = 5000;
const MAX_FILE_BYTES = 1024 * 1024;
const SKIP_DIRS = new Set([".git", "__pycache__"]);
// Malicious skills ship their loader as a fake package in here. Real packages trip
// the shell rules in docs and tests, so only hidden code is reported.
const DEPENDENCY_DIRS = new Set(["node_modules", ".venv"]);

export interface SkillScan {
  files_read: number;
  /** Files and folders left out: too large, unreadable, a symlink, a cache folder, or past the file limit. */
  files_skipped: number;
  findings: SafetyFinding[];
}

// Paths a skill uses for its own files. Other folders ("src/", "examples/") are mostly the user's project.
const OWN_FILE_RE = /(?<![\w./-]|(?:'s|\bits)\s`?)(?:\.\/)?((?:scripts|references?|assets)\/[\w./-]+\.[a-z0-9]{1,5})\b/g;

/**
 * Files SKILL.md points to that `has` does not know. Empty unless at least two, and half of
 * all it mentions, are absent: a single odd path is usually an example or an output file.
 */
export function missingReferences(skillMd: string, has: (path: string) => boolean): string[] {
  const mentioned = [...new Set([...skillMd.matchAll(OWN_FILE_RE)].map((m) => m[1]!))].filter((p) => !p.includes(".."));
  const missing = mentioned.filter((p) => !has(p));
  return missing.length >= 2 && missing.length * 2 >= mentioned.length ? missing : [];
}

export function scanSkillDir(root: string): SkillScan {
  const critical: SafetyFinding[] = [];
  const warnings: SafetyFinding[] = [];
  const dependencyDirs: string[] = [];
  let read = 0;
  let skipped = 0;

  const walk = (dir: string, isDependency: boolean): void => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      skipped++;
      return;
    }
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (entry.isDirectory() && !SKIP_DIRS.has(entry.name)) {
        if (!isDependency && DEPENDENCY_DIRS.has(entry.name)) dependencyDirs.push(path);
        else walk(path, isDependency);
        continue;
      }
      if (!entry.isFile() || read >= MAX_FILES) {
        skipped++;
        continue;
      }
      try {
        const stat = statSync(path);
        if (stat.size > MAX_FILE_BYTES) {
          skipped++;
          continue;
        }
        const result = lintFiles([
          {
            path: relative(root, path),
            // NULs stripped so a planted NUL can't hide a script from the linter.
            content: readFileSync(path, "utf8").replaceAll("\0", ""),
            isExecutable: (stat.mode & 0o111) !== 0 && !path.endsWith(".md"),
          },
        ]);
        read++;
        const keep = (f: SafetyFinding) => !isDependency || (f.rule === "hidden-code" && f.severity === "critical");
        critical.push(...result.critical.filter(keep));
        warnings.push(...result.warnings.filter(keep));
      } catch {
        skipped++;
      }
    }
  };
  walk(root, false);
  // Last, so a large dependency folder cannot use up the limit before the skill's own files.
  for (const dir of dependencyDirs) walk(dir, true);

  return { files_read: read, files_skipped: skipped, findings: [...critical, ...warnings] };
}

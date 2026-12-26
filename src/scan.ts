// Local, read-only look at the files of an installed skill: the same pattern
// linter install_skill runs before installing, applied to what is already there.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { lintFiles, type FileToLint, type SafetyFinding } from "./safety.js";

const MAX_FILES = 500;
const MAX_FILE_BYTES = 1024 * 1024;
const SKIP_DIRS = new Set([".git", "node_modules", "__pycache__", ".venv"]);

export interface SkillScan {
  files_read: number;
  /** Files and folders left out: too large, unreadable, a symlink, a dependency folder, or past the file limit. */
  files_skipped: number;
  findings: SafetyFinding[];
}

export function scanSkillDir(root: string): SkillScan {
  const files: FileToLint[] = [];
  let skipped = 0;

  const walk = (dir: string): void => {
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
        walk(path);
        continue;
      }
      if (!entry.isFile() || files.length >= MAX_FILES) {
        skipped++;
        continue;
      }
      try {
        const stat = statSync(path);
        if (stat.size > MAX_FILE_BYTES) {
          skipped++;
          continue;
        }
        files.push({
          path: relative(root, path),
          // NULs stripped so a planted NUL can't hide a script from the linter.
          content: readFileSync(path, "utf8").replaceAll("\0", ""),
          isExecutable: (stat.mode & 0o111) !== 0 && !path.endsWith(".md"),
        });
      } catch {
        skipped++;
      }
    }
  };
  walk(root);

  const { critical, warnings } = lintFiles(files);
  return { files_read: files.length, files_skipped: skipped, findings: [...critical, ...warnings] };
}

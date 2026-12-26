import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { load } from "../catalog/cache.js";
import { claudeCodeSkillsDir, installedRecordsDir } from "../paths.js";
import { isInternalSkillId } from "../internal-skills.js";
import type { Entry, InstalledRecord, SkillFile } from "../types.js";
import { checkRequirements, extractRequirements } from "../prerequisites.js";
import { parseFrontmatter, readFrontmatterScalar } from "../adapters/github-skills.js";
import type { SafetyFinding } from "../safety.js";
import { missingReferences, scanSkillDir, type SkillScan } from "../scan.js";

// unmanaged: a skill Omakase did not install (hand-written, copied, another
// installer). Not an issue, and uninstall_skill refuses it without `force`.
// incomplete: SKILL.md points to files that are not in the folder.
export type SkillHealthStatus = "healthy" | "needs_setup" | "incomplete" | "broken" | "unmanaged";

export interface SkillHealth {
  id: string;
  status: SkillHealthStatus;
  skill_dir: string;
  skill_md_exists: boolean;
  /** SKILL.md exists but is zero bytes — Claude Code silently ignores it. */
  skill_md_empty: boolean;
  /** SKILL.md starts with YAML frontmatter containing a non-empty description. */
  skill_md_has_description: boolean;
  receipt_exists: boolean;
  in_catalog: boolean;
  catalog_version?: string;
  installed_version?: string;
  /** The catalog now installs this skill from a different source than the receipt recorded. */
  update_available: boolean;
  requirements?: string[];
  missing_requirements?: string[];
  setup_hints?: string[];
  /** Files SKILL.md points to that are not in the folder. */
  missing_files?: string[];
  warnings?: string[];
  /** Characters this skill adds to the listing Claude reads (0 when Claude can't invoke it itself). */
  listing_chars: number;
  /** Pattern scan of the skill's files. `evidence` is left out: it is untrusted text. */
  scan: Omit<SkillScan, "findings"> & { findings: Omit<SafetyFinding, "evidence">[] };
}

export interface DoctorResult {
  total: number;
  healthy: number;
  needs_setup: number;
  incomplete: number;
  broken: number;
  unmanaged: number;
  issues: number;
  skills: SkillHealth[];
  summary: string;
  note?: string;
}

export const doctorInput = z.object({}).strict();

export const doctorDescription = `Check installed Claude skills for missing or empty SKILL.md files, files SKILL.md points to that are absent (\`missing_files\`), missing prerequisites, and Omakase installs whose files are gone. Skills missing a YAML frontmatter description receive a warning, and skills Omakase did not install are reported as "unmanaged", not as issues.

Also scans the files of every installed skill, including ones Omakase did not install, for risky commands (\`scan.findings\`: credential exfiltration, reverse shells, rm -rf ~, remote code piped to a shell). Matches are patterns: point the user to the file and line, and never call a skill safe because nothing matched.

When to call:
  - The user asks whether their Claude skill installation is healthy, or whether the skills they have are safe.
  - After install, uninstall, or update operations to confirm the filesystem and receipts agree.
  - When troubleshooting skills that do not appear in Claude Code.

Reads:
  - ~/.claude/skills/<id>/SKILL.md
  - ~/.local/share/claude-omakase/installed/<id>.json
  - The current catalog, to report catalog presence and \`update_available\` (the catalog's source for the skill has moved since install, e.g. a new pinned commit; update_skill re-downloads it, with the user's OK).`;

export async function handle(opts: { save?: boolean } = {}): Promise<DoctorResult> {
  const catalog = await load(opts);
  const skillsRoot = claudeCodeSkillsDir();
  const receiptsRoot = installedRecordsDir();
  const skillIds = readSkillIds(skillsRoot);
  const receipts = readReceipts(receiptsRoot);
  const ids = new Set(
    [...skillIds, ...receipts.keys()].filter((id) => !isInternalSkillId(id))
  );
  const catalogById = new Map(catalog.entries.map((entry) => [entry.id, entry]));

  // A directory with neither SKILL.md nor a receipt is not a skill at all (e.g.
  // Claude's own "synced" container): skip it instead of calling it broken.
  const isSkillish = (id: string) =>
    receipts.has(id) || existsSync(join(skillsRoot, id, "SKILL.md"));

  const skills = [...ids].filter(isSkillish).sort().map((id): SkillHealth => {
    const skillDir = join(skillsRoot, id);
    const catalogEntry = catalogById.get(id);
    const skillMdPath = join(skillDir, "SKILL.md");
    const skillMdExists = existsSync(skillMdPath);

    const skillMdEmpty = skillMdExists && skillMdSize(skillMdPath) === 0;

    let skillMdContent = "";
    if (skillMdExists && !skillMdEmpty) {
      try {
        skillMdContent = readFileSync(skillMdPath, "utf8");
      } catch {
        // Ignore read failure
      }
    }
    const reqs = extractRequirements(catalogEntry, skillMdContent);
    const reqStatus = checkRequirements(reqs);
    const skillMdHasDescription =
      skillMdExists &&
      !skillMdEmpty &&
      Boolean(readFrontmatterScalar(parseFrontmatter(skillMdContent), "description"));
    const receiptExists = existsSync(join(receiptsRoot, `${id}.json`));
    const isBroken = !skillMdExists || skillMdEmpty;
    const missingFiles = missingReferences(skillMdContent, (p) => existsSync(join(skillDir, p)));
    const warnings = [
      ...(skillMdExists && !skillMdEmpty && !skillMdHasDescription
        ? ["SKILL.md is missing a YAML frontmatter description; Claude may not know when to trigger this skill."]
        : []),
      ...(missingFiles.length > 0
        ? [`SKILL.md points to ${missingFiles.length} files that are not in the skill's folder, so parts of it may not work.`]
        : []),
    ];
    const status: SkillHealthStatus = isBroken
      ? "broken"
      : !receiptExists
        ? "unmanaged"
        : !reqStatus.satisfied
          ? "needs_setup"
          : missingFiles.length > 0
            ? "incomplete"
            : "healthy";

    return {
      id,
      status,
      skill_dir: skillDir,
      skill_md_exists: skillMdExists,
      skill_md_empty: skillMdEmpty,
      skill_md_has_description: skillMdHasDescription,
      receipt_exists: receiptExists,
      in_catalog: catalogEntry !== undefined,
      catalog_version: catalogEntry?.version,
      installed_version: receipts.get(id)?.source_version,
      update_available: hasNewerSource(receipts.get(id), catalogEntry),
      ...(reqs.length > 0 ? { requirements: reqs } : {}),
      ...(!reqStatus.satisfied ? { missing_requirements: reqStatus.missing } : {}),
      ...(reqStatus.setupHints.length > 0 ? { setup_hints: reqStatus.setupHints } : {}),
      ...(missingFiles.length > 0 ? { missing_files: missingFiles } : {}),
      ...(warnings.length > 0 ? { warnings } : {}),
      listing_chars: listingChars(id, skillMdContent),
      scan: scan(skillDir),
    };
  });
  const healthy = skills.filter((skill) => skill.status === "healthy").length;
  const needsSetup = skills.filter((skill) => skill.status === "needs_setup").length;
  const broken = skills.filter((skill) => skill.status === "broken").length;
  const unmanaged = skills.filter((skill) => skill.status === "unmanaged").length;
  const incomplete = skills.filter((skill) => skill.status === "incomplete").length;
  const issues = broken + needsSetup + incomplete;
  const updates = skills.filter((skill) => skill.update_available).length;
  const hasMissingEnv = skills.some((skill) =>
    (skill.missing_requirements ?? []).some((m) => m.startsWith("Environment variable"))
  );

  return {
    total: skills.length,
    healthy,
    needs_setup: needsSetup,
    incomplete,
    broken,
    unmanaged,
    issues,
    skills,
    summary: `${skills.length} skill${skills.length === 1 ? "" : "s"} checked. ${healthy} healthy. ${needsSetup} need setup. ${incomplete} with missing files. ${broken} broken. ${unmanaged} your own or from elsewhere.${updates > 0 ? ` ${updates} with a newer source in the catalog.` : ""}`,
    ...(hasMissingEnv
      ? {
          note: "Environment variables are checked against the MCP server process; values defined only in a project .env or interactive shell may not be visible here.",
        }
      : {}),
  };
}

// Catalog entries carry no `version` (no adapter emits one), so the update
// signal is the install source itself: a moved commit pin or a relocated file.
// shortcut: an entry that tracks a branch (.../main/...) keeps its URL when the
// upstream file changes, so that drift is invisible here; record a content hash
// in the receipt if it ever needs detecting.
function hasNewerSource(receipt: InstalledRecord | null | undefined, entry: Entry | undefined): boolean {
  if (!receipt || !entry) return false;
  if (entry.version && receipt.source_version && entry.version !== receipt.source_version) return true;
  const installed = receipt.entry_snapshot?.install?.skill_files;
  if (!Array.isArray(installed)) return false;
  const key = (files: SkillFile[] = []) => JSON.stringify(files.map((f) => [f?.source, f?.target]));
  return key(installed) !== key(entry.install.skill_files);
}

// Claude Code caps description + when_to_use at 1,536 characters per skill.
const LISTING_CAP = 1536;

function listingChars(id: string, skillMd: string): number {
  if (!skillMd) return 0;
  const fm = parseFrontmatter(skillMd);
  if (readFrontmatterScalar(fm, "disable-model-invocation") === "true") return 0;
  const text = ["description", "when_to_use"].map((k) => readFrontmatterScalar(fm, k) ?? "").join(" ").trim();
  return id.length + Math.min(LISTING_CAP, text.length);
}

function scan(skillDir: string): SkillHealth["scan"] {
  if (!existsSync(skillDir)) return { files_read: 0, files_skipped: 0, findings: [] };
  const { findings, ...counts } = scanSkillDir(skillDir);
  return {
    ...counts,
    findings: findings.map(({ rule, severity, file, line, message }) => ({ rule, severity, file, line, message })),
  };
}

// statSync can race against a concurrent uninstall (exists check passed, file
// gone by stat) — treat that as size 0 rather than crashing the health check.
function skillMdSize(path: string): number {
  try {
    return statSync(path).size;
  } catch {
    return 0;
  }
}

function isDirOrSymlinkDir(root: string, entry: { name: string; isDirectory(): boolean; isSymbolicLink(): boolean }): boolean {
  if (entry.isDirectory()) return true;
  if (!entry.isSymbolicLink()) return false;
  try {
    return statSync(join(root, entry.name)).isDirectory();
  } catch {
    return false;
  }
}

function readSkillIds(root: string): Set<string> {
  if (!existsSync(root)) return new Set();
  return new Set(
    readdirSync(root, { withFileTypes: true })
      .filter((entry) => isDirOrSymlinkDir(root, entry))
      .map((entry) => entry.name)
      .filter((id) => !id.startsWith("."))
      .filter((id) => !isInternalSkillId(id))
  );
}

function readReceipts(root: string): Map<string, InstalledRecord | null> {
  const receipts = new Map<string, InstalledRecord | null>();
  if (!existsSync(root)) return receipts;

  for (const file of readdirSync(root)) {
    if (!file.endsWith(".json")) continue;
    const id = file.slice(0, -".json".length);
    if (isInternalSkillId(id)) continue;
    try {
      receipts.set(id, JSON.parse(readFileSync(join(root, file), "utf8")) as InstalledRecord);
    } catch {
      receipts.set(id, null);
    }
  }

  return receipts;
}

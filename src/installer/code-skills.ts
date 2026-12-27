// Install claude_code_skill (and, for now, claude_skill) entries by
// writing files into ~/.claude/skills/<id>/. Claude Code watches that folder, so
// a new skill shows up in the current session.

import { createHash, randomUUID } from "node:crypto";
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, symlinkSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { claudeCodeSkillsDir, omakaseStateDir } from "../paths.js";
import type { Entry, SkillFile } from "../types.js";
import { lintFiles, type FileToLint, type SafetyFinding } from "../safety.js";
import { missingReferences } from "../scan.js";

// Bound each skill-file download so a slow or hostile source can't hang the
// install or exhaust memory.
const DOWNLOAD_TIMEOUT_MS = 30_000;
const MAX_SKILL_FILE_BYTES = 5 * 1024 * 1024; // 5 MiB per file
// Bounds for mirroring a whole skill directory (see resolveSkillFiles).
const MAX_DIR_FILES = 1000; // popular skills ship up to ~230 small files; MAX_DIR_BYTES is the real bound
const PARALLEL_DOWNLOADS = 8;
const MAX_DIR_BYTES = 10 * 1024 * 1024;
const LIST_TIMEOUT_MS = 15_000;
const ARCHIVE_TIMEOUT_MS = 60_000;
const MAX_ARCHIVE_BYTES = 500 * 1024 * 1024; // unpacked, read as a stream and never stored

const RAW_SKILL_MD =
  /^https:\/\/raw\.githubusercontent\.com\/([^/]+)\/([^/]+)\/([^/]+)\/(.+)\/SKILL\.md$/;
const RAW_PREFIX = /^(https:\/\/raw\.githubusercontent\.com\/([^/]+)\/([^/]+)\/)([^/]+)\//;
const COMMIT = /^[0-9a-f]{40}$/;

export interface ResolvedFiles {
  files: SkillFile[];
  /** Targets git marks executable (mode 100755). */
  executable: Set<string>;
  /** The commit every file comes from. Missing when the source is not GitHub or did not say. */
  commit?: string;
  /** Set when the skill could NOT be mirrored completely — surface it to the user. */
  warning?: string;
  /** Only SKILL.md could be resolved although the skill may have more files. */
  incomplete?: { why: string; retry: string };
  /** The listing worked but is a whole project; SKILL.md may well stand on its own. */
  tooLarge?: boolean;
}

interface TreeNode {
  path?: unknown;
  mode?: unknown;
  type?: unknown;
  size?: unknown;
}

// A skill is a DIRECTORY: SKILL.md routinely points at scripts/, references/,
// templates next to it. Federated catalog entries only know the SKILL.md URL, so
// installing just that file delivered a skill whose instructions reference files
// that aren't there (about two in three sampled skills had siblings).
//
// For such an entry we list the skill's directory at install time — ONE call to
// the GitHub git-trees API, which works unauthenticated — and mirror every file
// in it, all from the one commit the branch pointed at when we started. Doing this at install rather than at catalog build keeps catalog.json
// small (it is parsed on every prompt by the hooks) and always matches upstream.
//
// Deliberately NOT expanded:
//   - verified entries: a human audited exactly the files listed; we never
//     silently install more than what was audited;
//   - entries that already list several files, or whose source isn't a GitHub
//     raw SKILL.md inside a subdirectory. A SKILL.md at the repo root would mean
//     mirroring the whole repository.
// Nothing downloaded is executed by Omakase. When the files can't be listed the
// install fails with nothing left behind, unless the user chose a partial one.
export function willMirrorDirectory(entry: Entry): boolean {
  const declared = entry.install.skill_files ?? [];
  const only = declared.length === 1 ? declared[0] : undefined;
  return !entry.verified && Boolean(only && only.target === "SKILL.md" && RAW_SKILL_MD.test(only.source));
}

/** Who owns the GitHub folder a skill is installed from, and its address. */
export function githubFolder(entry: Entry): { owner: string; url: string } | undefined {
  const m = RAW_SKILL_MD.exec(entry.install.skill_files?.[0]?.source ?? "");
  if (!m) return undefined;
  const [, owner, repo, ref, dir] = m as unknown as [string, string, string, string, string];
  return { owner, url: `https://github.com/${owner}/${repo}/tree/${encodePath(decodePath(ref))}/${encodePath(decodePath(dir))}` };
}

/**
 * The commit a branch or tag points at, asked the way `git ls-remote` does (git protocol v2),
 * which does not count against the 60 API calls an hour. The trees API can't tell: its `sha` is
 * the folder's, and raw.githubusercontent.com serves files by commit only.
 */
async function resolveCommit(owner: string, repo: string, ref: string): Promise<string | undefined> {
  if (COMMIT.test(ref)) return ref;
  const names = ref === "HEAD" ? ["HEAD"] : [`refs/heads/${ref}`, `refs/tags/${ref}`];
  const packet = (s: string) => (Buffer.byteLength(s) + 4).toString(16).padStart(4, "0") + s;
  try {
    const res = await fetch(`https://github.com/${owner}/${repo}.git/git-upload-pack`, {
      method: "POST",
      signal: AbortSignal.timeout(LIST_TIMEOUT_MS),
      headers: { "Git-Protocol": "version=2", "Content-Type": "application/x-git-upload-pack-request", "User-Agent": "claude-omakase" },
      body: `${packet("command=ls-refs\n")}0001${packet("peel\n")}${names.map((n) => packet(`ref-prefix ${n}\n`)).join("")}0000`,
    });
    if (!res.ok) return undefined;
    // Each line: 4 characters of length, "<sha> <name>", and for an annotated tag " peeled:<commit>".
    const refs = (await res.text()).split("\n").map((line) => line.slice(4).split(" "));
    const hit = names.map((n) => refs.find(([, name]) => name === n)).find(Boolean);
    const sha = hit?.[2]?.replace("peeled:", "") ?? hit?.[0];
    return sha && COMMIT.test(sha) ? sha : undefined;
  } catch {
    return undefined;
  }
}

const atCommit = (files: SkillFile[], commit: string | undefined): SkillFile[] =>
  commit ? files.map((f) => ({ ...f, source: f.source.replace(RAW_PREFIX, `$1${commit}/`) })) : files;

/** Files installed exactly as declared, from one commit when they all come from one GitHub repo. */
async function resolveDeclared(declared: SkillFile[]): Promise<ResolvedFiles> {
  const [, prefix, owner, repo, ref] = RAW_PREFIX.exec(declared[0]?.source ?? "") ?? [];
  const commit =
    owner && repo && ref && declared.every((f) => f.source.startsWith(`${prefix}${ref}/`))
      ? await resolveCommit(owner, repo, decodePath(ref))
      : undefined;
  return { files: atCommit(declared, commit), executable: new Set(), ...(commit ? { commit } : {}) };
}

// The last folder listing. A commit never changes, so installing the update the user just looked at needs no second API call.
let lastListing: { key: string; tree: TreeNode[] } | undefined;

export async function resolveSkillFiles(entry: Entry): Promise<ResolvedFiles> {
  const declared = entry.install.skill_files ?? [];
  const only = declared.length === 1 ? declared[0] : undefined;
  const m = only && only.target === "SKILL.md" ? RAW_SKILL_MD.exec(only.source) : null;
  if (entry.verified || !m) return resolveDeclared(declared);

  const [, owner, repo, rawRef, rawDir] = m as unknown as [string, string, string, string, string];
  // Some catalog URLs are already percent-encoded ("Evidence%20Insight"); encoding them again is a 404.
  const ref = decodePath(rawRef);
  const dir = decodePath(rawDir);
  const source = githubFolder(entry)!.url;
  let commit = await resolveCommit(owner, repo, ref);
  const fallback = (why: string, retry = "Try again later"): ResolvedFiles => ({
    files: atCommit(declared, commit),
    executable: new Set(),
    ...(commit ? { commit } : {}),
    incomplete: { why, retry },
    warning: `${why}; installed SKILL.md only — files it references may be missing. Source: ${source}`,
  });

  let tree: TreeNode[];
  let retry: string | undefined;
  const key = `${owner}/${repo}/${commit}/${dir}`;
  try {
    if (!commit) throw new Error("its current version is unknown");
    if (lastListing?.key === key) tree = lastListing.tree;
    else {
      const headers: Record<string, string> = {
        Accept: "application/vnd.github+json",
        "User-Agent": "claude-omakase",
      };
      const token = process.env["GITHUB_TOKEN"] ?? process.env["GH_TOKEN"];
      if (token) headers["Authorization"] = `Bearer ${token}`;
      const res = await fetch(
        `https://api.github.com/repos/${owner}/${repo}/git/trees/${encodeURIComponent(`${commit}:${dir}`)}?recursive=1`,
        { signal: AbortSignal.timeout(LIST_TIMEOUT_MS), headers }
      );
      const reset = Number(res.headers.get("x-ratelimit-reset"));
      if (!res.ok && reset > 0) {
        const at = new Date(reset * 1000);
        retry = `Try again after ${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = (await res.json()) as { tree?: unknown; truncated?: unknown };
      if (!Array.isArray(body.tree) || body.truncated === true) throw new Error("the list is cut off");
      tree = body.tree as TreeNode[];
      lastListing = { key, tree };
    }
  } catch (e) {
    // Without a token GitHub allows 60 listings an hour, shared by everyone behind the same
    // address. The repo archive has no such limit, so read the file names from there instead.
    // It also names its commit, for when the branch could not be looked up.
    try {
      const archive = await listFromArchive(owner, repo, commit ?? ref, dir);
      commit ??= archive.commit;
      if (!commit) throw new Error("the archive names no commit", { cause: e });
      tree = archive.nodes;
    } catch {
      return fallback(`could not list the skill's files on GitHub (${(e as Error).message})`, retry);
    }
  }

  const files: SkillFile[] = [];
  const executable = new Set<string>();
  let bytes = 0;
  let unstorable = 0;
  const sizes = new Map<string, number>();
  for (const node of tree) {
    // Regular files only: skip subtrees (their blobs are listed separately),
    // submodules ("commit") and symlinks (mode 120000).
    if (node.type !== "blob" || node.mode === "120000") continue;
    if (typeof node.path !== "string" || !isSafeRelative(node.path)) continue;
    if (process.platform === "win32" && !isWindowsSafe(node.path)) {
      unstorable++;
      continue;
    }
    const size = typeof node.size === "number" ? node.size : 0;
    bytes += size;
    sizes.set(node.path, size);
    files.push({
      source: `https://raw.githubusercontent.com/${owner}/${repo}/${encodePath(`${commit}/${dir}/${node.path}`)}`,
      target: node.path,
    });
    if (node.mode === "100755") executable.add(node.path);
  }
  if (!files.some((f) => f.target === "SKILL.md")) return fallback("the listing had no SKILL.md");
  if (files.length > MAX_DIR_FILES) {
    return {
      ...fallback(`the skill's directory is too large to mirror (${files.length} files, ${Math.round(bytes / 1024)} KiB)`, `Get it from ${source}`),
      tooLarge: true,
    };
  }
  // Over the size limit: leave out the biggest files (sample images, videos) and keep the rest.
  const bySize = [...files].sort((a, b) => (sizes.get(a.target) ?? 0) - (sizes.get(b.target) ?? 0));
  const tooBig = new Set<string>();
  for (let f = bySize.pop(); f && ((sizes.get(f.target) ?? 0) > MAX_SKILL_FILE_BYTES || bytes > MAX_DIR_BYTES); f = bySize.pop()) {
    tooBig.add(f.target);
    bytes -= sizes.get(f.target) ?? 0;
  }
  if (tooBig.has("SKILL.md")) return fallback("the skill's SKILL.md is too large");
  const notes = [
    tooBig.size > 0
      ? `${tooBig.size} large file(s) were left out (${[...tooBig].slice(0, 3).join(", ")}${tooBig.size > 3 ? ", …" : ""}); get them from ${source} if the skill needs them`
      : "",
    unstorable > 0 ? `${unstorable} file(s) were left out because Windows does not allow their names` : "",
  ].filter(Boolean);
  return {
    files: files.filter((f) => !tooBig.has(f.target)),
    executable,
    commit,
    ...(notes.length > 0 ? { warning: notes.join("; ") } : {}),
  };
}

/** The files under `dir` and the commit, read from the headers of the repo's tar.gz archive. */
async function listFromArchive(owner: string, repo: string, ref: string, dir: string): Promise<{ nodes: TreeNode[]; commit?: string }> {
  const res = await fetch(`https://codeload.github.com/${owner}/${repo}/tar.gz/${encodePath(ref)}`, {
    signal: AbortSignal.timeout(ARCHIVE_TIMEOUT_MS),
  });
  if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
  const nodes: TreeNode[] = [];
  let buf = Buffer.alloc(0);
  let skip = 0; // rest of a file body
  let total = 0;
  let longPath: string | undefined;
  let commit: string | undefined;
  for await (const chunk of res.body.pipeThrough(new DecompressionStream("gzip"))) {
    total += chunk.byteLength;
    if (total > MAX_ARCHIVE_BYTES) throw new Error("the repository is too large");
    if (skip >= chunk.byteLength) {
      skip -= chunk.byteLength;
      continue;
    }
    buf = Buffer.concat([buf, chunk.subarray(skip)]);
    skip = 0;
    while (buf.length >= 512) {
      const text = (from: number, to: number) => buf.toString("utf8", from, to).replace(/\0[^]*$/, "");
      const size = parseInt(text(124, 136), 8) || 0;
      const end = 512 + Math.ceil(size / 512) * 512;
      const type = text(156, 157);
      if (type === "x" || type === "g") {
        // Paths over 100 characters come in an extra record before the file; the first record of all names the commit.
        if (size > 1024 * 1024) throw new Error("unreadable archive");
        if (buf.length < end) break;
        if (type === "g") commit ??= / comment=([0-9a-f]{40})\n/.exec(buf.toString("utf8", 512, 512 + size))?.[1];
        else longPath = / path=([^\n]*)\n/.exec(buf.toString("utf8", 512, 512 + size))?.[1];
      } else {
        const prefix = text(345, 500);
        // The first folder is the archive's own ("skills-HEAD/").
        const path = (longPath ?? (prefix ? `${prefix}/${text(0, 100)}` : text(0, 100))).replace(/^[^/]*\//, "");
        longPath = undefined;
        if ((type === "0" || type === "") && path.startsWith(`${dir}/`)) {
          const mode = parseInt(text(100, 108), 8) & 0o100 ? "100755" : "100644";
          nodes.push({ path: path.slice(dir.length + 1), type: "blob", mode, size });
        }
      }
      skip = Math.max(0, end - buf.length);
      buf = buf.subarray(end);
    }
  }
  return { nodes, ...(commit ? { commit } : {}) };
}

function encodePath(p: string): string {
  return p.split("/").map(encodeURIComponent).join("/");
}

function decodePath(p: string): string {
  try {
    return decodeURIComponent(p);
  } catch {
    return p; // a literal "%"
  }
}

export interface InstallResult {
  skillDir: string;
  files: number;
  /** sha256 per installed file; goes in the receipt so a later update can see the user's edits. */
  hashes: Record<string, string>;
  /** The commit the files came from, when known; goes in the receipt. */
  commit?: string;
  /** `review` said no: nothing was replaced. */
  held?: true;
  /** The installed folder already had exactly these files, so it was left alone. */
  unchanged?: boolean;
  /** Copy of the folder that was replaced, when it was not exactly what Omakase installed. */
  backupDir?: string;
  warning?: string;
}

export interface InstallOptions {
  force?: boolean;
  /** For update_skill: errors speak of an update and offer no partial install. */
  update?: boolean;
  /** Install SKILL.md alone when the other files can't be had. Only when the user chose that. */
  partial?: boolean;
  /**
   * Hashes from the install receipt. A folder being replaced that does not match them
   * (edited, or never Omakase's) is copied to the backup folder first.
   */
  knownHashes?: Record<string, string>;
  /** Looks at the downloaded and checked files before anything is replaced; false stops there. */
  review?: (hashes: Record<string, string>, files: FileToLint[], warnings: SafetyFinding[]) => boolean;
}

export async function install(
  entry: Entry,
  options: InstallOptions = {}
): Promise<InstallResult> {
  try {
    return await installFiles(entry, options);
  } catch (e) {
    throw plainFsError(e);
  }
}

async function installFiles(
  entry: Entry,
  options: InstallOptions
): Promise<InstallResult> {
  assertSafeId(entry.id);
  const root = claudeCodeSkillsDir();
  const dest = join(root, entry.id);
  if (pathExists(dest) && !options.force) throw alreadyExists(entry.id, dest);
  mkdirSync(root, { recursive: true });
  removeStaleStages(root);
  const stage = mkdtempSync(join(root, `.tmp-${safeTempPrefix(entry.id)}-`));
  const commit = (hashes: Record<string, string>): { backupDir?: string; unchanged?: boolean } => {
    if (!options.force) {
      // Checked again: another install of the same skill may have finished meanwhile.
      if (pathExists(dest)) throw alreadyExists(entry.id, dest);
      commitStage(stage, dest, false);
      return {};
    }
    // Same files already there: keep the folder, with the node_modules or .venv the skill set up in it.
    if (
      pathExists(dest) &&
      localChanges(dest, hashes)?.length === 0 &&
      Object.keys(hashes).every((f) => existsSync(join(dest, f)))
    ) {
      rmSync(stage, { recursive: true, force: true });
      return { unchanged: true };
    }
    const backupDir =
      pathExists(dest) && localChanges(dest, options.knownHashes)?.length !== 0 ? backupSkill(entry.id) : undefined;
    commitStage(stage, dest, true);
    return backupDir ? { backupDir } : {};
  };

  try {
    if (!entry.install.skill_files || entry.install.skill_files.length === 0) {
      // Adapter didn't ship file URLs. Write a minimal SKILL.md stub so the
      // user knows where the skill landed and can replace it.
      const stub = `---
name: ${entry.id}
description: ${entry.description}
---

# ${entry.name}

This skill was registered by Claude Omakase but the catalog entry did not
include explicit \`install.skill_files\`. Replace this file with the real
SKILL.md content from the upstream source:

  ${entry.homepage ?? "(no homepage on record)"}

— source adapter: ${entry.source.adapter}
`;
      await writeFile(join(stage, "SKILL.md"), stub, "utf8");
      const hashes = { "SKILL.md": sha256(stub) };
      return { skillDir: dest, files: 1, hashes, ...commit(hashes) };
    }

    const { files, executable, commit: sha, warning: initialWarning, incomplete, tooLarge } = await resolveSkillFiles(entry);
    if (incomplete && existsSync(dest) && readdirSync(dest).some((f) => f !== "SKILL.md" && !GENERATED.has(f))) {
      throw notComplete(entry, incomplete, true);
    }
    if (incomplete && !tooLarge && !options.partial) throw notComplete(entry, incomplete, options.update);
    const hashes: Record<string, string> = {};
    const downloadedForLint: FileToLint[] = [];
    let downloadedTotalBytes = 0;

    for (const file of files) {
      if (!isSafeRelative(file.target)) {
        throw new Error(`unsafe skill target path: ${file.target}`);
      }
      if (!file.source.startsWith("https://")) {
        throw new Error(`skill source must be https://: ${file.source}`);
      }
    }
    const save = async (file: SkillFile): Promise<void> => {
      const target = join(stage, file.target);
      mkdirSync(dirname(target), { recursive: true });
      const buf = await downloadCapped(file.source);
      downloadedTotalBytes += buf.byteLength;
      if (downloadedTotalBytes > MAX_DIR_BYTES) {
        throw new Error(`skill download too large (> ${MAX_DIR_BYTES} bytes total): ${file.source}`);
      }
      if (file.target === "SKILL.md" && /^\s*(?:<!doctype html|<html)/i.test(buf.toString("utf8", 0, 200))) {
        throw new Error(`Got a web page instead of the skill from ${file.source}. A Wi-Fi login page or company proxy may be in the way. Nothing was changed.`);
      }
      await writeFile(target, buf);
      hashes[file.target] = sha256(buf);
      const isExec = executable.has(file.target);
      if (isExec) chmodSync(target, 0o755);

      // Lint EVERY file (up to MAX_SKILL_FILE_BYTES), NULs stripped: skipping
      // "binary-looking" files let one \0 byte in a script hide curl|sh from
      // the linter. Real binaries just produce no matches.
      downloadedForLint.push({
        path: file.target,
        content: buf.toString("utf8").replace(/\0/g, ""),
        isExecutable: isExec,
      });
    };
    for (let i = 0; i < files.length; i += PARALLEL_DOWNLOADS) {
      // allSettled: a failed batch must finish writing before the stage is removed.
      const batch = await Promise.allSettled(files.slice(i, i + PARALLEL_DOWNLOADS).map(save));
      const failed = batch.find((r) => r.status === "rejected");
      if (failed) throw failed.reason;
    }

    // Safety guardrail check
    const safetyResult = lintFiles(downloadedForLint);
    if (!safetyResult.safe) {
      const msgs = safetyResult.critical.map((c) => `${c.rule} (${c.file}:${c.line ?? 0}): ${c.message}`).join("; ");
      throw new Error(`Security guardrail rejected skill: ${msgs}`);
    }

    const skillMd = downloadedForLint.find((f) => f.path === "SKILL.md")?.content ?? "";
    const absent = missingReferences(skillMd, (p) => hashes[p] !== undefined);
    if (incomplete && absent.length > 0 && !options.partial) throw notComplete(entry, incomplete, options.update);
    const warningParts = [
      initialWarning,
      absent.length > 0 && !incomplete
        ? `This skill may not work fully: its SKILL.md points to ${absent.length} files that were not installed (${absent.slice(0, 3).join(", ")}${absent.length > 3 ? ", …" : ""})`
        : undefined,
      ...new Set(safetyResult.warnings.map((w) => `Safety note (${w.file}): ${w.message}`)),
    ].filter(Boolean);
    const combinedWarning = warningParts.length > 0 ? warningParts.join("; ") : undefined;

    const result = {
      skillDir: dest,
      files: files.length,
      hashes,
      ...(sha ? { commit: sha } : {}),
      ...(combinedWarning ? { warning: combinedWarning } : {}),
    };
    if (options.review && !options.review(hashes, downloadedForLint, safetyResult.warnings)) {
      rmSync(stage, { recursive: true, force: true });
      return { ...result, held: true };
    }
    return { ...result, ...commit(hashes) };
  } catch (e) {
    rmSync(stage, { recursive: true, force: true });
    throw e;
  }
}

function notComplete(entry: Entry, { why, retry }: { why: string; retry: string }, replacing = false): Error {
  return new Error(
    replacing
      ? `"${entry.name}" was not updated, because some of its files would be missing: ${why}. ${retry}. Your installed copy was not changed.`
      : `"${entry.name}" was not installed, because some of its files would be missing: ${why}. ${retry}. Or, only if the user agrees to a skill that may not work fully, install just its SKILL.md (partial: true).`
  );
}

function alreadyExists(id: string, dest: string): Error {
  return new Error(`skill "${id}" already exists at ${dest}; pass force: true to replace it`);
}

// existsSync follows links, so it says "no" for a dangling one that still blocks the rename.
function pathExists(path: string): boolean {
  return lstatSync(path, { throwIfNoEntry: false }) !== undefined;
}

export function sha256(data: Buffer | string): string {
  return createHash("sha256").update(data).digest("hex");
}

// Left behind by running a skill, not edits by the user.
const GENERATED = new Set(["__pycache__", "node_modules", ".venv", ".DS_Store", "Thumbs.db"]);

/**
 * Files in an installed skill the user changed or added since install. Undefined
 * when that can't be known: receipts from 0.10 and older carry no hashes.
 */
export function localChanges(skillDir: string, hashes: Record<string, string> | undefined): string[] | undefined {
  if (!hashes) return undefined;
  if (lstatSync(skillDir, { throwIfNoEntry: false })?.isSymbolicLink()) return ["(the folder is now a link)"];
  const changed: string[] = [];
  const walk = (rel: string): void => {
    for (const e of readdirSync(join(skillDir, rel), { withFileTypes: true })) {
      const path = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!GENERATED.has(e.name) || Object.keys(hashes).some((k) => k.startsWith(`${path}/`))) walk(path);
      } else if (hashes[path] === undefined) {
        if (!GENERATED.has(e.name) && !e.name.endsWith(".pyc")) changed.push(path);
      } else if (!e.isFile() || sha256(readFileSync(join(skillDir, path))) !== hashes[path]) {
        changed.push(path);
      }
    }
  };
  if (existsSync(skillDir)) walk("");
  return changed.sort();
}

/**
 * Copy a skill folder out of the skills root (where Claude would load the copy as
 * a second skill) and return where it went.
 * shortcut: backups are never pruned; add a limit if people report disk use.
 */
export function backupSkill(id: string): string {
  assertSafeId(id);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const to = join(omakaseStateDir(), "backups", `${id}-${stamp}-${randomUUID().slice(0, 4)}`);
  mkdirSync(dirname(to), { recursive: true });
  const from = join(claudeCodeSkillsDir(), id);
  cpSync(from, to, { recursive: true, verbatimSymlinks: true });
  keepLinksWorking(from, to, realpathSync(dirname(from)) + sep + basename(from));
  return to;
}

// The original folder goes away: links within the skill must point into the copy, all others
// keep pointing where they did.
function keepLinksWorking(from: string, to: string, root: string): void {
  const stat = lstatSync(from);
  if (stat.isDirectory()) {
    for (const name of readdirSync(from)) keepLinksWorking(join(from, name), join(to, name), root);
  } else if (stat.isSymbolicLink()) {
    const text = readlinkSync(from);
    const dir = realpathSync(dirname(from));
    const target = resolve(dir, text);
    const next = target.startsWith(root + sep) ? relative(dir, target) : target;
    if (next === text) return;
    rmSync(to);
    symlinkSync(next, to);
  }
}

// A killed install leaves its staging folder, which Claude could load half-finished.
function removeStaleStages(root: string): void {
  for (const name of readdirSync(root)) {
    if (!/^\.tmp-.+-[A-Za-z0-9]{6}$/.test(name)) continue;
    const path = join(root, name);
    try {
      if (Date.now() - statSync(path).mtimeMs > 60 * 60 * 1000) rmSync(path, { recursive: true, force: true });
    } catch {
      // another install is cleaning up; not ours to fail on
    }
  }
}

/** Replace a raw file-system error with something a person can act on. */
export function plainFsError(e: unknown): Error {
  const { code, path } = e as NodeJS.ErrnoException;
  const where = path ? dirname(path) : "the skills folder";
  if (code === "EACCES" || code === "EPERM" || code === "EROFS") {
    return new Error(`No permission to change files in ${where}. Check that your account owns that folder and that no other program has it open, then try again.`, { cause: e });
  }
  if (code === "ENOSPC") return new Error("The disk is full. Free some space and try again.", { cause: e });
  if (code === "ENOTEMPTY" || code === "EEXIST" || code === "ENOENT") {
    return new Error(`Something else changed ${where} at the same time. Try again. (${code})`, { cause: e });
  }
  return e instanceof Error ? e : new Error(String(e));
}

// Download a skill file with a hard timeout and a size cap, so a hung endpoint
// can't stall the install and a hostile/huge body can't exhaust memory. Reads the
// body incrementally and aborts the moment it exceeds the cap.
async function downloadCapped(url: string, maxBytes = MAX_SKILL_FILE_BYTES): Promise<Buffer> {
  try {
    return await downloadOnce(url, maxBytes);
  } catch (e) {
    const err = e as Error & { status?: number };
    if (err.name === "TimeoutError") {
      throw new Error(`The download took too long: ${url}. Check your internet connection and try again.`, { cause: e });
    }
    if (err.name === "TypeError") {
      throw new Error(`Could not reach ${new URL(url).host}. Check your internet connection and try again.`, { cause: e });
    }
    if (err.status === 404) {
      throw new Error(`${err.message}. The author moved or deleted this skill's file; look for another skill.`);
    }
    if (err.status !== undefined) {
      throw new Error(`${err.message}. The site is busy or limiting downloads; try again in a few minutes.`);
    }
    throw e;
  }
}

async function downloadOnce(url: string, maxBytes: number): Promise<Buffer> {
  const get = () => fetch(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
  let res = await get();
  if (res.status === 429 || res.status >= 500) {
    // GitHub answers a burst of downloads with the odd 429; one retry clears most.
    await new Promise((r) => setTimeout(r, 1000));
    res = await get();
  }
  if (!res.ok) {
    throw Object.assign(new Error(`fetch ${url} failed: ${res.status}`), { status: res.status });
  }
  const declared = Number(res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new Error(`skill file too large (${declared} bytes > ${maxBytes}): ${url}`);
  }
  if (!res.body) {
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.byteLength > maxBytes) {
      throw new Error(`skill file too large (> ${maxBytes} bytes): ${url}`);
    }
    return buf;
  }
  const chunks: Buffer[] = [];
  let total = 0;
  const reader = res.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error(`skill file too large (> ${maxBytes} bytes): ${url}`);
      }
      chunks.push(Buffer.from(value));
    }
  }
  return Buffer.concat(chunks);
}

// A skill id becomes a path segment under ~/.claude/skills/ and is fed to
// mkdir/rm. A scraped or remote-overridden catalog can carry a hostile id, so
// reject anything that could escape the skills root before it reaches the
// filesystem: absolute paths, backslashes, and any empty / "." / ".." path
// segment. The "." case is the dangerous one — join(root, ".") === root, so an
// id of "." would make uninstall_skill delete the ENTIRE skills directory.
// install-skill/update-skill don't validate the id themselves, so this is the
// single choke point.
// True when `id` is safe to use as a path under the skills root. Rejects
// absolute paths, backslashes, and any empty / "." / ".." segment. Exported so
// every destructive entry point (the installer, uninstall_skill, the web UI) shares ONE definition instead of drifting copies — the "." case
// once slipped through a duplicate validator and could delete the whole root.
export function isSafeId(id: string): boolean {
  const segments = id.split("/");
  return (
    id.length > 0 &&
    !id.startsWith("/") &&
    !id.includes("\\") &&
    !segments.some((s) => s === "" || s === "." || s === "..") &&
    (process.platform !== "win32" || isWindowsSafe(id))
  );
}

/** False for names Windows can't store, or reads as a device or drive (con, a:b, "x."). */
export function isWindowsSafe(path: string): boolean {
  return !path
    .split("/")
    .some((s) => /[<>:"|?*\p{Cc}]|[. ]$/u.test(s) || /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(s));
}

export function assertSafeId(id: string): void {
  if (!isSafeId(id)) {
    throw new Error(`unsafe skill id: ${JSON.stringify(id)}`);
  }
}

function isSafeRelative(p: string): boolean {
  return (
    p.length > 0 &&
    !p.startsWith("/") &&
    !p.includes("\\") &&
    !p.split("/").includes("..")
  );
}

function commitStage(stage: string, dest: string, force: boolean): void {
  if (!force || !pathExists(dest)) {
    renameSync(stage, dest);
    return;
  }
  // Force-replace without a destructive window. The previous code did
  // `rmSync(dest); renameSync(stage, dest)`, which deletes the working install
  // BEFORE the new one is in place — if that rename then fails (permissions,
  // EXDEV, a crash in between) the user is left with no skill at all, defeating
  // the staged-install guarantee. Instead, move the old install aside first,
  // swap in the staged copy, then drop the backup; on failure, restore it. The
  // backup is dot-prefixed so the installed-skill listing ignores it.
  const backup = join(dirname(dest), `.bak-${basename(dest)}-${randomUUID()}`);
  renameSync(dest, backup);
  try {
    renameSync(stage, dest);
  } catch (e) {
    renameSync(backup, dest);
    throw e;
  }
  rmSync(backup, { recursive: true, force: true });
}

function safeTempPrefix(id: string): string {
  return id.replace(/[^a-zA-Z0-9._-]/g, "-").slice(0, 40) || "skill";
}


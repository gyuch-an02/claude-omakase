import { accessSync, constants, statSync } from "node:fs";
import { delimiter, join } from "node:path";
import type { Entry } from "./types.js";

export interface RequirementCheck {
  raw: string;
  type: "bin" | "env" | "unknown";
  name: string;
  satisfied: boolean;
  message?: string;
  installHint?: string;
}

export interface RequirementsStatus {
  satisfied: boolean;
  missing: string[];
  missingBins: string[];
  missingEnv: string[];
  setupHints: string[];
  checks: RequirementCheck[];
}

function isExecutableFile(filePath: string): boolean {
  try {
    if (!statSync(filePath).isFile()) return false;
    if (process.platform === "win32") return true;
    accessSync(filePath, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

// Other names the same program goes by.
const SAME_PROGRAM: Record<string, string[]> = {
  python: ["python3", "py"],
  python3: ["python", "py"],
  pip: ["pip3"],
  pip3: ["pip"],
};

// The macOS and Windows installers do not put LibreOffice on the PATH.
const SOFFICE_PATHS = [
  "/Applications/LibreOffice.app/Contents/MacOS/soffice",
  "C:\\Program Files\\LibreOffice\\program\\soffice.exe",
];

/** Check if a program (or its equivalent under another name) is present in system PATH. */
export function isBinaryAvailable(binName: string): boolean {
  if (binName === "soffice" && SOFFICE_PATHS.some(isExecutableFile)) return true;
  return [binName, ...(SAME_PROGRAM[binName] ?? [])].some(isOnPath);
}

function isOnPath(binName: string): boolean {
  if (!binName || typeof binName !== "string") return false;
  if (binName.includes("/") || binName.includes("\\")) {
    return isExecutableFile(binName);
  }

  const pathEnv = process.env["PATH"] || "";
  const dirs = pathEnv.split(delimiter);
  const extensions = process.platform === "win32" ? [".exe", ".cmd", ".bat", ""] : [""];

  for (const dir of dirs) {
    if (!dir) continue;
    for (const ext of extensions) {
      const fullPath = join(dir, binName + ext);
      if (isExecutableFile(fullPath)) return true;
    }
  }
  return false;
}

/** Check if an environment variable is set and non-empty. */
export function isEnvAvailable(envName: string): boolean {
  if (!envName || typeof envName !== "string") return false;
  return Boolean(process.env[envName]?.trim());
}

/** Known standard CLI tools commonly needed by skills. */
const COMMON_TOOLS = new Set([
  "python", "python3", "pip", "pip3", "uv", "node", "npm", "npx", "pnpm", "yarn", "bun", "deno",
  "docker", "docker-compose", "git", "gh", "cargo", "rustc", "go", "terraform", "kubectl",
  "playwright", "ffmpeg", "jq", "curl", "wget", "psql", "sqlite3", "aws", "gcloud", "az",
  "soffice", "pandoc", "pdftoppm", "tesseract",
]);

/**
 * Tools whose lowercase name collides with common English words or short
 * abbreviations in prose (e.g., "Go to the dashboard", "from A to Z").
 * Only extracted from free-form markdown when explicitly code-formatted or
 * clearly referenced as a tool/runtime.
 */
const AMBIGUOUS_PROSE_TOOLS = new Set(["go", "az", "uv", "gh"]);

/** How to get a commonly missing tool: Homebrew name, winget id, apt package, web page. */
const PACKAGES: Record<string, { brew?: string; winget?: string; apt?: string; url: string }> = {
  python3: { brew: "python", winget: "Python.Python.3.13", apt: "python3 python3-pip", url: "https://www.python.org/downloads/" },
  node: { brew: "node", winget: "OpenJS.NodeJS.LTS", url: "https://nodejs.org/" },
  git: { brew: "git", winget: "Git.Git", apt: "git", url: "https://git-scm.com/downloads" },
  soffice: { brew: "--cask libreoffice", winget: "TheDocumentFoundation.LibreOffice", apt: "libreoffice", url: "https://www.libreoffice.org/download/" },
  pandoc: { brew: "pandoc", winget: "JohnMacFarlane.Pandoc", apt: "pandoc", url: "https://pandoc.org/installing.html" },
  pdftoppm: { brew: "poppler", winget: "oschwartz10612.Poppler", apt: "poppler-utils", url: "https://poppler.freedesktop.org/" },
  tesseract: { brew: "tesseract", winget: "UB-Mannheim.TesseractOCR", apt: "tesseract-ocr", url: "https://tesseract-ocr.github.io/" },
  ffmpeg: { brew: "ffmpeg", winget: "Gyan.FFmpeg", apt: "ffmpeg", url: "https://ffmpeg.org/download.html" },
  jq: { brew: "jq", winget: "jqlang.jq", apt: "jq", url: "https://jqlang.org/download/" },
  gh: { brew: "gh", winget: "GitHub.cli", url: "https://cli.github.com/" },
  docker: { brew: "--cask docker", winget: "Docker.DockerDesktop", url: "https://docs.docker.com/get-docker/" },
  "docker-compose": { url: "https://docs.docker.com/compose/install/" },
  uv: { brew: "uv", winget: "astral-sh.uv", url: "https://docs.astral.sh/uv/getting-started/installation/" },
  bun: { brew: "oven-sh/bun/bun", winget: "Oven-sh.Bun", url: "https://bun.sh" },
  deno: { brew: "deno", winget: "DenoLand.Deno", url: "https://deno.com" },
  terraform: { brew: "hashicorp/tap/terraform", winget: "Hashicorp.Terraform", url: "https://developer.hashicorp.com/terraform/install" },
  kubectl: { brew: "kubectl", winget: "Kubernetes.kubectl", url: "https://kubernetes.io/docs/tasks/tools/" },
  go: { brew: "go", winget: "GoLang.Go", url: "https://go.dev/dl/" },
  cargo: { winget: "Rustlang.Rustup", url: "https://rustup.rs/" },
  psql: { brew: "libpq", apt: "postgresql-client", url: "https://www.postgresql.org/download/" },
  sqlite3: { brew: "sqlite", winget: "SQLite.SQLite", apt: "sqlite3", url: "https://www.sqlite.org/download.html" },
  aws: { brew: "awscli", winget: "Amazon.AWSCLI", url: "https://aws.amazon.com/cli/" },
  gcloud: { brew: "--cask google-cloud-sdk", winget: "Google.CloudSDK", url: "https://cloud.google.com/sdk/docs/install" },
  az: { brew: "azure-cli", winget: "Microsoft.AzureCLI", url: "https://learn.microsoft.com/cli/azure/install-azure-cli" },
};
// Tools that come with another one, and tools that install through npm on every system.
const COMES_WITH: Record<string, string> = { python: "python3", pip: "python3", pip3: "python3", npm: "node", npx: "node", rustc: "cargo" };
const NPM_HINTS: Record<string, string> = {
  playwright: "npm install -g playwright && npx playwright install",
  pnpm: "npm install -g pnpm",
  yarn: "npm install -g yarn",
};

const PLACEHOLDER_ENV_RE =
  /^(?:YOUR|EXAMPLE|MY|TEST|DUMMY|FAKE|SAMPLE|PLACEHOLDER|REPLACE|FOO|BAR)_/;

const OPTIONAL_LINE_RE = /\b(?:optional|optionally|if\s+needed|only\s+if)\b/i;

/** Return a human-actionable install/setup hint for a normalized requirement. */
export function getInstallHint(
  type: "bin" | "env" | "unknown",
  name: string,
  platform: string = process.platform
): string | undefined {
  if (type === "bin") {
    const tool = name.toLowerCase();
    if (NPM_HINTS[tool]) return NPM_HINTS[tool];
    const pkg = PACKAGES[COMES_WITH[tool] ?? tool];
    if (!pkg) return undefined;
    if (platform === "darwin" && pkg.brew) return `brew install ${pkg.brew} (or download it from ${pkg.url})`;
    if (platform === "win32" && pkg.winget) return `winget install ${pkg.winget} (or download it from ${pkg.url})`;
    if (platform === "linux" && pkg.apt) return `sudo apt install ${pkg.apt} (Debian/Ubuntu; other systems: ${pkg.url})`;
    return `Install it from ${pkg.url}`;
  }
  if (type === "env") {
    if (platform === "win32") return `setx ${name} "<value>" (then restart Claude), or put it in the project's .env`;
    return `export ${name}="<value>" (in your shell profile or project .env)`;
  }
  return undefined;
}

/** Normalize raw requirement string into structured type and name. */
export function normalizeRequirement(raw: string): { type: "bin" | "env" | "unknown"; name: string } {
  const trimmed = raw.trim();
  if (trimmed.startsWith("bin:")) {
    return { type: "bin", name: trimmed.slice(4).trim() };
  }
  if (trimmed.startsWith("env:")) {
    return { type: "env", name: trimmed.slice(4).trim() };
  }
  // Check if looks like an env var (ALL_CAPS_WITH_UNDERSCORE)
  if (/^[A-Z][A-Z0-9_]{2,}$/.test(trimmed)) {
    return { type: "env", name: trimmed };
  }
  // Check if matches known common tool
  const lower = trimmed.toLowerCase();
  if (COMMON_TOOLS.has(lower)) {
    return { type: "bin", name: lower };
  }
  return { type: "unknown", name: trimmed };
}

/** Check a single requirement string. */
export function checkRequirement(raw: string): RequirementCheck {
  const norm = normalizeRequirement(raw);
  if (norm.type === "bin") {
    const ok = isBinaryAvailable(norm.name);
    const installHint = ok ? undefined : getInstallHint("bin", norm.name);
    return {
      raw,
      type: "bin",
      name: norm.name,
      satisfied: ok,
      message: ok ? undefined : `${norm.name === "soffice" ? "LibreOffice" : `The program "${norm.name}"`} is not installed (or not on your PATH)`,
      ...(installHint ? { installHint } : {}),
    };
  }
  if (norm.type === "env") {
    const ok = isEnvAvailable(norm.name);
    const installHint = ok ? undefined : getInstallHint("env", norm.name);
    return {
      raw,
      type: "env",
      name: norm.name,
      satisfied: ok,
      message: ok ? undefined : `Environment variable "${norm.name}" is not set`,
      ...(installHint ? { installHint } : {}),
    };
  }
  // Unknown requirement type: assume satisfied but keep raw note
  return {
    raw,
    type: "unknown",
    name: norm.name,
    satisfied: true,
  };
}

/** Check all requirements for an entry/skill. */
export function checkRequirements(reqs: string[]): RequirementsStatus {
  // Deduplicate by normalized type:name so "node" and "bin:node" are only checked once.
  const seen = new Set<string>();
  const uniqueReqs: string[] = [];
  for (const r of reqs) {
    const norm = normalizeRequirement(r);
    const key = `${norm.type}:${norm.name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    uniqueReqs.push(r);
  }

  const checks = uniqueReqs.map(checkRequirement);
  const missingChecks = checks.filter((c) => !c.satisfied);
  const missing = missingChecks.map((c) => c.message || c.raw);
  const missingBins = missingChecks.filter((c) => c.type === "bin").map((c) => c.name);
  const missingEnv = missingChecks.filter((c) => c.type === "env").map((c) => c.name);
  const setupHints = missingChecks
    .filter((c) => Boolean(c.installHint))
    .map((c) => `${c.name}: ${c.installHint}`);

  return {
    satisfied: missing.length === 0,
    missing,
    missingBins,
    missingEnv,
    setupHints,
    checks,
  };
}

function parseYamlInlineList(raw: string): string[] {
  return raw
    .split(",")
    .map((item) => item.trim().replace(/^['"]|['"]$/g, ""))
    .filter(Boolean);
}

function parseYamlListField(yaml: string, key: string): string[] {
  const results: string[] = [];
  // Inline array: `key: [a, b]`
  const inlineRe = new RegExp(`^[ \\t]*${key}:[ \\t]*\\[([^\\]]*)\\]`, "m");
  const inlineMatch = yaml.match(inlineRe);
  if (inlineMatch?.[1]) {
    results.push(...parseYamlInlineList(inlineMatch[1]));
  }
  // Block list: `key:\n  - a\n  - b`
  const blockRe = new RegExp(`^([ \\t]*)${key}:[ \\t]*\\r?\\n((?:\\1[ \\t]+-[ \\t]*.+(?:\\r?\\n|$))+)`, "m");
  const blockMatch = yaml.match(blockRe);
  if (blockMatch?.[2]) {
    for (const line of blockMatch[2].split(/\r?\n/)) {
      const cleaned = line.replace(/^\s*-\s*/, "").trim().replace(/^['"]|['"]$/g, "");
      if (cleaned) results.push(cleaned);
    }
  }
  return results;
}

function addNormalized(reqs: Set<string>, raw: string, forcedPrefix?: "bin" | "env"): void {
  const trimmed = raw.trim();
  if (!trimmed) return;
  if (forcedPrefix && !trimmed.startsWith("bin:") && !trimmed.startsWith("env:")) {
    reqs.add(`${forcedPrefix}:${trimmed}`);
    return;
  }
  reqs.add(trimmed);
}

/**
 * Extract requirements from:
 * 1. entry.requirements
 * 2. SKILL.md frontmatter (`requirements: [...]`, `requirements:\n  - ...`, or nested `requires: { bins, env }`)
 * 3. SKILL.md markdown section (`## Prerequisites` / `## Requirements` / `## Dependencies`)
 *
 * npm and pip packages are listed ("lxml (pip)") but not checked: whether one is
 * importable depends on the project.
 */
export function extractRequirements(entry?: Partial<Entry> | null, skillMdContent?: string): string[] {
  const reqs = new Set<string>();

  if (entry?.requirements && Array.isArray(entry.requirements)) {
    for (const r of entry.requirements) {
      if (typeof r === "string" && r.trim()) reqs.add(r.trim());
    }
  }

  if (!skillMdContent) return [...reqs];

  // 1. Check YAML frontmatter
  const frontmatterMatch = skillMdContent.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (frontmatterMatch?.[1]) {
    const frontmatter = frontmatterMatch[1];
    for (const item of parseYamlListField(frontmatter, "requirements")) {
      addNormalized(reqs, item);
    }
    // Nested standard: `requires:` with `bins:` and `env:` sublists
    if (/^[ \t]*requires:\s*$/m.test(frontmatter)) {
      for (const bin of parseYamlListField(frontmatter, "bins")) {
        addNormalized(reqs, bin, "bin");
      }
      for (const env of parseYamlListField(frontmatter, "env")) {
        addNormalized(reqs, env, "env");
      }
    }
  }

  // 2. Check markdown section (## Prerequisites, ## Requirements)
  // End at the next "## " heading or the true end of input — with the m flag a bare $ matched the
  // first line end, so the section was always just its heading (the test never ran: see package.json).
  // The heading must be about the skill's needs: "## Requirements for every output" is not.
  const sectionMatch = skillMdContent.match(
    /^##\s+(?:(?:required|runtime|system)\s+)?(?:prerequisites?|requirements|dependencies|사전\s*준비|필수\s*조건|준비물|前置条件|依赖)[ \t]*(?:[:(][^\n]*)?\r?\n[\s\S]*?(?=\n##\s|$(?![\s\S]))/im
  );
  if (sectionMatch) {
    const lines = sectionMatch[0].split(/\r?\n/);
    let inFence = false;
    const items: { text: string; bullet: boolean }[] = [];
    for (const line of lines.slice(1)) {
      if (/^\s*(?:```|~~~)/.test(line)) inFence = !inFence;
      else if (!inFence && line.trim()) {
        const bullet = line.match(/^\s*[-*]\s+(.*)/)?.[1];
        // One paragraph can list several needs: "`docx` (npm) · `pandoc` · LibreOffice".
        for (const text of (bullet ?? line).split(" · ")) items.push({ text: text.trim(), bullet: bullet !== undefined });
      }
    }
    for (const { text, bullet } of items) {
      const packages = text.match(/^(.*?)\((npm|pip)\b/);
      if (packages) {
        for (const m of packages[1]!.matchAll(/`([@\w./-]+)`/g)) reqs.add(`${m[1]} (${packages[2]})`);
        reqs.add(packages[2] === "npm" ? "bin:node" : "bin:python3");
        continue;
      }
      if (OPTIONAL_LINE_RE.test(text)) continue;
      if (/\bLibreOffice\b/.test(text)) reqs.add("bin:soffice");

      // Strip URLs before scanning prose so `https://.../go/...` doesn't false-match
      const textWithoutUrls = text.replace(/https?:\/\/\S+/g, " ");

      // 2a. Always trust backtick-formatted tool names (`go`, `playwright`, `jq`, etc.)
      const backtickTokens = [...textWithoutUrls.matchAll(/`([^`]+)`/g)].map((m) =>
        (m[1] ?? "").trim().split(/\s+/)[0]?.toLowerCase() ?? ""
      );
      for (const tok of backtickTokens) {
        if (COMMON_TOOLS.has(tok)) {
          reqs.add(`bin:${tok}`);
        }
      }

      // 2b. Scan plain text for unambiguous tools; for ambiguous words ("go", "az", "uv", "gh"),
      // require explicit tool/version context (e.g. "Go 1.22", "Golang", "gh CLI", "install go").
      // Free text outside a list is too loose for this: only its backticked names count.
      for (const tool of bullet ? COMMON_TOOLS : []) {
        if (AMBIGUOUS_PROSE_TOOLS.has(tool)) {
          const explicitRe =
            tool === "go"
              ? /\b(?:golang|go\s+1\.\d+|go\s+(?:cli|binary|compiler|toolchain)|install\s+go)\b/i
              : new RegExp(`\\b(?:${tool}\\s+(?:cli|binary|tool)|install\\s+${tool})\\b`, "i");
          if (explicitRe.test(textWithoutUrls)) {
            reqs.add(`bin:${tool}`);
          }
          continue;
        }
        const toolRegex = new RegExp(`\\b${tool}\\b`, "i");
        if (toolRegex.test(textWithoutUrls)) {
          reqs.add(`bin:${tool}`);
        }
      }

      // 2c. Look for env vars (e.g. `OPENAI_API_KEY`, `GITHUB_TOKEN`), ignoring placeholders
      const envMatches = textWithoutUrls.match(
        bullet ? /\b[A-Z][A-Z0-9_]{3,}_(?:KEY|TOKEN|SECRET|URL|PATH|ID)\b/g : /\b[A-Z][A-Z0-9_]{3,}_(?:KEY|TOKEN|SECRET)\b/g
      );
      if (envMatches) {
        for (const env of envMatches) {
          if (!PLACEHOLDER_ENV_RE.test(env)) {
            reqs.add(`env:${env}`);
          }
        }
      }
    }
  }

  return [...reqs];
}

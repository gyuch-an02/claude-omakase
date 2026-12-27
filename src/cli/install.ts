#!/usr/bin/env node
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { claudeConfigDir, omakaseCacheDir } from "../paths.js";

const useColor = process.stdout.isTTY && !process.env["NO_COLOR"];
const color = (code: number) => (s: string) => (useColor ? `\x1b[0;${code}m${s}\x1b[0m` : s);
const red = color(31);
const green = color(32);
const yellow = color(33);
const cyan = color(36);

const USAGE = `Usage: npx -y -p claude-omakase@latest claude-omakase-install

Copies the omakase-chef skill and its hooks into your Claude folder
(${claudeConfigDir()}), then prints how to connect them.
Your Claude settings are never edited. It takes no options.`;

function requireNode(): void {
  const [majorStr, minorStr] = process.versions.node.split(".");
  const major = parseInt(majorStr ?? "0", 10);
  const minor = parseInt(minorStr ?? "0", 10);
  if (major < 20 || (major === 20 && minor < 12)) {
    console.error(red(`Node.js 20.12+ required (found ${process.version}).`));
    process.exit(1);
  }
}

function installChefSkill(): void {
  const skillSrc = fileURLToPath(new URL("../../skills/omakase-chef/SKILL.md", import.meta.url));
  const targetDir = join(claudeConfigDir(), "skills", "omakase-chef");
  mkdirSync(targetDir, { recursive: true });
  copyFileSync(skillSrc, join(targetDir, "SKILL.md"));
  console.log(green(`Installed omakase-chef skill at ${join(targetDir, "SKILL.md")}`));
}

// Proactive hooks that make discovery deterministic. We copy them to a stable
// location so the registration snippet can reference a durable path (the npm
// package itself may live in an ephemeral npx cache). We do NOT register them —
// the user opts in by pasting the printed snippet into settings.json.
// _shared.mjs and retrieval.mjs are not hooks themselves but modules the three
// hooks import at runtime — omit them and every hook dies with
// ERR_MODULE_NOT_FOUND from its new home.
const HOOK_FILES = [
  "omakase-session-start.mjs",
  "omakase-repetition.mjs",
  "omakase-suggest.mjs",
  "_shared.mjs",
  "retrieval.mjs",
  "engine.mjs",
];

function hooksTargetDir(): string {
  return join(claudeConfigDir(), "hooks", "omakase");
}

function installHooks(): void {
  // fileURLToPath handles both percent-encoding (spaces → %20) and the Windows
  // /C:/… form, so copyFileSync sees a real path even under a username with spaces.
  const srcDir = fileURLToPath(new URL("../../hooks/", import.meta.url));
  const targetDir = hooksTargetDir();
  mkdirSync(targetDir, { recursive: true });
  for (const h of HOOK_FILES) {
    copyFileSync(join(srcDir, h), join(targetDir, h));
  }
  // The role picks: which skills the prompt hook may offer, with their Korean titles.
  cpSync(fileURLToPath(new URL("../../profiles/", import.meta.url)), join(targetDir, "profiles"), { recursive: true });
  console.log(green(`Installed proactive hooks at ${targetDir}`));
}

// Seed the catalog the hooks read. Installed hooks live at
// ~/.claude/hooks/omakase/, where _shared.mjs's package-relative fallback
// (../catalog.json) does not exist — they rely on the XDG cache copy, which the
// MCP server only writes after a remote/live fetch. Seed it from the bundled
// catalog so the suggest/repetition hooks work before the server's first run.
// Never replace a newer copy the server already fetched, and date ours as expired
// so the server still fetches the published catalog on its next start.
function seedCatalogCache(): void {
  const bundled = fileURLToPath(new URL("../../catalog.json", import.meta.url));
  if (!existsSync(bundled)) {
    console.log(yellow("no bundled catalog.json found — hooks stay quiet until the MCP server caches a catalog."));
    return;
  }
  const cached = join(omakaseCacheDir(), "catalog.json");
  if (generatedAt(cached) >= generatedAt(bundled)) {
    console.log(green(`Kept the newer skill catalog at ${cached}`));
    return;
  }
  mkdirSync(omakaseCacheDir(), { recursive: true });
  copyFileSync(bundled, cached);
  utimesSync(cached, 0, 0);
  console.log(green(`Copied the skill catalog to ${cached}`));
}

function generatedAt(path: string): string {
  try {
    return String((JSON.parse(readFileSync(path, "utf8")) as { generated_at?: string }).generated_at ?? "");
  } catch {
    return "";
  }
}

function printRegistrationSnippet(): void {
  console.log(`Connect it to Claude Code (for all your projects):

  claude mcp add --scope user omakase -- npx -y claude-omakase@latest

Using Claude Desktop or another app? Add this to its MCP config file, then restart it:

  {
    "mcpServers": {
      "omakase": {
        "command": "npx",
        "args": ["-y", "claude-omakase@latest"]
      }
    }
  }`);
}

function printHooksSnippet(): void {
  const dir = hooksTargetDir();
  // Build each hook command as a JSON string value. JSON.stringify quotes the
  // command and escapes embedded quotes/backslashes, so a path with spaces or
  // Windows backslashes stays valid inside settings.json. We wrap the path in
  // shell quotes too, so the shell that runs the hook handles spaces.
  const command = (file: string) => JSON.stringify(`node "${join(dir, file)}"`);

  console.log(`Optional: let the chef speak up when a skill would help. Add this "hooks" block to
${join(claudeConfigDir(), "settings.json")}
Skip it if you installed the omakase plugin, which already includes the hooks.

  "hooks": {
    "SessionStart": [
      { "hooks": [ { "type": "command", "command": ${command("omakase-session-start.mjs")} } ] }
    ],
    "PostToolUse": [
      { "matcher": "Bash|Edit|Write|MultiEdit|NotebookEdit", "hooks": [ { "type": "command", "command": ${command("omakase-repetition.mjs")} } ] },
      { "matcher": "Skill|Read", "hooks": [ { "type": "command", "command": ${command("omakase-repetition.mjs")}, "async": true } ] }
    ],
    "UserPromptSubmit": [
      { "hooks": [ { "type": "command", "command": ${command("omakase-suggest.mjs")} } ] }
    ]
  }`);
}

function main(): void {
  const args = process.argv.slice(2);
  if (args.length > 0) {
    const help = args.includes("--help") || args.includes("-h");
    if (help) console.log(USAGE);
    else console.error(`Unknown option ${JSON.stringify(args[0])}. Nothing was installed.\n\n${USAGE}`);
    process.exitCode = help ? 0 : 1;
    return;
  }

  console.log(cyan("Claude Omakase installer"));
  console.log();

  requireNode();
  installChefSkill();
  installHooks();
  seedCatalogCache();

  console.log();
  console.log(green("Done."));
  console.log();
  console.log("Next steps:");
  printRegistrationSnippet();
  console.log();
  printHooksSnippet();
  console.log();
  console.log(cyan("Uninstall:"));
  console.log(`  Delete ${join(claudeConfigDir(), "skills", "omakase-chef")}`);
  console.log(`  Delete ${hooksTargetDir()}`);
  console.log(`  Run: claude mcp remove --scope user omakase`);
  console.log(`  Remove the omakase hooks from settings.json if you added them.`);
}

try {
  main();
} catch (e) {
  console.error(red(`Could not finish installing: ${(e as Error).message}`));
  process.exitCode = 1;
}

// What a person can type after `npx claude-omakase`.
export const COMMANDS = ["tui", "check", "help", "version"] as const;
type Command = (typeof COMMANDS)[number];

const ALIASES: Record<string, Command> = {
  manage: "tui",
  "--help": "help",
  "-h": "help",
  "--version": "version",
  "-v": "version",
  "-V": "version",
};

export const USAGE = `Claude Omakase helps you find, install and check skills for Claude.

Usage: npx claude-omakase <command>

  tui      Find, install, update and remove skills (interactive)
  check    Read the skills you have and list anything risky or broken
  help     Show this message
  version  Show the version

New here? Start with: npx claude-omakase tui

With no command it runs as the MCP server that Claude Code starts for itself.
To connect it: claude mcp add --scope user omakase -- npx -y claude-omakase@latest`;

export function parseArgs(args: string[]): { command: Command } | { error: string } {
  const [first = "", ...rest] = args;
  const command = ALIASES[first] ?? COMMANDS.find((c) => c === first);
  if (command && rest.some((a) => ALIASES[a] === "help")) return { command: "help" };
  if (command && rest.length === 0) return { command };
  if (command) return { error: `"${command}" takes no options.` };
  const nearest = [...COMMANDS].sort((a, b) => distance(first, a) - distance(first, b))[0]!;
  return {
    error: `Unknown command ${JSON.stringify(first)}.${distance(first, nearest) <= 2 ? ` Did you mean "${nearest}"?` : ""}`,
  };
}

// Levenshtein edit distance.
function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next.push(Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + Number(a[i - 1] !== b[j - 1])));
    }
    row = next;
  }
  return row[b.length]!;
}

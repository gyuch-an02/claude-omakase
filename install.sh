#!/usr/bin/env bash
#
# Claude Omakase one-line installer.
# Usage:
#   curl -fsSL https://raw.githubusercontent.com/gyuch-an02/claude-omakase/main/install.sh | bash
#
# What it does:
#   1. Verifies node >= 20.12 is on PATH.
#   2. Drops the bundled omakase-chef SKILL.md into ~/.claude/skills/omakase-chef/.
#   3. Copies the proactive hooks into ~/.claude/hooks/omakase/ (a stable path),
#      but does NOT register them — it prints an opt-in snippet you paste yourself.
#   4. Prints instructions for registering the claude-omakase MCP server
#      with your Claude Code (or other MCP host) of choice.
#
# What it does NOT do:
#   - Edit any Claude application config file. We deliberately keep Claude
#     Desktop / Claude Code config edits out of automated scripts. You register
#     the server yourself with the snippet printed at the end.
#   - Install global npm packages. We use `npx -y claude-omakase` so the user
#     can always pin / uninstall by editing config.
#   - Send any data anywhere. The script reads the network only to fetch this
#     script, the skill, the hooks and the skill catalog.

set -euo pipefail

color() {
  if [ -t 1 ] && [ -z "${NO_COLOR:-}" ]; then printf '\033[0;%sm%s\033[0m\n' "$1" "$2"; else printf '%s\n' "$2"; fi
}
cyan()  { color 36 "$*"; }
green() { color 32 "$*"; }
red()   { color 31 "$*" >&2; }
ylw()   { color 33 "$*"; }

require_node() {
  if ! command -v node >/dev/null 2>&1; then
    red "node is required but not found on PATH."
    red "Install Node.js 20.12+ from https://nodejs.org/ and re-run this script."
    exit 1
  fi
  local major minor
  major="$(node -p 'process.versions.node.split(".")[0]')"
  minor="$(node -p 'process.versions.node.split(".")[1]')"
  if [ "$major" -lt 20 ] || { [ "$major" -eq 20 ] && [ "$minor" -lt 12 ]; }; then
    red "Node.js 20.12+ required (found $(node --version))."
    exit 1
  fi
}

CLAUDE_DIR="${CLAUDE_CONFIG_DIR:-$HOME/.claude}"

# Pull the omakase-chef SKILL.md from GitHub into a temp file before swapping it
# into place so an interrupted download never leaves a partial file.
install_chef_skill() {
  local target_dir="$CLAUDE_DIR/skills/omakase-chef"
  mkdir -p "$target_dir"
  local url="https://raw.githubusercontent.com/gyuch-an02/claude-omakase/main/skills/omakase-chef/SKILL.md"
  local tmp
  tmp="$(mktemp "$target_dir/.SKILL.md.XXXXXX")"
  if ! curl -fsSL "$url" -o "$tmp"; then
    rm -f "$tmp"
    red "failed to download SKILL.md from $url"
    exit 1
  fi
  mv -f "$tmp" "$target_dir/SKILL.md"
  green "Installed omakase-chef skill at $target_dir/SKILL.md"
}

# Copy the proactive hooks to a stable path. We never register them — the user
# opts in via the snippet printed at the end. _shared.mjs, retrieval.mjs, and
# engine.mjs are not hooks themselves but modules the three hooks import at
# runtime — without them every hook dies with ERR_MODULE_NOT_FOUND.
HOOK_FILES="omakase-session-start.mjs omakase-repetition.mjs omakase-suggest.mjs _shared.mjs retrieval.mjs engine.mjs"
# The role picks: which skills the prompt hook may offer, with their Korean titles.
PROFILES="customer-support.json data-scientist.json designer.json developer.json devops.json everyday.json finance.json frontend-dev.json human-resources.json legal.json marketing.json product-manager.json researcher.json sales.json security-engineer.json"

install_hooks() {
  local hooks_dir="$CLAUDE_DIR/hooks/omakase"
  mkdir -p "$hooks_dir"
  local base="https://raw.githubusercontent.com/gyuch-an02/claude-omakase/main"
  local stage
  stage="$(mktemp -d "$hooks_dir/.stage.XXXXXX")"
  mkdir "$stage/hooks" "$stage/profiles"
  local h
  for h in $(printf 'hooks/%s ' $HOOK_FILES) $(printf 'profiles/%s ' $PROFILES); do
    if ! curl -fsSL "$base/$h" -o "$stage/$h"; then
      rm -rf "$stage"
      red "failed to download $h from $base/$h"
      exit 1
    fi
  done
  mkdir -p "$hooks_dir/profiles"
  mv -f "$stage"/hooks/* "$hooks_dir/"
  mv -f "$stage"/profiles/* "$hooks_dir/profiles/"
  rm -rf "$stage"
  green "Installed proactive hooks at $hooks_dir/"
}

# Seed the catalog the hooks read. Installed hooks live at
# ~/.claude/hooks/omakase/, where the package-relative fallback in _shared.mjs
# (../catalog.json) does not exist — they rely on the XDG cache copy, which the
# MCP server only writes after its first remote/live fetch. Without this seed
# the suggest/repetition hooks silently no-op until then.
seed_catalog_cache() {
  local cache_dir="${XDG_CACHE_HOME:-$HOME/.cache}/claude-omakase"
  mkdir -p "$cache_dir"
  local url="https://raw.githubusercontent.com/gyuch-an02/claude-omakase/catalog/catalog.json"
  local tmp
  tmp="$(mktemp "$cache_dir/.catalog.XXXXXX")"
  if curl -fsSL "$url" -o "$tmp"; then
    mv -f "$tmp" "$cache_dir/catalog.json"
    green "Seeded catalog cache at $cache_dir/catalog.json"
  else
    rm -f "$tmp"
    ylw "could not seed catalog cache from $url — hooks stay quiet until the MCP server caches a catalog."
  fi
}

print_registration_snippet() {
  cat <<'SNIPPET'
Connect it to Claude Code (for all your projects):

  claude mcp add --scope user omakase -- npx -y claude-omakase@latest

Using Claude Desktop or another app? Add this to its MCP config file, then restart it:

  {
    "mcpServers": {
      "omakase": {
        "command": "npx",
        "args": ["-y", "claude-omakase@latest"]
      }
    }
  }
SNIPPET
}

print_hooks_snippet() {
  local hooks_dir="$CLAUDE_DIR/hooks/omakase"
  cat <<SNIPPET
Let the chef speak up when a skill would help. Add this "hooks" block to
$CLAUDE_DIR/settings.json
Skip it if you installed the omakase plugin, which already includes the hooks.

  "hooks": {
    "SessionStart": [
      { "hooks": [ { "type": "command", "command": "node \"${hooks_dir}/omakase-session-start.mjs\"" } ] }
    ],
    "PostToolUse": [
      { "matcher": "Bash|Edit|Write|MultiEdit|NotebookEdit", "hooks": [ { "type": "command", "command": "node \"${hooks_dir}/omakase-repetition.mjs\"" } ] },
      { "matcher": "Skill|Read", "hooks": [ { "type": "command", "command": "node \"${hooks_dir}/omakase-repetition.mjs\"", "async": true } ] }
    ],
    "UserPromptSubmit": [
      { "hooks": [ { "type": "command", "command": "node \"${hooks_dir}/omakase-suggest.mjs\"" } ] }
    ]
  }
SNIPPET
}

main() {
  if [ "$#" -gt 0 ]; then
    echo "Usage: bash install.sh"
    echo "Copies the omakase-chef skill and its hooks into $CLAUDE_DIR and prints how to"
    echo "connect them. It takes no options. Nothing was installed."
    case "$1" in -h|--help) exit 0 ;; *) exit 1 ;; esac
  fi

  cyan "Claude Omakase installer"
  echo

  require_node
  install_chef_skill
  install_hooks
  seed_catalog_cache

  echo
  green "Done."
  echo
  ylw "Next steps:"
  print_registration_snippet
  echo
  ylw "Proactive hooks (optional):"
  print_hooks_snippet
  echo
  cyan "Uninstall:"
  echo "  rm -rf \"$CLAUDE_DIR/skills/omakase-chef\" \"$CLAUDE_DIR/hooks/omakase\""
  echo "  claude mcp remove --scope user omakase"
  echo "  Remove the omakase hooks from settings.json if you added them."
}

main "$@"

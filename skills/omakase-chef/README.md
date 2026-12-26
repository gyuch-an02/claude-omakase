# omakase-chef (bundled skill)

`SKILL.md` here tells Claude **when to offer a skill and how**. The MCP server only answers when it is called; this file is what makes Claude act.

It ships two ways:

- **Plugin:** Claude Code loads it from `skills/omakase-chef/`.
- **Manual install:** `claude-omakase-install` (or `install.sh`) copies it to `~/.claude/skills/omakase-chef/`.

## Editing the chef

Users get changes with the next plugin update or when they run the installer again. Treat it like product copy:

- The `description` decides when the skill loads. Claude Code ignores a `triggers` field, so phrases belong in the description, in English and Korean.
- Prefer a concrete example over an abstract rule.
- Every tool, field and `mode` it names must exist in `src/tools/`. Check when either side changes.
- Claude also follows the `next_step` text each tool returns and the notes from `hooks/engine.mjs`, often without loading this file. Keep the three in agreement.
- Keep it short. Cut a line for each one you add.

## Why a skill

Users can read it, edit it and delete it. It adds nothing hidden to the session.

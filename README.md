<!-- ────────────────────────────  HERO  ──────────────────────────── -->

<p align="center">
  <img src="https://raw.githubusercontent.com/gyuch-an02/claude-omakase/main/assets/banner.png" alt="Claude Omakase — The chef picks. You approve." width="720">
</p>

<p align="center">
  A Claude skill that <strong>picks your other skills</strong>.<br/>
  Tell it what you do. It serves one skill at a time from a daily catalog of thousands,<br/>
  installs after your yes, and checks the skills you already have.
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/claude-omakase"><img src="https://img.shields.io/npm/v/claude-omakase.svg" alt="npm version"></a>
  <a href="https://github.com/gyuch-an02/claude-omakase/actions/workflows/ci.yml"><img src="https://github.com/gyuch-an02/claude-omakase/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg" alt="License: MIT"></a>
  <img src="https://img.shields.io/badge/skills-daily_catalog-ff6b6b.svg" alt="Daily skill catalog">
  <img src="https://img.shields.io/badge/MCP-stdio-blueviolet.svg" alt="MCP stdio">
</p>

<p align="center">
  <a href="#install"><b>Install</b></a> ·
  <a href="#first-use"><b>First use</b></a> ·
  <a href="#manage-your-skills"><b>Manage your skills</b></a> ·
  <a href="#remove-omakase"><b>Remove</b></a> ·
  <a href="docs/TRUST.md"><b>Trust</b></a> ·
  <a href="README.ko.md"><b>한국어</b></a>
</p>

<p align="center">
  <img src="https://raw.githubusercontent.com/gyuch-an02/claude-omakase/main/assets/hero.gif" alt="npx claude-omakase tui: choose documents and hiring as your work, skip the Word documents card, install Anthropic's interview questions skill." width="720">
</p>

## Try it before you install anything

Tell it what you do and go through skills that fit, one card at a time. It installs only the ones you say yes to:

```bash
npx claude-omakase@latest tui
```

Run it in a terminal: Command Prompt on Windows, Terminal on a Mac. It needs [Node.js](https://nodejs.org/) 20.12 or later. If `npx` is not found, install the LTS version from that site and open a new terminal window.

Already have skills? Check them:

```bash
npx claude-omakase@latest check
```

<p align="center">
  <img src="https://raw.githubusercontent.com/gyuch-an02/claude-omakase/main/assets/check.gif" alt="npx claude-omakase check prints a bill: 11 skills, about 1,635 tokens of descriptions, 283 files read, and one skill marked as a password leak risk." width="760">
</p>

It reads every file of every skill in your personal skills folder, whoever installed it,
and prints the bill: what the descriptions cost, which skills need a look and what could go wrong, and one
thing to do next. It changes nothing and sends nothing. (The `free-seo-booster` skill in
the recording is a fake we planted.)

The scan looks for known patterns such as credentials sent over the network, reverse
shells, `rm -rf ~`, remote code piped to a shell, and code hidden in a long encoded string.
A clean result does not prove a skill is safe.

**Installed something from skills.sh in December 2026?** JFrog found
[about 10,000 malicious skills](https://research.jfrog.com/post/leaderboardcoup-skills-sh-campaign-windows-infostealer/)
there, many copying popular names. `check` looks for the way that loader hides, including inside a skill's
own `node_modules`. We tested it on a harmless imitation, never on the real files. The loader replaces itself
with a clean copy after it runs, so if you ran such a skill, follow JFrog's cleanup steps even when `check` finds nothing.

## Install

You need Claude Code and Node.js 20.12 or later. In Claude Code, type these two lines, one at a time:

```
/plugin marketplace add gyuch-an02/claude-omakase
/plugin install omakase@omakase
```

Then restart Claude Code. The tools, the chef skill and the three hooks all come with the plugin.

<details>
<summary>Other ways to install: let Claude do it, in one line, or without the plugin</summary>

**Let Claude do it.** Paste this into Claude Code:

```text
Install the omakase plugin. Run exactly these two commands, nothing else:
  claude plugin marketplace add gyuch-an02/claude-omakase
  claude plugin install omakase@omakase
Show me each command before you run it. If the `claude` CLI isn't available,
tell me to type /plugin marketplace add gyuch-an02/claude-omakase and then
/plugin install omakase@omakase myself. When done, tell me it activates
in my next session.
```

It runs the same two commands as the section below — read it before you paste it, as with any prompt that runs commands.

**One line**, on Claude Code 2.1.275 or later:

```
/plugin install omakase --marketplace gyuch-an02/claude-omakase
```

**Without the plugin** (Claude Desktop, other MCP hosts, or only some of the parts):

```bash
# 1. Copy the chef skill and the hooks
npx -y -p claude-omakase@latest claude-omakase-install

# 2. Add the MCP server to Claude Code, for all your projects
claude mcp add --scope user omakase -- npx -y claude-omakase@latest
```

This copies the hooks but **does not register them**. To turn them on, paste the printed snippet into your `settings.json` (see [Proactive hooks](#proactive-hooks)). Choose either the plugin or this: with both, every hook runs twice.

For Claude Desktop or another host, add this to its MCP config file and restart it:

```json
{
  "mcpServers": {
    "omakase": {
      "command": "npx",
      "args": ["-y", "claude-omakase@latest"]
    }
  }
}
```

</details>

Installed before 0.10.0? The plugin was called `claude-omakase` then. Claude Code moves you to the new name when the marketplace updates; if it reports the plugin as missing, run `/plugin install omakase@omakase` once.

## First use

Tell Claude what you do and ask for a skill, in your own language:

> I'm a teacher. Which skill should I start with?

A picker opens. Check the skills you want, or none. In Claude Code they work right away; if one does not show up, type `/reload-skills`.

After that, just work. More things you can say:

| Say | What happens |
|---|---|
| "Every Friday I turn meeting notes into a summary email" | Claude looks for a skill that does it and offers one |
| "Make a skill for that" | Claude writes a new one with you |
| "Are my skills safe?" | Claude scans the files of your personal skills and tells you what to look at |
| "Remove the humanizer skill" | Claude asks first, then removes it |

**Not working?** Ask Claude to "run Omakase's `doctor_skills` tool". A report means Omakase is connected, even with no skills installed. To check the hooks, open `/hooks` and look for Omakase under `SessionStart`, `PostToolUse` and `UserPromptSubmit`.

## Remove Omakase

```
/plugin uninstall omakase@omakase
/plugin marketplace remove omakase
```

Skills you installed through it stay. To remove those too, run `npx claude-omakase@latest tui` first and remove them there.

<details>
<summary>Manual installs and leftover files</summary>

```bash
# manual install only
claude mcp remove omakase
rm -rf ~/.claude/skills/omakase-chef ~/.claude/hooks/omakase
# then delete the omakase entries under "hooks" in ~/.claude/settings.json

# Omakase's own data: profile, install receipts, cached catalog, hook state.
# The first line moves your backups to ~/omakase-backups; if that fails, nothing is deleted.
{ [ ! -d ~/.local/share/claude-omakase/backups ] || mv ~/.local/share/claude-omakase/backups ~/omakase-backups; } &&
rm -rf ~/.config/claude-omakase ~/.local/share/claude-omakase ~/.cache/claude-omakase ~/.claude/omakase-state
```

`~/.local/share/claude-omakase/backups/` holds copies of skills you wrote or edited, saved when Omakase updated or removed them. They may be the only copies left, so keep the first line.

</details>

## What the chef serves

Tell Claude what you do and the first course changes:

| You | First on the counter |
|---|---|
| **Office, school, everyday** | Word, Excel and PowerPoint skills from Anthropic · a PDF skill |
| **Legal** | contract review · NDA check · Word and PDF files |
| **HR** | interview questions and scorecards · offer letters · performance reviews · Word files |
| **Accounting and finance** | budget differences · matching books to bank records · financial statements · Excel files |
| **Sales, customer support** | customer meeting prep, first sales emails, follow-ups from call notes and slides · customer replies, sorting support requests and help articles |
| **Product planning** | product specs · roadmaps · user interview summaries · slides |
| **Marketing, design** | social posts, web page copy and content plans · better-looking web pages, a website design check and themes |
| **Research, data analysis** | `paper-lookup` searches PubMed, arXiv, OpenAlex and 15 more, `academic-paper-review` reviews a paper like a referee, charts · charts, Excel files and faster SQL queries |
| **Developer** | finding the cause of a bug and tidy Git commits · web page design and testing (frontend) · Docker, Terraform and deployment (DevOps) · hardening code and security reviews (security) |

After those, Claude's picker adds general skills. Everyone is offered **Grill Me** (hard questions about your plan) and **Understand Anything** (clear explanations). Marketing, design, research, data and developer roles also see **Write a Skill** (turns a repeated task into a skill). Data and developer roles also see **Quick Review** (code review).

Every pick shows whether it is human-verified, from an official source, or community-made
before you choose. Roles live in [`profiles/`](profiles/); adding yours takes one JSON file and one entry in `src/role-picks.ts`.

## How it works

*An evening at the counter.*

*Omakase* means "I'll leave it to you": the chef chooses each course for you.
Claude Omakase gives Claude that job for skills. It is three small pieces: a
behavior skill (`omakase-chef`) that tells Claude how to act, an MCP server that
finds, installs and removes skills, and three hooks that notice when it's worth
speaking up.

| The chef… | What Omakase does | What runs it |
|---|---|---|
| **watches the counter** | Notices when you run the same command three times, edit the same document in three sessions, create a third numbered or dated file (`quiz3.txt`), say "I keep doing this by hand", or ask for something an established skill does. Silent by default: each kind of nudge appears at most once per session. | repetition + suggest hooks |
| **starts a new guest with a first course** | Asks what you do and offers a starter pack as a checkbox picker, with skills for your role first. Asks at most once a month, and stops once you answer the picker. | session-start hook → `recommend_skills` |
| **serves one dish at a time** | Picks the single best match and offers just that one: *Install / Not now / Never recommend*. | `find_skill` → `offer_skill` |
| **waits for your nod** | Tells you first whether the skill is human-verified, from an official source, or community-made, and installs only after you say yes. | `offer_skill` → `install_skill` |
| **cooks off the menu** | When nothing in the catalog fits, writes a new skill for your task with you. | `propose_new_skill` |
| **clears the plates you're done with** | Asks before removing a skill it installed that you haven't used in 30+ days. Never touches skills you wrote or got elsewhere. | session-start hook → `uninstall_skill` |
| **remembers the regular** | Keeps your role and tools, and never re-offers what you turned down for good. | `set_profile`, `offer_skill` |

Every step asks first. Nothing is installed or removed without your yes.

## Manage your skills

*Clearing the table.*

Omakase keeps track of what it served, so it can check on it, refresh it, and
clear it away when you're done.

**What gets offered for clearing.** At the start of a session, the chef may ask
about **one** skill that:

- Omakase installed (it has an install receipt),
- was installed more than 30 days ago, and
- hasn't been used for 30+ days. Use means invoking the skill, Claude reading its files, or naming it in a prompt, as recorded locally by the Claude Code hooks. Idle time only counts from when that recording began, and where the hooks don't run, nothing is offered for clearing.

Starter-pack staples and `omakase-chef` itself are never offered. Each skill is
asked about at most once every 30 days, and the question spends the same
one-per-session nudge as any other suggestion. Nothing is removed unless you say so.

**Yours stay yours.** A skill without an Omakase receipt (one you wrote, copied,
or installed with another tool) is reported as `unmanaged`. It is never offered
for clearing and never overwritten by an update, and `uninstall_skill` refuses
it unless you explicitly confirm. A copy goes to a backup folder first.

**Health check.** `doctor_skills` (or the TUI) reports one status per skill:

| Status | Meaning |
|---|---|
| `healthy` | `SKILL.md` is present and non-empty, and Omakase installed it |
| `needs_setup` | Intact, but a binary or environment variable it needs is missing; comes with the setup commands |
| `incomplete` | `SKILL.md` points to files that are not in the skill's folder, so parts of it may not work; update it |
| `broken` | `SKILL.md` is missing or empty; reinstall it |
| `unmanaged` | Not installed by Omakase; listed, not counted as an issue |

It also warns when a `SKILL.md` has no frontmatter `description`, since Claude
uses that line to decide when to trigger the skill.

**The bill.** `npx claude-omakase check` prints a one-page summary of every personal skill: listing size, what could go wrong ("Password leak risk", with the file and line), installs that are broken or incomplete, and one next step. In a session, ask "are my skills safe?" and Claude runs the same scan through `doctor_skills`. For how often each skill is used, Claude Code has `/skill-doctor`.

### In the terminal

You can do all of this without a Claude session:

```bash
npx claude-omakase@latest tui
```

The first time, it asks what you do (pick as many as fit) and brings up to six skills, one at a time. You say yes or no to each. If you already have skills, it starts with the ones that need a decision. After that you can:

- **See all** your skills, grouped into the ones that need a look, the ones Omakase installed and your own. "See why" shows the command behind a warning. It also tells you when the catalog now installs a skill from a different source than the one you got (a new pinned commit, a moved file). Changes an author pushes later show up when you ask Claude to update the skill.
- **Install** skills you find by keyword, with the same ranking as `find_skill`. Safety notes and setup commands are printed after each install.
- **Update** any skill Omakase installed that is still in the catalog. This downloads its files again, and asks before replacing files you edited.
- **Remove** any skill, after you confirm. One you wrote or edited is copied to a backup folder first.

`npx claude-omakase@latest --help` lists every command.

## Other apps

| Capability | Claude Code (plugin) | Claude Code (manual) | Claude Desktop / Cursor / Gemini CLI / other stdio MCP hosts |
|---|---|---|---|
| MCP tools (`find_skill`, `install_skill`, `doctor_skills`, etc.) | Yes | Yes | Yes |
| Interactive checkbox/choice picker (`elicitation`) | Yes (host-dependent) | Yes (host-dependent) | Falls back loudly to text checklist/choices when unsupported |
| Deterministic CLI hooks (`SessionStart`, `PostToolUse`, `UserPromptSubmit`) | Auto-registered | Opt-in (`settings.json`) | Not supported by host — uses MCP `instructions` + Prompts (`omakase_session_start`, `omakase_check_health`, `omakase_suggest`) |
| Where skills go and when they work | `$CLAUDE_CONFIG_DIR/skills/`, usable in the same session (`/reload-skills` if one does not show up) | `$CLAUDE_CONFIG_DIR/skills/`, usable in the same session (`/reload-skills` if one does not show up) | Writes to `$CLAUDE_CONFIG_DIR/skills/` (or `CLAUDE_OMAKASE_SKILLS_DIR`); whether and when they load depends on the client |

Skills land in the folder Claude Code reads. Chats on claude.ai and Cowork use the skills of your claude.ai account instead, so to use one there, upload it at [claude.ai/customize/skills](https://claude.ai/customize/skills/yours).

## MCP tools

| Tool | Description |
|---|---|
| `find_skill` | Search the catalog by task description (keyword + EN/KO synonym match, IDF-weighted); returns the top-K candidates for Claude to rerank and pick from |
| `offer_skill` | Offer one found skill with an interactive **Install / Not now / Never recommend** picker (MCP elicitation), showing who made it, its trust status, source and install scope first; "never" blocks it from future `find_skill`/`recommend_skills` until you ask Claude to allow it again |
| `install_skill` | Download and install a skill (the whole skill directory, not just `SKILL.md`) to `~/.claude/skills/<id>/`, after a safety lint; reports missing prerequisites with setup commands |
| `recommend_skills` | Ranked suggestions based on your profile, context, and install state. With no context it drives **starter-pack onboarding** (full pack for a new user, missing staples for a returning one) via a real checkbox picker (MCP elicitation), or a Markdown checklist on clients without it |
| `list_installed_skills` | List installed skills and install receipts |
| `doctor_skills` | Health report per skill: `healthy` / `needs_setup` / `incomplete` / `broken` / `unmanaged`, catalog presence, whether an update is available, missing prerequisites, listing size, and lines that match a risky pattern |
| `update_skill` | Show what an update of a skill Omakase installed would change, then apply it after your yes; never overwrites your own skills |
| `uninstall_skill` | Remove a skill Omakase installed and its receipt; refuses skills it didn't install unless you confirm (`force`) |
| `set_profile` | Save your role, languages, and tools so recommendations improve over time |
| `propose_new_skill` | Check and save a new `SKILL.md` that Claude wrote with you; never overwrites an existing skill |

## Proactive hooks

Three [Claude Code hooks](https://docs.claude.com/en/docs/claude-code/hooks) make discovery deterministic instead of relying on Claude noticing on its own. **Plugin installs register them automatically** (`hooks/hooks.json`) — skip this section. On the manual path, the installer copies them to `~/.claude/hooks/omakase/` (a stable path) but **never registers them for you** — you opt in by pasting the snippet it prints into your `settings.json`.

| Hook | Event | What it does |
|---|---|---|
| `omakase-session-start.mjs` | `SessionStart` | At the start of a fresh session (`startup`/`clear`, not resume), does at most one thing: if a skill Omakase installed has gone unused for 30+ days, asks Claude to offer clearing it; otherwise, if you have not answered the starter-pack picker yet, tells Claude to run the chef's onboarding routine. Onboarding comes up at most once every 30 days until you answer; the hook as a whole fires at most once per cooldown window (24 hours). |
| `omakase-repetition.mjs` | `PostToolUse` (Bash + edits; Skill/Read for usage tracking) | Tracks command workflows (single commands **and** multi-step chains via n-gram detection) **and documents**: the same one edited again (`edit:<name>`, counted once per session) or a new numbered or dated one (`quiz1.txt`, `quiz2.txt`, `quiz3.txt`), in one **cross-session** file with timestamps; when a task recurs 3× within a rolling window, nudges Claude to find a matching skill. Primitive tools (`grep`, `cut`, `find`, …) and VCS/build plumbing (`git status`, `npm run`, `gh pr`, …) are filtered out, so only whole tasks trigger it. Code files and similar requests typed in chat are not counted. Stays silent if no catalog is available. |
| `omakase-suggest.mjs` | `UserPromptSubmit` | Stays silent unless a prompt asks for work a **trusted** skill does (human-verified, a pick for a role, or made by Anthropic) and you don't have it, or the prompt says you keep doing something by hand ("I keep doing…", "매주 …정리해야 해"). One stray matching word never qualifies; a skill shown once isn't shown again for 30 days. |

Each kind of nudge appears at most once per session, three in total. To turn them all off, set `OMAKASE_NUDGES_PER_SESSION=0`. [`docs/hooks.md`](docs/hooks.md) lists every limit and the optional local trace.

<details>
<summary>Register the hooks by hand (manual install only)</summary>

Register them in your Claude Code `settings.json` (the installer prints this block with your real paths filled in):

```json
{
  "hooks": {
    "SessionStart": [
      { "hooks": [
        { "type": "command", "command": "node ~/.claude/hooks/omakase/omakase-session-start.mjs" }
      ] }
    ],
    "PostToolUse": [
      { "matcher": "Bash|Edit|Write|MultiEdit|NotebookEdit", "hooks": [
        { "type": "command", "command": "node ~/.claude/hooks/omakase/omakase-repetition.mjs" }
      ] },
      { "matcher": "Skill|Read", "hooks": [
        { "type": "command", "command": "node ~/.claude/hooks/omakase/omakase-repetition.mjs", "async": true }
      ] }
    ],
    "UserPromptSubmit": [
      { "hooks": [
        { "type": "command", "command": "node ~/.claude/hooks/omakase/omakase-suggest.mjs" }
      ] }
    ]
  }
}
```

</details>

## Catalog

*Where the ingredients come from.*

**Search that speaks your language.** `find_skill` ranks the catalog with a **character n-gram index** (it matches Korean inflections like `크롤링해서` without a particle table), then returns 15 one-line candidates and lets **Claude rerank them by reading the descriptions** — so a query like `웹사이트 크롤링` or "scrape a site" both land on the right web-scraping skill, even when its description is in the other language. Search only has to surface the answer somewhere in the top few; Claude (already in the loop) picks the best fit — no extra model at serving time.

```
   Claude Code
   ┌────────────────┐           ┌──────────────────────┐
   │ omakase-chef   │           │ claude-omakase MCP   │
   │ SKILL.md       │ calls ──▶ │ server (stdio)       │
   │ (the behavior) │           │ (registry + install) │
   └────────────────┘           └──────────────────────┘
                                           │
                                           │ fetched at build time
                                           ▼
   ┌─────────────────────────────────────────────────┐
   │ Daily federated catalog                         │
   │ ├── handpicked/        verified seeds + overlay │
   │ ├── skills-sh          install leaderboard      │
   │ ├── anthropic-repos    Anthropic's own skills   │
   │ ├── skillsmp           public marketplace       │
   │ └── github-skills      GitHub SKILL.md search   │
   └─────────────────────────────────────────────────┘
```

The catalog is federated from multiple sources in CI. Adapters generate entries; a daily CI job rebuilds the catalog and **publishes it to the repo's `catalog` branch once the catalog contract passes** (see [`docs/automation.md`](docs/automation.md)); the `catalog.json.gz` on `main` is a release-time snapshot used as the offline fallback. **You never reinstall to get new skills:** the server follows the published catalog (at most one request per 6 hours to `raw.githubusercontent.com`, with no download when nothing changed; set `CLAUDE_OMAKASE_CATALOG_URL=off` to stay on the bundled copy). The plugin pins its matching MCP server version in `.mcp.json` so hooks, skill, and server stay in sync when you run `claude plugin update omakase@omakase`. It never scrapes upstream sources on your machine.

| Adapter | Source | Notes |
|---|---|---|
| `handpicked` | `handpicked/*.json` in this repo | Manually audited, `verified: true` |
| `skills-sh` | [skills.sh](https://skills.sh) leaderboard | The only source with a **per-skill** popularity signal (install count); requires `GITHUB_TOKEN` during catalog builds |
| `anthropic-repos` | Anthropic's own GitHub repositories | Every skill in them, including work skills for legal, HR, finance and sales |
| `skillsmp` | [skillsmp.com](https://skillsmp.com) | Public marketplace, expanded daily in CI via category + intent seeds |
| `github-skills` | GitHub code search | Public `SKILL.md` files, requires `GITHUB_TOKEN` during catalog builds |

Only real Claude Code skills (entries with a resolvable `SKILL.md`) are kept — `build:catalog --probe` prunes anything that 404s. The build then **collapses duplicates** (the same file found by two sources, and mirror repos re-hosting an identical skill), fills in repo stars, and protects itself: each run is treated as a *sample* of its sources, so entries it didn't return are kept until their URL dies or they go unseen for a year — a source that fails loses nothing — and a result more than 30% smaller than the last catalog is refused.

**Skills install as whole directories.** Most skills point at scripts and reference files beside `SKILL.md`. For community skills, `install_skill` lists the skill's directory on GitHub at install time and mirrors every file (bounded: 1,000 files / 10 MiB; nothing is executed). Human-verified entries install exactly the audited files and nothing more. After federation, a build-time pass (`enrich:catalog`) asks an LLM for **English + Korean search synonyms** per skill and stores them on the entry, so search works in either language with no model at serving time.

Want to add a source? See `src/adapters/README.md` and run:

```bash
npm run scaffold:adapter -- <source-name>
```

## Privacy

Everything Omakase writes stays on your machine:

| Path | Contents |
|---|---|
| `$CLAUDE_CONFIG_DIR/skills/<id>/` (default `~/.claude/skills/<id>/`) | Installed skill files |
| `$CLAUDE_CONFIG_DIR/omakase-state/` | Local hook state (budget, repetition, suggestions, usage, pruning) |
| `$CLAUDE_CONFIG_DIR/omakase-state/queries.jsonl` | Opt-in query log (only with `CLAUDE_OMAKASE_QUERY_LOG=1`, see [`docs/hooks.md`](docs/hooks.md#query-log-opt-in-local-only)) |
| `~/.config/claude-omakase/profile.json` | Your profile (role, languages, tools) |
| `~/.local/share/claude-omakase/installed/` | Install receipts |
| `~/.local/share/claude-omakase/backups/` | Copies of skills you wrote or edited, saved before Omakase replaces or removes them. Never deleted automatically |
| `~/.local/share/claude-omakase/declined.json` | Permanently declined ("never recommend") skill ids |
| `~/.local/share/claude-omakase/onboarding.json`, `snoozed.json` | Whether you answered the starter pack; skills you said "not now" to this week |
| `~/.cache/claude-omakase/catalog.json` | Cached copy of the published catalog |

**Omakase itself never sends your files, messages or profile anywhere.** No telemetry. No accounts. Outbound calls happen only for: (1) the catalog refresh (a plain GET of the public `catalog.json` on GitHub, at most every 6 hours; `CLAUDE_OMAKASE_CATALOG_URL=off` disables it), (2) when you approve an install, the skill's directory listing (`api.github.com`) and file downloads, and (3) when drafting a new skill via `propose_new_skill`, existence checks against `registry.npmjs.org` / `pypi.org` for any install command referenced in the draft. What you share with Claude is still handled by Claude, and a skill made by someone else can go online when you use it.

## Trust & safety

Omakase installs third-party content into `~/.claude/skills/`, so it treats the
catalog as a supply-chain surface. Two things are **never** automated: marking an
entry `verified: true` (human audit only) and writing a skill to disk (you approve
every install). Catalog entries pass three automated gates — schema, install
resolvability, HTTPS-only sources — before they're trusted or merged.

Full trust boundary, the `verified` definition, auto-merge guardrails, and the
rollback path: [`docs/TRUST.md`](docs/TRUST.md).

## Develop

```bash
git clone https://github.com/gyuch-an02/claude-omakase
cd claude-omakase
npm install
npm run build              # bundle the server and its packages into dist/
npm run build:catalog -- --probe   # fetch adapters → catalog.json, drop dead SKILL.md URLs (about 30 minutes; add --adapter <name> for one source)
npm run enrich:catalog     # add EN/KO search synonyms (ANTHROPIC_API_KEY, or any OpenAI-compatible endpoint); CI does this daily for new entries
npm run typecheck          # type check without emitting
npm test                   # run all tests
```

CI runs the tests on Windows, macOS and Linux.

Register your local build with Claude Code:

```bash
claude mcp add --scope user omakase -- node /path/to/claude-omakase/dist/server.js
```

## Contributing

All contributions are welcome — from first-timers to seasoned TypeScript developers.

**Good first issues:** look for the [`good first issue`](https://github.com/gyuch-an02/claude-omakase/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22) label.

**Quick ways to contribute:**

- **New adapter:** `npm run scaffold:adapter -- <name>` → implement `fetch(): Promise<Entry[]>` → register in `src/adapters/index.ts` → PR.
- **New handpicked entry:** add a JSON file to `handpicked/` following the `Entry` shape in `src/types.ts`.
- **Bug or feature:** open an issue or PR — all contributions welcome.

See [`CONTRIBUTING.md`](CONTRIBUTING.md) for the full guide, including the PR checklist and local dev loop.

We follow the [Contributor Covenant](CODE_OF_CONDUCT.md). Please read it before participating.

## License

MIT. © 2026 Claude Omakase contributors.

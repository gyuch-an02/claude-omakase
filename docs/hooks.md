# Hook settings and local logs

The [README](../README.md#proactive-hooks) describes the three hooks. This page lists what you can tune and record. Everything here stays on your machine.

## Limits

**Nudge budget, per kind.** Each kind of unprompted nudge gets its own allowance per session, so a weak prompt suggestion can't use up the turn a real repetition hint needed:

| Kind | Per session | Env |
|---|---|---|
| prompt suggestion, or a prompt that says a chore recurs (`omakase-suggest`) | 1 | `OMAKASE_SUGGEST_PER_SESSION` |
| repetition hint (`omakase-repetition`) | 1 | `OMAKASE_REPETITION_PER_SESSION` |
| session start (onboarding or prune, `omakase-session-start`) | 1, shared by both; does not use up the two above | — (plus a 24 h cooldown; onboarding at most every 30 days until the picker is answered) |
| **all kinds together** | **3** | `OMAKASE_NUDGES_PER_SESSION` |

`OMAKASE_NUDGES_PER_SESSION=0` turns every nudge off (useful for bot or scheduled sessions); `=1` brings back the old single shared budget, where the first nudge of any kind wins. A per-kind value of `0` turns off just that kind. There is no daily cap unless you set one (`OMAKASE_NUDGES_PER_DAY`, a rolling 24 h cap over all kinds). Measure it on your own history with `node scripts/eval-suggest.mjs` (replays `~/.claude/history.jsonl` locally and prints what would have fired; `--table` compares the old shared budget with the per-kind one, with and without onboarding replayed; `--table-day` compares per-session caps 1–3 with and without a 3/day cap).

**What the prompt hook offers.** It reads your message once, on your machine, without a model, and stays silent unless you ask for a piece of work that a trusted skill does, such as "review this contract" or "이 데이터로 그래프 그려줘". Trusted means a role pick (`profiles/`), a human-verified skill, or a skill from Anthropic's own `skills` and `knowledge-work-plugins` repositories; installs and stars do not count. The message must hold a request, and the thing the skill works on must be its object. For role picks the thing may also have been said before: "A supplier sent us an NDA. Can you go through it?" Questions, code edits ("fix", "rename", "바꿔줘") and sentences with code words in them do not count.

Claude does your request first and then asks. Nothing is installed without your yes. A skill you already have, under any publisher's name, is not offered.

Measured on [labelled prompts](../evals/offers/prompts.json) in English and Korean, each as a new user (`node evals/offers/eval-offers.mjs --split blind`). The 136 blind prompts were written by a model that saw neither the rule nor the catalog, labelled before the run by another that saw only the list of trusted skills, and run once after the rule was frozen:

| | Fitting skill offered | Offers that fit | Offers where silence was right |
|---|---|---|---|
| 277 tuning prompts | 62 of 116 | 62 of 67 | 4 of 161 |
| 136 blind prompts | 19 of 66 | 19 of 21 | 0 of 70 |

So it misses about seven of ten chances, and about one offer in ten does not fit. With 21 offers that last number is rough. The two wrong ones: a PDF skill for "go through the pdf and draft the review" of a manuscript, and a colour-theme skill for a landing page.

**What counts as repetition.** Three times within 14 days, any of these:

- the same shell command, or the same chain of commands
- the same document (`.md`, `.txt`, `.docx`, `.xlsx`, …) edited in different sessions
- a new file in a numbered or dated series, such as `quiz1.txt`, `quiz2.txt`, `quiz3.txt`

Code files and repeated similar requests in chat are not counted. Saying "I keep doing this by hand" once is enough; the prompt hook handles that.

Tunable via env vars: `OMAKASE_SUGGEST_PER_SESSION` (default 1), `OMAKASE_REPETITION_PER_SESSION` (default 1), `OMAKASE_NUDGES_PER_SESSION` (default 3 over all kinds; 0 = off) and `OMAKASE_NUDGES_PER_DAY` (default unset = no daily cap; a number turns on a rolling 24 h cap) for the nudge budget; `OMAKASE_SESSION_COOLDOWN_HOURS` (default 24), `OMAKASE_REPETITION_THRESHOLD` (default 3), `OMAKASE_REPETITION_WINDOW_DAYS` (default 14), `OMAKASE_SUGGEST_REPEAT_DAYS` (default 30). All are local-only — no network, no telemetry.

## Measuring it

Set `OMAKASE_TRACE=1` and every hook run, and every `find_skill` / `install_skill` / `offer_skill` / `recommend_skills` call of the MCP server, appends one JSON line to `~/.claude/omakase-state/trace.jsonl` (rotated to `trace.1.jsonl` at `OMAKASE_TRACE_MAX_BYTES`, default 2 MB). Prompts are never written: only their length and a 16-hex SHA-256 prefix; the working directory is stored as a 10-hex hash. `find_skill` queries are stored verbatim: they are search keywords Claude wrote, but Claude may copy words from your request into them. Nothing leaves the machine. Summarize with `node scripts/trace-report.mjs` (calls and latency per hook and registration path, branch counts, double registration, `find_skill` queries, nudge → search → install). To turn it on, add it to the `env` block of the settings file Claude Code actually reads:

```json
{ "env": { "OMAKASE_TRACE": "1" } }
```

## Query log (opt-in, local only)

To see what Claude actually types into `find_skill` and replay it in the evals, set `CLAUDE_OMAKASE_QUERY_LOG=1` in the MCP server's environment (e.g. `"env": { "CLAUDE_OMAKASE_QUERY_LOG": "1" }` in its `mcpServers` entry). It is off by default. Each `find_skill` and `recommend_skills` call (when it searches) adds one line to `$CLAUDE_CONFIG_DIR/omakase-state/queries.jsonl` with the time, an id of the server process (one per session), the query, and the returned ids with rank and score. Each `install_skill` (and an install made from `offer_skill` or the starter-pack picker) adds a line with the id and whether it succeeded. The file is created readable by you only, moves to `queries.jsonl.1` past 2 MB (one old copy kept), and is never sent anywhere. **The query is written by Claude from your conversation, so it can contain parts of what you typed.** Delete the files to clear it.

`node scripts/query-log.mjs` summarizes the log (sentence vs keyword queries, Korean/English/mixed, zero-result rate, search → install). `--export cases.json` writes the distinct queries in a label-ready form for the false-positive contrast set, and `node --import tsx scripts/query-log.mjs --eval cases.json` replays the ones you labeled ([`evals/judges/DESIGN.md`](../evals/judges/DESIGN.md) §12).

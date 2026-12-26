---
name: quick-review
description: Reviews a code change or file and lists only real problems (bugs, security, performance), one line each with a severity. Use when the user says "review this code", "review my diff", "check this code", "quick review", "코드 리뷰해줘" or "이 코드 좀 봐줘". For code only, not essays or documents.
---

# Quick Review

Give a fast, focused code review. No praise, and nothing outside the change.

## What to review

What the user pointed to. If they named nothing, use the uncommitted changes (`git diff HEAD`, plus new files), or the last commit if there are none. Say which one you reviewed.

Read the whole change first, then the code around it: a line that looks wrong is often handled by its caller, and a line that looks fine can break one.

## Output

One finding per line, most serious first, in the user's language:

```
path/file.ts:42: 🔴 bug: crashes when `user` is undefined (logged-out visitors). Add a guard.
path/file.ts:67: 🟡 perf: compiles the regex on every call. Move it outside the function.
path/file.ts:81: 🔵 naming: `data` holds user records. Call it `userRecords`.

3 issues (1 bug, 1 perf, 1 naming)
```

- 🔴 **bug / security**: wrong results, a crash, lost data or an opening for an attacker
- 🟡 **perf / logic**: works today, will hurt under real use
- 🔵 **naming / simpler**: only when it would mislead the next reader

## Rules

- Report what you can explain: which input or situation goes wrong, and how to fix it. If you are not sure, say so in the line.
- Skip formatting and personal taste. Mention missing tests only for code where a mistake is costly.
- If you find nothing, say "No problems found" and what you read. Do not invent findings.
- Do not change the code unless the user asks.

---
name: write-a-skill
description: Turns a task the user keeps repeating into a skill Claude can reuse, by asking a few questions and writing the SKILL.md. Use when the user says "write a skill", "create a skill", "make this a skill", "turn this into a skill", "스킬 만들어줘" or "이거 스킬로 만들어줘".
---

# Write a Skill

A skill is a short set of instructions Claude follows whenever a certain task comes up. Help the user write one. They may never have written code, so keep the talk about their task and handle the file yourself.

## Steps

1. **Learn the task.** Ask only what the conversation has not told you: what they start from, what the finished result looks like, and what they would say to ask for it. If they just did the task with you, use that.
2. **Agree on it.** Say in a few plain sentences what the skill will do. Adjust until they say yes.
3. **Write the `SKILL.md`** as described below, in the user's language.
4. **Save it.** If the `omakase.propose_new_skill` tool is available, pass the text as `draft_body`; it checks the file and never overwrites a skill. Otherwise save it as `skills/<name>/SKILL.md` in the user's Claude folder (`$CLAUDE_CONFIG_DIR` if set, else `~/.claude`), and check first that no skill has that name.
5. **Try it now** on a real example. In Claude Code a new skill works in the same session; if it does not show up, run `/reload-skills`. Other apps may need a new session. Fix whatever felt off.

## What the file looks like

```markdown
---
name: friday-summary-email
description: "Turns the week's meeting notes into a summary email. Use when the user says 'Friday summary' or pastes meeting notes to share with the team."
---

# Friday summary email

1. Ask for this week's notes if they are not in the conversation.
2. Pull out decisions, tasks (who, by when) and open questions. Mark a missing name or date as "to confirm".
3. Write an email of at most 200 words: decisions first, then tasks, then questions.
4. Show the draft. Send nothing without a yes.
```

- **name**: lowercase English letters, numbers and hyphens, the same as the folder.
- **description**: Claude reads only this line when deciding whether to use the skill, so say what it does and when, with the words the user would really say. Keep it in double quotes: a bare colon breaks the file.
- **Body**: the steps, what a good result looks like, and what to ask before doing.

## Keep it good

- One skill, one task. Under 200 lines; put long reference material in a separate file next to it and say when to read it.
- Write down what Claude could not guess: the user's format, names, limits and preferences.
- Add a script or command only when the task needs one.
- Leave passwords, keys and personal data out of the file.

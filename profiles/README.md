# profiles/

Role-based recommendation defaults. When the starter-pack picker opens, the entries of the user's role come first (`src/role-picks.ts`).

Adding a role takes one JSON file here and one entry in `WORK` in `src/role-picks.ts`:

- One JSON file per role, named `<role-slug>.json`.
- File shape:

```json
{
  "role": "researcher",
  "label": "Research and papers · 연구, 논문",
  "match": ["researcher", "phd", "연구원"],
  "recommend": ["k-dense-ai-scientific-agent-skills-skills-paper-lookup-skill-md"],
  "skip": ["quick-review"],
  "titles": { "k-dense-ai-scientific-agent-skills-skills-paper-lookup-skill-md": "Find papers · 논문 찾기" },
  "evidence": [
    {
      "match": ["phd"],
      "source": "https://github.com/K-Dense-AI/scientific-agent-skills",
      "note": "paper-lookup searches PubMed, arXiv and other scholarly APIs without credentials."
    }
  ]
}
```

- `role` is also a value of `set_profile`'s `role_group`. Claude picks the group itself; `match` is the fallback when it does not.
- The TUI asks with nine broader groups (`WORK` in `src/role-picks.ts`). Add a new role to one of them, or give it its own line; a test fails otherwise.
- `label`: the group in plain words, English · Korean, for people choosing it in a menu.
- `match`: English and Korean terms looked up as whole words in `profile.role` and `profile.occupation` (Korean terms may carry a particle). Where terms overlap the longest wins. A role that matches nothing gets `everyday`; `developer` only applies when no narrower role does.
- `recommend`: two to four catalog entry ids. Install each one first: every file its `SKILL.md` needs must arrive (a link to a plugin's `CONNECTORS.md` may be missing), and it must be useful on its own in Claude Code without a paid account. A test fails when an id is missing from the committed catalog.
- `skip` (optional): starter-pack ids that make no sense for this role.
- `titles` (optional): plain picker titles, English · Korean, for ids whose catalog name says little ("docx").
- `evidence` (optional): one source link plus the terms it supports. Keep notes short.

Add new roles via PR, one role each: the JSON file and the `WORK` entry.

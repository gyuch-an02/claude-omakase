# profiles/

Role-based recommendation defaults. When the starter-pack picker opens and the user's saved role matches one of the files here, its entries come first (`src/role-picks.ts`).

This is a low-effort knob the community can extend without touching code:

- One JSON file per role, named `<role-slug>.json`.
- File shape:

```json
{
  "role": "data-scientist",
  "match": ["data", "scientist", "ml", "research"],
  "recommend": ["jupyter-notebook", "openai-docs"],
  "evidence": [
    {
      "match": ["data", "scientist", "ml"],
      "source": "https://storage.googleapis.com/kaggle-media/surveys/Kaggle%20State%20of%20Machine%20Learning%20and%20Data%20Science%20Report%202022.pdf",
      "note": "Kaggle's DS/ML survey is representative of data science and machine learning tooling."
    }
  ]
}
```

`match` is a list of terms looked up as whole words in `profile.role` and `profile.occupation` (Korean terms may carry a particle). `recommend` is a list of catalog entry ids. Ids missing from the catalog are skipped at runtime, and a test fails when one is missing from the committed snapshot.

`evidence` is optional but encouraged for role defaults. Use it to justify why each match term belongs in the profile. Keep notes short: one source link plus the exact terms it supports is enough.

Add new roles via PR. Each PR adds one file, easy to review.

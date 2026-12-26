import { z } from "zod";
import * as profileLib from "../profile.js";
import * as onboarding from "../onboarding.js";
import { ROLE_GROUPS, rolePicks } from "../role-picks.js";
import type { Profile } from "../types.js";

export const setProfileInput = z.object({
  role: z
    .string()
    .optional()
    .describe("Short label for the user's role (e.g. 'backend engineer', 'data scientist', 'researcher')."),
  occupation: z
    .string()
    .optional()
    .describe("More specific job title or area (e.g. 'ML infrastructure', 'frontend', 'DevOps')."),
  role_group: z
    // The advertised schema is a list; a lone string is accepted too.
    .preprocess((v) => (typeof v === "string" ? [v] : v), z.array(z.enum(ROLE_GROUPS)).min(1))
    .optional()
    .describe(
      "The groups closest to the user's work, judged by you from what they said in any language. Usually one; several when they do several jobs. They decide which starter skills they see. " +
        "Always send it together with role. Use ['everyday'] for jobs no other group covers (nurse, teacher, student, office work)."
    ),
  quiet: z
    .boolean()
    .optional()
    .describe("true when the user asks for no more skill suggestions (\"stop suggesting add-ons\"); false when they want them back."),
  languages: z
    .array(z.string())
    .optional()
    .describe("Programming languages or tools the user works with daily (e.g. ['Python', 'TypeScript', 'SQL'])."),
  ides: z
    .array(z.string())
    .optional()
    .describe("Editors or IDEs the user works in (e.g. ['Claude Code', 'VS Code', 'Cursor', 'Jupyter'])."),
  tools: z
    .array(z.string())
    .optional()
    .describe("Key tools or platforms (e.g. ['GitHub', 'Notion', 'AWS', 'dbt'])."),
  usecases: z
    .array(z.string())
    .optional()
    .describe("Recurring workflows or use cases (e.g. ['code review', 'data analysis', 'writing docs'])."),
});

export const setProfileDescription = `Save the user's profile so future recommend_skills calls return better matches.

When to call:
  - First session: after asking "what kind of work do you do?" — call this with their answer, as role plus role_group.
  - User updates their role or tools ("I switched to Python" / "I'm now doing data work").
  - User explicitly asks to update their profile.
  - User asks you to stop suggesting skills: send quiet: true, and tell them they can still ask for one anytime.

Only include fields the user actually mentioned. Omit fields to leave them unchanged.
Returns the updated profile so you can confirm it back to the user in one sentence.`;

export async function handle(args: z.infer<typeof setProfileInput>) {
  const existing = await profileLib.load();
  // Without an earlier role, the groups were ticked in the TUI and still hold.
  const roleChanged = !!existing.role && args.role !== undefined && norm(args.role) !== norm(existing.role);
  const merged: Profile = {
    ...existing,
    // The old group described the old role.
    ...(roleChanged ? { role_group: undefined } : {}),
    ...(args.role_group !== undefined ? { role_group: args.role_group } : {}),
    ...(args.role !== undefined ? { role: args.role } : {}),
    ...(args.quiet !== undefined ? { quiet: args.quiet } : {}),
    ...(args.occupation !== undefined ? { occupation: args.occupation } : {}),
    ...(args.languages !== undefined ? { languages: args.languages } : {}),
    ...(args.ides !== undefined ? { ides: args.ides } : {}),
    ...(args.tools !== undefined ? { tools: args.tools } : {}),
    ...(args.usecases !== undefined ? { usecases: args.usecases } : {}),
  };
  await profileLib.save(merged);
  // Other work means other picks: offer the starter pack once more.
  if (rolePicks(merged).join() !== rolePicks(existing).join()) onboarding.reopen();
  return { ok: true, profile: merged };
}

function norm(role: string | undefined): string {
  return (role ?? "").trim().toLowerCase();
}

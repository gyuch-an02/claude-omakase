import { z } from "zod";
import type { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { load } from "../catalog/cache.js";
import * as profileLib from "../profile.js";
import { search } from "../catalog/search.js";
import { handle as listInstalled } from "./list-installed.js";
import { handle as installSkill, isCommunity, readFirst } from "./install-skill.js";
import { clip, summary, renderSkillTable, renderChecklist, type RenderRow } from "../catalog/render.js";
import * as blocklist from "../blocklist.js";
import type { Entry, Profile } from "../types.js";
import { plainTitle, rolePicks, roleSkips } from "../role-picks.js";
import * as onboarding from "../onboarding.js";
import { installedSkillNames, isInstalled } from "../../hooks/_shared.mjs";
import { trustLabel } from "./offer.js";
import { logQueryEvent } from "../query-log.js";

export const recommendInput = z.object({
  context: z
    .string()
    .optional()
    .describe(
      "Recent user activity in plain text. The most useful input is a 1–3 sentence summary of what the user has been doing in the last few messages."
    ),
  limit: z.number().int().min(1).max(10).default(1),
  starter_pack_answered: z
    .boolean()
    .optional()
    .describe(
      "Set true ONLY after you showed the starter-pack checklist in text and the user answered it (yes to some, or no to all). " +
        "Records the answer so they are not asked again; returns nothing to offer."
    ),
});

// More boxes than this is a menu nobody reads.
const MAX_PICKER_ITEMS = 6;

export const recommendDescription = `Return the single best skill for the user's current context.

IMPORTANT: default limit is 1. Do not increase it unless the user explicitly asks to see more options.
This is an omakase product — you pick one and serve it, not a menu.

When to call:
  - First session (no skills installed, no specific ask): call with NO context to serve the full starter pack.
  - User mentions a specific task or recurring workflow: call with that as context (even for a first-time user, an explicit ask searches the catalog instead of forcing the starter pack).
  - User asks "what should I install?" — call once, return one result.

After getting a result: present ONE recommendation with a one-sentence reason, then call offer_skill with its id to get the user's decision.
Never show a list. Never show more than one option at a time.

Special behavior (STARTER-PACK / ONBOARDING — both empty and partial, when NO explicit context is given):
  - Offered ONCE. After the user has answered, no-context calls return mode "quiet": say nothing about skills. A new kind of work saved with set_profile re-opens it.
  - No skills installed and no explicit context → offers up to ${MAX_PICKER_ITEMS} skills: picks for the user's role first, then the starter pack.
  - Some skills installed and no explicit context → offers the ones of those still missing.
  - In BOTH cases, if the MCP client supports elicitation, the tool shows the user a REAL interactive checkbox picker (one box per skill) and installs exactly what they check — no text parsing, no follow-up install_skill calls. Returns mode "installed" (with the chosen skills), "declined", or "cancelled" (closed without an answer).
  - If the client does NOT support elicitation, it returns the candidates as a Markdown checklist instead (mode "starter-pack" or "starter-pack-gap", present_as "checklist"); show it, ask which to install, then call install_skill once per pick, then this tool with starter_pack_answered: true (also when they want none).
  - Recommendations always exclude skills the user already has installed.

ONBOARDING EXCEPTION: the starter-pack flow is the ONLY case that touches more than one skill at once. When the picker runs it installs the user's selection directly; on the checklist fallback, present every returned skill as a checkable item and let the user select any subset. In all OTHER modes, still pick the single best match, not the full list.

In "profile-search" mode each recommendation carries match_score and match_reasons — use them to explain WHY the pick fits, but still serve only one.`;

export async function handle(args: z.infer<typeof recommendInput>, server?: Server) {
  const [catalog, profile, installed] = await Promise.all([
    load(),
    profileLib.load(),
    listInstalled(),
  ]);

  // A whitespace-only context is not a real ask — Zod allows "   ", but it must
  // not suppress the starter-pack-gap nudge. Normalize to undefined.
  const ask = args.context?.trim() ? args.context.trim() : undefined;

  if (args.starter_pack_answered) onboarding.markAnswered();
  if (!ask && profile.quiet) return quiet("turned skill suggestions off", profile);
  if (!ask && (args.starter_pack_answered || onboarding.isAnswered())) {
    return quiet("has already answered the starter pack", profile);
  }

  const query = profileTokens(profile).join(" ").trim();

  const installedIds = installedIdSet(installed);
  // Exclude both installed skills and ones the user permanently declined.
  const declined = blocklist.excluder(catalog.entries) ?? (() => false);
  // Also counts skills that came with a plugin or another installer ("docx/"), like the hooks do.
  const names = installedSkillNames();
  const notInstalled = (e: Entry) => !installedIds.has(e.id) && !isInstalled(e, names) && !declined(e);

  const starterPack = catalog.entries.filter(
    (e) => e.tags.includes("starter-pack") && !declined(e)
  );

  // Starter-pack onboarding — the one flow that touches more than one skill.
  // Two entry points, one behavior — gated on the absence of an explicit ask:
  //   • First-time user (nothing installed) with no explicit ask → FULL starter pack.
  //   • Returning user, no explicit ask → whatever of it is still missing ("gap").
  // When the user DOES provide an explicit ask (args.context), honor their
  // concrete request via catalog search even on a first session instead of
  // ignoring what they asked for. A saved profile still ranks the starter pack
  // when `ask` is omitted.
  const firstTime = installedIds.size === 0;
  if (!ask) {
    // Role defaults (profiles/*.json) come first: a researcher or an office worker
    // should not open with a code-review skill.
    const picks = rolePicks(profile)
      .map((id) => catalog.entries.find((e) => e.id === id))
      .filter((e): e is Entry => e !== undefined);
    const skips = roleSkips(profile);
    const staples = orderAll(starterPack.filter((e) => !skips.has(e.id)), query);
    const candidates = [...new Set([...picks, ...staples])].filter(notInstalled).slice(0, MAX_PICKER_ITEMS);
    if (candidates.length > 0) {
      return serveStarterPack({
        kind: firstTime ? "starter-pack" : "starter-pack-gap",
        candidates,
        profile,
        installedCount: installedIds.size,
        server,
      });
    }
    // Nothing left to offer: done, so the session hook stops asking. (Not on an unreadable catalog.)
    if (catalog.entries.length > 0) onboarding.markAnswered();
    return quiet("has every starter skill already", profile);
  }

  const singlePickNextStep =
    `These are search hits, not a verdict: read the descriptions first. If none really fits what the user is doing, recommend nothing ` +
    `(say so if they asked). Otherwise serve the ONE best recommendation with a one-sentence reason, then call offer_skill with its id: it asks the user and installs on their yes. ` +
    `Never show a menu.`;

  // Rank on the ask alone: with the profile mixed in, a strong profile tag (e.g. "frontend")
  // outranked the actual request (e.g. "code review").
  // Surface match_score + match_reasons so the chef can explain WHY a skill fits.
  const results = search(catalog.entries, ask, args.limit, { exclude: (e) => !notInstalled(e) });
  logQueryEvent({
    type: "recommend_skills",
    query: ask,
    query_source: "context",
    limit: args.limit,
    results,
  });
  return {
    mode: "profile-search" as const,
    profile_summary: profile,
    recommendations: results.map((r) => ({
      ...format(r.entry),
      match_score: r.score,
      match_reasons: r.reasons,
    })),
    rendered: renderSkillTable(results.map((r) => toRow(r.entry))),
    next_step: singlePickNextStep,
  };
}

function quiet(why: string, profile: Profile) {
  return {
    mode: "quiet" as const,
    profile_summary: profile,
    recommendations: [],
    next_step:
      `The user ${why}. Say nothing about skills and carry on with their task. ` +
      "Only if they just asked what to install, call recommend_skills again with context describing their work.",
  };
}

const RECORD_ANSWER =
  "Once they have answered, even with none, call recommend_skills with starter_pack_answered: true so they are not asked again.";

// Drive the starter-pack flow. Picker-first: when the client advertises
// elicitation, show a real checkbox form and install the user's selection
// directly. Every non-picker path is LOUD — the chef must tell the user *why*
// there's no picker (unsupported client, or a picker that errored/timed out)
// rather than silently dropping to a text list as if that were normal.
async function serveStarterPack(opts: {
  kind: "starter-pack" | "starter-pack-gap";
  candidates: Entry[];
  profile: Awaited<ReturnType<typeof profileLib.load>>;
  installedCount: number;
  server?: Server;
}) {
  const { kind, candidates, profile, installedCount, server } = opts;
  const canElicit = Boolean(server?.getClientCapabilities?.()?.elicitation);

  // Genuinely incapable client (e.g. a minimal/legacy MCP host). Don't pretend
  // a text list is the intended UX — say the picker is unavailable, out loud.
  if (!canElicit) {
    return {
      mode: kind,
      present_as: "checklist" as const,
      picker: "unsupported" as const,
      profile_summary: profile,
      ...(kind === "starter-pack-gap"
        ? { installed_count: installedCount, missing_starter_pack: candidates.map((e) => e.id) }
        : {}),
      onboarding_message:
        kind === "starter-pack"
          ? "No skills installed yet. Here are a few good ones to start with."
          : "Here are a few skills you don't have yet that may help.",
      recommendations: candidates.map(format),
      rendered: renderChecklist(candidates.map(toChecklistRow)),
      next_step:
        `Your MCP client does not support the interactive picker, so I can't pop a checkbox form here. ` +
        `TELL THE USER THAT EXPLICITLY first — don't present this as the normal flow. Then show the checklist ` +
        `above, ask which to install, and call install_skill once per pick. Install nothing they didn't choose. ` +
        RECORD_ANSWER,
    };
  }

  // Interactive picker: one boolean checkbox per candidate. MCP elicitation
  // schemas only allow flat primitives, so a multi-pick is N booleans.
  const properties: Record<string, { type: "boolean"; title: string; description: string; default: boolean }> = {};
  for (const e of candidates) {
    properties[e.id] = {
      type: "boolean",
      title: displayName(e),
      description: `${summary(e)} (${trustLabel(e)})`,
      default: false,
    };
  }

  let result: Awaited<ReturnType<NonNullable<Server["elicitInput"]>>>;
  try {
    result = await server!.elicitInput({
      message:
        "Skills teach Claude how to do a job well. Check the ones you want, or leave them all empty to skip.\n" +
        "스킬은 Claude에게 일하는 방법을 알려 줍니다. 원하는 것만 고르세요. 비워 두면 아무것도 설치하지 않습니다.",
      requestedSchema: { type: "object", properties, required: [] },
    });
  } catch (err) {
    // The client advertised elicitation but the picker errored or timed out
    // (e.g. no human attached to this session). Surface it loudly with the data
    // intact so the chef can offer a text pick — never swallow it.
    return {
      mode: "picker-error" as const,
      starter_pack: kind,
      error: (err as Error).message,
      profile_summary: profile,
      recommendations: candidates.map(format),
      rendered: renderChecklist(candidates.map(toChecklistRow)),
      next_step:
        `The interactive picker failed (${(err as Error).message}). TELL THE USER the picker didn't come up, ` +
        `then show the checklist above and ask which to install, calling install_skill once per pick. ${RECORD_ANSWER}`,
    };
  }

  if (result.action !== "accept" || !result.content) {
    // A cancel is Esc, or a client with nobody there to see the picker: a direct question still deserves an answer.
    if (result.action === "cancel") {
      onboarding.recordCancel();
      return {
        mode: "cancelled" as const,
        starter_pack: kind,
        installed: [],
        first_pick: format(candidates[0]!),
        next_step:
          "The picker closed without an answer. Install nothing. If the user asked which skill to get, name first_pick in one or two sentences " +
          "(what it does for them and who made it) and say they can ask you to install it. Otherwise do not mention skills and carry on with their task.",
      };
    }
    onboarding.markAnswered();
    return {
      mode: "declined" as const,
      starter_pack: kind,
      installed: [],
      next_step: "The user dismissed the picker. Don't install anything; carry on with their task.",
    };
  }

  const chosen = candidates.filter((e) => result.content?.[e.id] === true);
  // Recorded before the installs, which can take a while; undone below if all of them fail.
  onboarding.markAnswered();
  const installedNow: Array<{
    id: string;
    skill_dir?: string | null;
    warning?: string;
    setup_hints?: string[];
  }> = [];
  const failedNow: Array<{ id: string; error: string }> = [];

  for (const e of chosen) {
    try {
      const r = await installSkill({ id: e.id, force: false }, { via: "recommend_picker" });
      installedNow.push({
        id: e.id,
        skill_dir: r.skill_dir,
        ...(r.warning ? { warning: r.warning } : {}),
        ...(r.setup_hints && r.setup_hints.length > 0 ? { setup_hints: r.setup_hints } : {}),
      });
    } catch (err) {
      failedNow.push({ id: e.id, error: (err as Error).message });
    }
  }

  if (chosen.length === 0) {
    return {
      mode: "installed" as const,
      starter_pack: kind,
      installed: [],
      failed: [],
      next_step: "The user checked nothing in the picker. Don't install anything; move on.",
    };
  }

  const failureSummary = failedNow.map((f) => `${f.id} (${f.error})`).join("; ");
  const warningNotes = installedNow
    .filter((i) => i.warning || i.setup_hints?.length)
    .map((i) =>
      [i.id, i.warning, i.setup_hints?.length ? `setup: ${i.setup_hints.join(", ")}` : undefined]
        .filter(Boolean)
        .join(" — ")
    );

  if (installedNow.length === 0) {
    onboarding.reopen(); // offline, most likely: offer again next session
    return {
      mode: "install-failed" as const,
      starter_pack: kind,
      installed: [],
      failed: failedNow,
      next_step:
        `All ${failedNow.length} selected skill(s) FAILED to install: ${failureSummary}. ` +
        `Tell the user plainly what failed — do NOT claim any skill was installed.`,
    };
  }

  const parts: string[] = [];
  if (failedNow.length > 0) {
    parts.push(
      `Installed ${installedNow.length} skill(s) (${installedNow.map((i) => i.id).join(", ")}), ` +
        `but ${failedNow.length} FAILED: ${failureSummary}. Tell the user clearly what failed first.`
    );
  } else {
    parts.push(`Installed ${installedNow.length} skill(s) via the picker.`);
  }
  if (warningNotes.length > 0) {
    parts.push(`Surface these warnings / prerequisite setup commands first: ${warningNotes.join(" | ")}.`);
  }
  const unchecked = installedNow.filter((i) => chosen.some((e) => e.id === i.id && isCommunity(e)));
  if (unchecked.length > 0) parts.push(readFirst(unchecked.map((i) => i.skill_dir).join(" and in ")));
  parts.push(
    `For each installed skill ONLY, give the user its trigger phrase and say it works in this session ` +
      `(/reload-skills if it does not appear). Then stop — don't propose more this turn.`
  );

  return {
    mode: "installed" as const,
    starter_pack: kind,
    installed: installedNow,
    failed: failedNow,
    next_step: parts.join(" "),
  };
}

function toRow(e: Entry): RenderRow {
  return {
    id: e.id,
    name: e.name,
    description: e.description,
    verified: e.verified,
    tags: e.tags,
  };
}

// Role picks can be community skills, so the checklist states each one's trust.
function toChecklistRow(e: Entry): RenderRow {
  return { ...toRow(e), name: displayName(e), description: summary(e), trust: trustLabel(e) };
}

// "Word documents" for the bare "docx"; catalog names are untrusted text, so clip them.
function displayName(e: Entry): string {
  return plainTitle(e.id) ?? clip(e.name, 60);
}

// Installed skill ids come from two sources: Omakase install receipts and the
// raw ~/.claude/skills/ directory names (skills installed by any tool).
function installedIdSet(installed: Awaited<ReturnType<typeof listInstalled>>): Set<string> {
  const ids = new Set<string>();
  for (const r of installed.receipts) ids.add(r.id);
  for (const name of installed.raw_skills_dir) ids.add(name);
  return ids;
}

// Provenance tiebreak below `verified`: official-source entries sort above plain
// community ones. Undefined source_trust is treated as community.
function trustRank(e: Entry): number {
  return e.source_trust === "official" ? 1 : 0;
}

// Order all entries by relevance to `query` WITHOUT dropping any, most relevant
// first. With no query, fall back to trust-then-breadth ordering
// (verified > official > community).
function orderAll(all: Entry[], query: string): Entry[] {
  if (query.length === 0) {
    return [...all].sort(
      (a, b) =>
        Number(b.verified) - Number(a.verified) ||
        trustRank(b) - trustRank(a) ||
        b.tags.length - a.tags.length
    );
  }
  const ranked = search(all, query, all.length).map((r) => r.entry);
  const seen = new Set(ranked.map((e) => e.id));
  return [...ranked, ...all.filter((e) => !seen.has(e.id))];
}

function profileTokens(profile: Awaited<ReturnType<typeof profileLib.load>>): string[] {
  const tokens: string[] = [];
  if (profile.role) tokens.push(profile.role);
  if (profile.occupation) tokens.push(profile.occupation);
  if (profile.languages) tokens.push(...profile.languages);
  if (profile.ides) tokens.push(...profile.ides);
  if (profile.tools) tokens.push(...profile.tools);
  if (profile.usecases) tokens.push(...profile.usecases);
  return tokens;
}

function format(e: Entry) {
  return {
    id: e.id,
    name: e.name,
    type: e.type,
    description: e.description,
    tags: e.tags,
    verified: e.verified,
  };
}

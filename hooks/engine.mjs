/**
 * Shared cross-agent hook evaluation engine — single source of truth for BOTH:
 *   - Claude Code CLI hooks (hooks/omakase-session-start.mjs, hooks/omakase-suggest.mjs)
 *   - Standard MCP Prompts (src/core/hooks.ts → src/server.ts)
 *
 * Pure ESM, zero non-builtin deps (must run as bare .mjs from ~/.claude/hooks/omakase/).
 */

import { join } from "node:path";
import {
  stateDir,
  loadJson,
  loadMap,
  writeStateAtomic,
  loadCatalogEntries,
  loadHookCatalogIndex,
  cleanText,
  declinedIds,
  isDeclined,
  isSnoozed,
  onboardingAnswered,
  loadProfile,
  installedSkillNames,
  hasTwin,
  findPrunableSkills,
  pruneFile,
  nudgeAllowed,
  recordNudge,
  recordPromptSkillUsage,
} from "./_shared.mjs";
import { pickForWork, MAX_PROMPT_CHARS } from "./retrieval.mjs";

const FRESH_SOURCES = new Set(["startup", "clear"]);
const MIN_PROMPT_CHARS = 12;
const MAX_SEEN = 500;
const DAY_MS = 24 * 60 * 60 * 1000;
const ONBOARDING_REPEAT_MS = 30 * DAY_MS;
// The user says a chore recurs. Narrow on purpose: it must sound like handwork
// ("I keep doing", "매주 ... 정리해야"), so "every day" alone never matches.
const RECURRING_RE = new RegExp(
  [
    "\\bI (always|constantly) have to (check|write|make|copy|fill|send|update|convert|format|prepare|create|enter|clean|sort|rename|move|type|review|go through)\\b",
    "\\bI (keep|am always|'m always) (doing|having to do|copying|writing|filling|converting|formatting|updating|renaming|typing)\\b",
    "\\b(every|each) (single )?(day|week|month|morning|(mon|tues|wednes|thurs|fri)day)\\b.*\\b(by hand|manually)\\b",
    "\\b(by hand|manually)\\b.*\\b(every|each) (time|single|day|week|month|morning)\\b",
    "(매일|매주|매달|매월|매번|(날|주|달)마다).*(손으로|수작업|일일이|(만들|작성|정리|입력|확인|복사|취합|보내)[^ ]*야)",
  ].join("|"),
  "i"
);
// Descriptions run to 2,400 characters and go into the user's context.
const MAX_DESCRIPTION = 300;
// The nudge could not be recorded (read-only state dir): silence beats repeating it on every prompt.
const UNSAVED = { shouldNudge: false, reason: "state-unwritable" };

function envNum(name, fallback) {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function loadSessionState(file) {
  const s = loadJson(file, {});
  return {
    lastNudgeAt: Number(s.lastNudgeAt) || 0,
    lastOnboardingAt: Number(s.lastOnboardingAt) || 0,
  };
}

/**
 * Evaluate SessionStart onboarding & stale-skill pruning.
 * When `commit` is true (default), persists cooldown / prune / nudge state atomically.
 */
export function evaluateSessionStart(ctx = {}) {
  const source = String(ctx.source ?? "startup");
  if (!FRESH_SOURCES.has(source)) {
    return { shouldNudge: false, reason: "not-fresh-source" };
  }

  const now = ctx.now ?? Date.now();
  const sessionId = String(ctx.sessionId || "default");
  const commit = ctx.commit !== false;
  const cooldownHours =
    ctx.cooldownHours !== undefined
      ? Math.max(0, Number(ctx.cooldownHours) || 0)
      : envNum("OMAKASE_SESSION_COOLDOWN_HOURS", 24);
  const cooldownMs = cooldownHours * 60 * 60 * 1000;

  const sessionFile = join(stateDir(), "session.json");
  const sessionState = loadSessionState(sessionFile);

  // Cooldown applies consistently to BOTH onboarding and pruning nudges.
  if (cooldownMs > 0 && now - sessionState.lastNudgeAt < cooldownMs) {
    return { shouldNudge: false, reason: "cooldown" };
  }

  const { starterPack: pack } = loadHookCatalogIndex();
  // Clearing the plates does not wait for a complete starter pack: someone who
  // skipped a staple still accumulates skills they stopped using. A brand-new
  // user has no 30-day-old installs, so onboarding still comes first for them.
  const starterPackIds = new Set(pack.map((e) => String(e.id).toLowerCase()));
  // No starter pack in sight (catalog unreadable) means staples can't be told
  // apart, and one must never be offered for removal.
  const prunable = pack.length > 0 ? findPrunableSkills(now, 30, { starterPackIds }) : [];
  const pFile = pruneFile();
  const pruneState = loadMap(pFile);
  const candidate = prunable.find((p) => {
    const lastOffered = Number(pruneState[p.id]) || 0;
    return now - lastOffered >= 30 * DAY_MS;
  });

  if (candidate && nudgeAllowed(sessionId, "prune", now)) {
    const additionalContext =
      `[omakase session-start] Prune check: The skill "${candidate.id}" was installed over 30 days ago ` +
      `and has been inactive for ${candidate.inactive_days} days. Before other work, ask the user in one gentle sentence: ` +
      `"You haven't used the '${candidate.id}' skill in over a month. Would you like to uninstall it (omakase.uninstall_skill id='${candidate.id}') ` +
      `to keep your workspace clean, or keep it?" If they choose to keep it, do nothing. Serve at most one nudge.`;

    if (commit) {
      if (!recordNudge(sessionId, "prune", now)) return UNSAVED;
      pruneState[candidate.id] = now;
      writeStateAtomic(pFile, pruneState);
      sessionState.lastNudgeAt = now;
      writeStateAtomic(sessionFile, sessionState);
    }

    return {
      shouldNudge: true,
      reason: "prune",
      type: "prune",
      skillId: candidate.id,
      additionalContext,
    };
  }

  // Not "are the staples installed?": the plugin bundles them, so every plugin
  // user would look onboarded. Refusing each staple for good is an answer too.
  const declined = declinedIds();
  if (onboardingAnswered() || (pack.length > 0 && pack.every((e) => declined.has(String(e.id))))) {
    return { shouldNudge: false, reason: "onboarding-answered" };
  }
  // Never answered: ask again once a month (cooldown 0 still means every start).
  if (cooldownMs > 0 && now - sessionState.lastOnboardingAt < ONBOARDING_REPEAT_MS) {
    return { shouldNudge: false, reason: "cooldown" };
  }
  if (!nudgeAllowed(sessionId, "onboarding", now)) {
    return { shouldNudge: false, reason: "budget" };
  }

  const profile = loadProfile();
  const role =
    profile.role || profile.occupation || profile.role_group?.length
      ? ""
      : "before omakase.recommend_skills, save what the user does with omakase.set_profile (role) if " +
        "they already said it (e.g. \"I'm a nurse\"); if they have not, ask one short question first. Then ";
  const additionalContext =
    "[omakase session-start] New session. If the user's first message asks for a specific skill or " +
    "describes recurring manual work ('every week I...'), skip onboarding: call omakase.find_skill with core " +
    "keywords in English and the user's language, and serve one matching pick. Otherwise run the omakase-chef " +
    `skill's *Session start* routine ONCE: ${role}call omakase.list_installed_skills and follow its \`next_step\` ` +
    "(starter pack: omakase.recommend_skills with NO context). At most one nudge; install nothing without " +
    "explicit approval.";

  if (commit) {
    if (!recordNudge(sessionId, "onboarding", now)) return UNSAVED;
    sessionState.lastNudgeAt = now;
    sessionState.lastOnboardingAt = now;
    writeStateAtomic(sessionFile, sessionState);
  }

  return {
    shouldNudge: true,
    reason: "onboarding",
    type: "onboarding",
    additionalContext,
  };
}

/**
 * Evaluate UserPromptSubmit: track skill usage and optionally emit one proactive
 * skill suggestion when an uninstalled, non-declined catalog skill clearly fits.
 */
export function evaluatePromptSubmit(ctx = {}) {
  const prompt = String(ctx.prompt ?? "").trim();
  const sessionId = String(ctx.sessionId || "default");
  const now = ctx.now ?? Date.now();
  const commit = ctx.commit !== false;
  const installed = installedSkillNames();

  if (commit) {
    recordPromptSkillUsage(prompt, installed, now);
  }

  // A Hangul syllable says about as much as two Latin letters: "계약서 검토해줘" is a whole request.
  if (prompt.length + (prompt.match(/[가-힣]/g) ?? []).length < MIN_PROMPT_CHARS) {
    return { shouldNudge: false, reason: "too-short" };
  }
  // Slash commands and `!` shell pass-throughs are instructions to the harness, not a description of work.
  if (prompt.startsWith("/") || prompt.startsWith("!")) {
    return { shouldNudge: false, reason: "command" };
  }

  // Budget first: tiny file lets us skip parsing the multi-MB catalog on most
  // prompts. Only the suggest allowance (and the session total) matter here —
  // an onboarding or repetition nudge earlier in the session does not block it.
  if (!nudgeAllowed(sessionId, "suggest", now)) {
    return { shouldNudge: false, reason: "budget" };
  }

  const { trusted } = loadHookCatalogIndex();
  if (trusted.length === 0) {
    return { shouldNudge: false, reason: "no-catalog" };
  }

  const repeatMs = envNum("OMAKASE_SUGGEST_REPEAT_DAYS", 30) * DAY_MS;
  const file = join(stateDir(), "suggest.json");
  const state = loadJson(file, {});
  const seen =
    state.seen && typeof state.seen === "object" && !Array.isArray(state.seen) ? state.seen : {};
  const declined = declinedIds();

  // Best match first, exclusions second: when the skill that fits is installed, refused
  // or just shown, the runner-up is a worse fit (ClickHouse for a Postgres user), not a substitute.
  const work = pickForWork(trusted, prompt);
  const top = work[0];
  const known =
    top &&
    // Any skill that fits this request as well as the best one will do, whoever made it.
    (work.some((w) => w.size === top.size && hasTwin(w.entry, installed)) ||
      isSnoozed(top.entry.id, now) ||
      now - (seen[top.entry.id] ?? 0) < repeatMs ||
      // The compact index leaves out most skills, whose names the twin rule needs.
      isDeclined(top.entry, declined, declined.size > 0 ? loadCatalogEntries() : []));
  const best = known ? null : top;
  if (!top && RECURRING_RE.test(prompt.slice(0, MAX_PROMPT_CHARS))) {
    if (commit && !recordNudge(sessionId, "suggest", now)) return UNSAVED;
    return {
      shouldNudge: true,
      reason: "recurring",
      type: "suggest",
      additionalContext:
        "[omakase suggest] The user says they do this work again and again. Do the request first. If it is a " +
        "repeatable computer task, call omakase.find_skill with core keywords in English and the user's language; " +
        "if one skill clearly fits, say why in ONE sentence and call omakase.offer_skill with its id; install only after a yes. If nothing fits, say nothing about it.",
    };
  }
  if (!best) {
    return { shouldNudge: false, reason: known ? "skipped" : "below-gate" };
  }

  if (commit) {
    if (!recordNudge(sessionId, "suggest", now)) return UNSAVED;
    seen[best.entry.id] = now;
    const ids = Object.keys(seen);
    if (ids.length > MAX_SEEN) {
      ids
        .sort((a, b) => seen[a] - seen[b])
        .slice(0, ids.length - MAX_SEEN)
        .forEach((id) => delete seen[id]);
    }
    writeStateAtomic(file, { seen });
  }

  const e = best.entry;
  const why = best.reasons.slice(0, 3).join(", ");
  const proof = e.verified
    ? "human-verified"
    : e.installs
      ? `${e.installs.toLocaleString("en-US")} installs on skills.sh`
      : e.titles
        ? "one of Omakase's role picks, not human-verified"
        : "from Anthropic's own repository, not human-verified";
  const full = cleanText(e.description);
  const description = full.length > MAX_DESCRIPTION ? `${full.slice(0, MAX_DESCRIPTION)}…` : full;
  const additionalContext =
    `[omakase suggest] The user's request looks related to: ${why}. ` +
    `An established skill (${proof}) matches and is NOT installed: "${cleanText(e.name)}" (id: ${cleanText(e.id)}) — ${description} ` +
    `Do the request first, with what you have. Then end the turn with the offer: ONE sentence on what the skill would ` +
    `add next time, and a call to omakase.offer_skill with its id; install only after a yes. Having done the work well ` +
    `yourself is no reason to skip it. If the skill is for a different job than this one, say nothing about it. ` +
    `Do not show a list; this is a single optional suggestion and the only one this session.`;

  return {
    shouldNudge: true,
    reason: "suggest",
    type: "suggest",
    skillId: e.id,
    additionalContext,
  };
}

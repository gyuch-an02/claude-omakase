import { z } from "zod";
import type { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { load as loadCatalog } from "../catalog/cache.js";
import { handle as installSkill } from "./install-skill.js";
import { githubFolder, willMirrorDirectory } from "../installer/code-skills.js";
import * as blocklist from "../blocklist.js";
import * as profileLib from "../profile.js";
import { isSnoozed, snooze } from "../snooze.js";
import { clip, summary } from "../catalog/render.js";
import type { Entry } from "../types.js";
import { installedSkillNames, isInstalled } from "../../hooks/_shared.mjs";

export const offerSkillInput = z.object({
  id: z.string().min(1).describe('Catalog entry id to offer (e.g. the best find_skill match). With decision "allow", the skill\'s name works too.'),
  decision: z
    .enum(["install", "not_now", "never", "allow"])
    .optional()
    .describe(
      "The user's decision. Omit to let the MCP client show an interactive picker (preferred). " +
        "Provide it after asking the user in text on clients without elicitation. " +
        '"allow" takes back an earlier "never" when the user asks for that; it installs nothing.'
    ),
});

export const offerSkillDescription = `Offer ONE found skill to the user and act on their choice: install / not now / never recommend.

When to call:
  - After find_skill picks a best match, to get the user's decision interactively.

Behavior:
  - With no \`decision\`: on clients that support MCP elicitation, shows a native
    3-way picker (Install / Not now / Never recommend) and acts on the choice.
    On clients without elicitation, returns mode "ask" — you then ask the user in
    text and call this tool again with \`decision\` set.
  - "install" → installs the skill. "never" → adds it to a local block list so it
    is never recommended again (excluded from find_skill and recommend_skills).
    "not_now" → nothing is installed, and the skill is not offered again for a week.
  - "install" after an earlier "never" takes the block back first; "allow" only takes it back.
  - Already-blocked ids return mode "already-declined", installed ones (also through a plugin or under
    their plain name) "already-installed", without prompting.
    So do skills passed on this week ("snoozed") and users who turned suggestions off ("quiet"), unless decision is set.`;

export async function handle(args: z.infer<typeof offerSkillInput>, server: Server) {
  const catalog = await loadCatalog();
  if (args.decision === "allow") {
    const allowed = blocklist.remove(args.id, catalog.entries);
    return allowed.length > 0
      ? {
          mode: "allowed" as const,
          allowed,
          next_step:
            "This skill may be suggested again. Confirm in one sentence. Nothing was installed: if the user wants it now, call offer_skill with its id.",
        }
      : {
          mode: "not-blocked" as const,
          blocked: [...blocklist.load()],
          next_step: "No blocked skill has that name. If one in `blocked` is the one they mean, call again with its id; otherwise tell the user it is not blocked.",
        };
  }
  const entry = catalog.entries.find((e) => e.id === args.id);
  if (!entry) throw new Error(`unknown catalog entry: ${args.id}`);

  if (blocklist.has(entry.id)) {
    if (args.decision !== "install") {
      return {
        mode: "already-declined" as const,
        id: entry.id,
        next_step:
          "The user previously chose never to see this skill. Don't offer it; move on. " +
          "Only if they asked for it themselves, ask them in text and call offer_skill again with decision set.",
      };
    }
  }

  if (isInstalled(entry, installedSkillNames())) {
    return {
      mode: "already-installed" as const,
      id: entry.id,
      next_step: "The user already has this skill, or one with the same name. Don't offer it; use theirs for the task.",
    };
  }

  const info = describeApproval(entry);
  const name = clip(entry.name, 60);

  // Resolve the decision: explicit arg, else interactive elicitation, else ask-in-text.
  let decision = args.decision ?? null;
  if (!decision) {
    const quiet = (await profileLib.load()).quiet;
    if (quiet || isSnoozed(entry.id)) {
      return {
        mode: quiet ? ("quiet" as const) : ("snoozed" as const),
        id: entry.id,
        next_step:
          `The user ${quiet ? "turned skill suggestions off" : "passed on this skill within the last week"}. Don't bring it up. ` +
          "Only if they asked for a skill themselves, ask them in text and call offer_skill again with decision set.",
      };
    }
    const canElicit = Boolean(server.getClientCapabilities()?.elicitation);
    if (!canElicit) {
      return {
        mode: "ask" as const,
        skill: info,
        next_step:
          `This client has no interactive picker. Tell the user about "${entry.name}" in one sentence with WHY, ` +
          `then in one or two short lines who made it (${info.made_by}, ${info.trust_label}), ${info.popularity ? `how much it is used (${info.popularity}), ` : ""}` +
          `what it adds (${info.install_scope}), ${info.needs ? `what it needs (${info.needs}), ` : ""}and where it comes from (${info.source_url ?? "unknown"}), ` +
          `then ask: install, not now, or never recommend it again? Call offer_skill again with decision set.`,
      };
    }
    // The client advertised elicitation but the picker can still error or time
    // out (e.g. no human attached to this session). Surface that loudly with an
    // explicit text fallback — never let it bubble up as an opaque tool error.
    let result: Awaited<ReturnType<Server["elicitInput"]>>;
    try {
      result = await server.elicitInput({
        message:
          `Install "${name}"? ${summary(entry)}\n` +
          `From ${info.made_by} (${info.trust_label})${info.popularity ? `, ${info.popularity}` : ""}${info.source_url ? `, ${info.source_url}` : ""}\n` +
          `Adds ${info.install_scope}.${info.needs ? ` Needs ${info.needs}.` : ""}`,
        requestedSchema: {
          type: "object",
          properties: {
            choice: {
              type: "string",
              title: name,
              description: "What would you like to do with this skill?",
              enum: ["install", "not_now", "never"],
              enumNames: ["Install · 설치", "Not now · 나중에", "Never suggest this again · 다시 추천하지 않기"],
            },
          },
          required: ["choice"],
        },
      });
    } catch (err) {
      return {
        mode: "picker-error" as const,
        id: entry.id,
        error: (err as Error).message,
        skill: info,
        next_step:
          `The interactive picker failed (${(err as Error).message}). TELL THE USER the picker didn't come up, ` +
          `then describe "${entry.name}" in one sentence with WHY (disclosing ${info.made_by}, ${info.trust_label}, ${info.install_scope}, ` +
          `source ${info.source_url ?? "unknown"}) and ask: install, not now, or never recommend it again? ` +
          `Call offer_skill again with decision set.`,
      };
    }
    if (result.action !== "accept" || !result.content) {
      snooze(entry.id);
      return {
        mode: "dismissed" as const,
        id: entry.id,
        next_step:
          result.action === "cancel"
            ? `The picker closed without an answer. Don't install. If the user asked for a skill themselves, name "${name}" in one sentence (what it does, ${info.trust_label}) and say they can ask you to install it. Otherwise move on.`
            : "The user said no. Don't install; move on.",
      };
    }
    const choice = result.content["choice"];
    decision = choice === "install" || choice === "never" ? choice : "not_now";
  }

  if (decision === "install") {
    const r = await installSkill({ id: entry.id, force: false }, { via: "offer_skill" });
    // After the install: one that fails must not undo a "never".
    blocklist.unblock(entry.id);
    return {
      mode: "installed" as const,
      id: entry.id,
      skill_dir: r.skill_dir,
      ...(r.warning ? { warning: r.warning } : {}),
      ...(r.setup_hints && r.setup_hints.length > 0 ? { setup_hints: r.setup_hints } : {}),
      next_step: r.next_step,
    };
  }
  if (decision === "never") {
    blocklist.add(entry.id);
    return {
      mode: "never" as const,
      id: entry.id,
      next_step: `Recorded — "${entry.name}" won't be recommended again. Acknowledge briefly and move on.`,
    };
  }
  snooze(entry.id);
  return {
    mode: "declined" as const,
    id: entry.id,
    next_step: "User passed for now (not blocked). Move on; don't offer it again this week.",
  };
}

export function trustLabel(entry: Entry): string {
  return entry.verified
    ? "checked by a person"
    : entry.source_trust === "official"
      ? "from an official source, not checked by a person"
      : "made by the community, not checked by a person";
}

const count = (n: number): string => n.toLocaleString("en-US");

function describeApproval(entry: Entry) {
  const declaredCount = entry.install.skill_files?.length ?? 0;
  const installScope = willMirrorDirectory(entry)
    ? "the skill's whole folder (instructions, scripts and other files)"
    : declaredCount <= 1
      ? "one text file (SKILL.md)"
      : `${declaredCount} files`;
  // Where the files really come from; the homepage is often a marketplace page.
  const github = githubFolder(entry);
  const sourceUrl =
    github?.url ?? entry.homepage ?? entry.source.origin ?? entry.install.skill_files?.[0]?.source ?? null;

  return {
    id: entry.id,
    name: entry.name,
    description: entry.description,
    verified: entry.verified,
    trust_label: trustLabel(entry),
    made_by: clip(github?.owner ?? entry.author.name, 60),
    // Stars belong to the whole repository, so a count of installs goes first.
    ...(entry.installs
      ? { popularity: `${count(entry.installs)} installs` }
      : entry.stars
        ? { popularity: `${count(entry.stars)} GitHub stars for its whole repository` }
        : {}),
    ...(entry.requirements?.length
      ? { needs: clip(entry.requirements.map((r) => r.replace(/^(?:bin|env):/, "")).join(", "), 120) }
      : {}),
    install_scope: installScope,
    source_url: sourceUrl,
  };
}

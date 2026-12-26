import { existsSync, mkdirSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { Server } from "@modelcontextprotocol/sdk/server/index.js";
import type { CreateMessageRequestParamsBase } from "@modelcontextprotocol/sdk/types.js";
import { claudeCodeSkillsDir } from "../paths.js";
import { readFrontmatterScalar } from "../adapters/github-skills.js";
import { lintFiles } from "../safety.js";

export const proposeNewSkillInput = z.object({
  task_description: z
    .string()
    .min(10)
    .describe(
      "What the user is trying to do. The more concrete, the better the resulting SKILL.md draft."
    ),
  slug: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/)
    .optional()
    .describe(
      "Short English kebab-case name for the skill folder, e.g. 'friday-summary-email'. Always pass it when the description is not in English."
    ),
  triggers: z
    .array(z.string())
    .optional()
    .describe("2-3 phrases the user would really say to start this skill, in their own language. They are added to the description, which is what Claude matches on."),
  draft_body: z
    .string()
    .optional()
    .describe(
      "The full SKILL.md, written by you. Needed on clients without MCP sampling, Claude Code included."
    ),
});

export const proposeNewSkillDescription = `Save a new SKILL.md when no catalog entry matches the user's need.

When to call:
  - find_skill returned nothing that fits, the task recurs, AND the user said yes to a new skill.

How:
  - Write the SKILL.md yourself and pass it as draft_body, after the user has agreed to what it will do:
      ---
      name: <slug>
      description: <what it does, and when to use it, including the phrases the user would say>
      ---
      then what to ask for, the steps, and one short example, in the user's language.
    Everyday chores need plain steps only. Add scripts or commands only when the task really runs them.
  - Without draft_body the tool asks the client to write the draft (MCP sampling). Many clients, Claude Code included, do not support that and get an error.

Behavior:
  - Checks the frontmatter, any install commands and risky commands before writing.
  - Writes to ~/.claude/skills/<slug>/SKILL.md; refuses if that skill already exists.`;

export async function handle(
  args: z.infer<typeof proposeNewSkillInput>,
  server: Server
) {
  let slug = args.slug ?? draftName(args.draft_body) ?? slugify(args.task_description);
  let taskDescription = args.task_description;
  let triggers = args.triggers ?? [];
  let conceptEdited = false;
  let conceptFormError: string | null = null;

  // Fail fast BEFORE popping the interactive concept form if sampling is
  // required (no draft_body) and the host does not support sampling.
  if (!args.draft_body) {
    const hasCreateMessage = typeof server.createMessage === "function";
    const caps = server.getClientCapabilities?.();
    const clientBlocksSampling = caps !== undefined && !caps.sampling;
    if (!hasCreateMessage || clientBlocksSampling) {
      throw new Error(samplingUnsupportedMessage());
    }
  }

  // Let the user edit the concept (id / what it does / triggers) BEFORE we draft
  // and write anything — but only if the client supports an interactive form.
  // The form is an optional refinement step: if the picker errors or times out
  // (e.g. no human attached), record it and proceed with the proposed concept
  // rather than failing the whole tool.
  if (!args.draft_body && Boolean(server.getClientCapabilities?.()?.elicitation)) {
    const res = await elicitConceptForm(server, { slug, taskDescription, triggers }).catch((e: unknown) => {
      conceptFormError = e instanceof Error ? e.message : String(e);
      return null;
    });
    if (res && res.action === "accept" && res.content) {
      const c = res.content as Record<string, unknown>;
      if (typeof c["slug"] === "string" && c["slug"].trim()) slug = slugify(c["slug"]) || slug;
      if (typeof c["task_description"] === "string" && c["task_description"].trim()) {
        taskDescription = c["task_description"].trim();
      }
      if (typeof c["triggers"] === "string" && c["triggers"].trim()) {
        triggers = c["triggers"].split(",").map((t) => t.trim()).filter(Boolean);
      }
      conceptEdited = true;
    }
    // declined/cancel/error → keep the originally proposed concept
  }

  // slugify() can yield "" or a single char (e.g. a task_description with no
  // ASCII alphanumerics), which would write SKILL.md straight into the skills
  // root or fail the name===slug check confusingly. Validate before writing.
  if (!/^[a-z0-9][a-z0-9-]*[a-z0-9]$/.test(slug)) {
    throw new Error(
      `could not derive a valid skill slug from the input; pass a short English kebab-case slug, e.g. "friday-summary-email"`
    );
  }

  // Never overwrite an existing skill (installed or the user's own) with a draft.
  const dir = join(claudeCodeSkillsDir(), slug);
  if (existsSync(join(dir, "SKILL.md"))) {
    throw new Error(
      `a skill named "${slug}" already exists at ${dir}; not overwriting it. Pass a different slug.`
    );
  }

  const draft = args.draft_body
    ? args.draft_body
    : await generateWithSampling(server, { slug, taskDescription, triggers });
  const body = normalizeDescription(draft, triggers);

  await validateSkillDraft(body, { slug });

  // Run the same safety guardrail linter used by install_skill before writing.
  const safety = lintFiles([{ path: "SKILL.md", content: body }]);
  if (!safety.safe) {
    const msgs = safety.critical
      .map((c) => `${c.rule} (line ${c.line ?? 0}): ${c.message}`)
      .join("; ");
    throw new Error(`Security guardrail rejected skill draft: ${msgs}`);
  }
  const safetyWarning =
    safety.warnings.length > 0
      ? safety.warnings.map((w) => `Safety note (${w.file}): ${w.message}`).join("; ")
      : undefined;

  mkdirSync(dir, { recursive: true });
  const path = join(dir, "SKILL.md");
  await writeFile(path, body, "utf8");

  return {
    ok: true,
    slug,
    path,
    concept_edited: conceptEdited,
    ...(safetyWarning ? { warning: safetyWarning } : {}),
    ...(conceptFormError
      ? {
          concept_form_error:
            `The interactive concept-edit form failed (${conceptFormError}); the draft used the proposed ` +
            `concept as-is. Tell the user and offer to refine slug/description/triggers in text.`,
        }
      : {}),
    next_step:
      `Tell the user the skill is saved at ${path} and give them one phrase that starts it. ` +
      `In Claude Code it works in this session (if it does not show up, run /reload-skills); other apps may need a new session. ` +
      `Offer to try it now on a real example and adjust the file from what they say.`,
  };
}

function elicitConceptForm(
  server: Server,
  current: { slug: string; taskDescription: string; triggers: string[] }
): ReturnType<Server["elicitInput"]> {
  return server.elicitInput({
    message: "Here is the skill I am about to write. Change anything you like:",
    requestedSchema: {
      type: "object",
      properties: {
        slug: {
          type: "string",
          title: "Short name",
          description: "English letters, numbers and hyphens, e.g. friday-summary-email",
          default: current.slug,
        },
        task_description: {
          type: "string",
          title: "What it does",
          description: "One or two sentences describing the skill's job.",
          default: current.taskDescription,
        },
        triggers: {
          type: "string",
          title: "What you would say to start it",
          description: "One or more phrases, separated by commas.",
          default: current.triggers.join(", "),
        },
      },
      required: [],
    },
  });
}

async function generateWithSampling(
  server: Server,
  params: { slug: string; taskDescription: string; triggers: string[] }
): Promise<string> {
  const { slug, taskDescription, triggers } = params;
  const phrases = triggers.map((t) => `"${t}"`).join(", ");

  const prompt = `You are helping write a SKILL.md file for Claude Code.

A SKILL.md is a markdown file with instructions Claude follows for one recurring task. It has YAML frontmatter (name, description) followed by markdown.

Write a complete, ready-to-use SKILL.md for the following task:

Task description: ${taskDescription}

Requirements:
- name: ${slug}
- description: one line in double quotes saying what the skill does and when to use it${phrases ? `, including these phrases the user says: ${phrases}` : ""}. Claude reads only this line when deciding whether to use the skill.
- Body: what to ask the user for, numbered steps, what the result looks like, and one short example
- Write in the language of the task description
- Plain steps only. Add scripts or commands only if the task itself runs them
- Ask before sending, deleting or publishing anything
- Keep it short and concrete

Output ONLY the SKILL.md content, starting with the YAML frontmatter (---).`;

  const samplingParams: CreateMessageRequestParamsBase = {
    messages: [
      {
        role: "user",
        content: { type: "text", text: prompt },
      },
    ],
    maxTokens: 2048,
    systemPrompt:
      "You are a technical writer specializing in Claude Code skill files. Output only valid SKILL.md content with no preamble or commentary.",
  };

  if (typeof server.createMessage !== "function") {
    throw new Error(samplingUnsupportedMessage());
  }

  let result: Awaited<ReturnType<typeof server.createMessage>>;
  try {
    result = await server.createMessage(samplingParams);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    throw new Error(`${samplingUnsupportedMessage()} Original error: ${message}`);
  }

  const content = result.content;
  const text =
    typeof content === "string"
      ? content
      : Array.isArray(content)
        ? content
            .filter((b): b is { type: "text"; text: string } => b.type === "text")
            .map((b) => b.text)
            .join("")
        : "text" in content && typeof (content as { text?: unknown }).text === "string"
          ? (content as { text: string }).text
          : null;

  if (!text) {
    throw new Error(
      `sampling returned unexpected content shape: ${JSON.stringify(content)}`
    );
  }

  // Strip any leading prose before the frontmatter fence.
  const fenceIdx = text.indexOf("---");
  return fenceIdx > 0 ? text.slice(fenceIdx) : text;
}

export async function validateSkillDraft(body: string, params: { slug: string }): Promise<void> {
  const frontmatter = parseFrontmatter(body);

  if (readFrontmatterScalar(frontmatter, "name") !== params.slug) {
    throw new Error(`draft frontmatter name must be "${params.slug}"`);
  }
  if (!readFrontmatterScalar(frontmatter, "description")) {
    throw new Error("draft frontmatter is missing description");
  }
  if (!body.replace(FRONTMATTER_RE, "").trim()) {
    throw new Error("draft has no instructions after the frontmatter");
  }
  if (/{{[^}]+}}/.test(body)) {
    throw new Error("draft contains unresolved template placeholders");
  }

  await checkInstallCommands(body);
}

function samplingUnsupportedMessage(): string {
  return (
    "host does not support sampling/createMessage for propose_new_skill. " +
    "Write the SKILL.md yourself (frontmatter with name and description, then the steps) and call again with it in draft_body."
  );
}

const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;

function draftName(draft: string | undefined): string | undefined {
  const frontmatter = draft?.match(FRONTMATTER_RE)?.[1];
  return (frontmatter && readFrontmatterScalar(frontmatter, "name")) || undefined;
}

/**
 * Claude Code matches a skill on its description alone and drops the whole
 * frontmatter when the YAML is broken, e.g. by an unquoted "Weekly: turn notes…".
 * So quote the line and add any trigger phrase it does not mention yet.
 */
export function normalizeDescription(draft: string, triggers: string[]): string {
  const frontmatter = draft.match(FRONTMATTER_RE)?.[1];
  const line = frontmatter?.match(/^description:[ \t]*(\S.*(?:\r?\n(?:[ \t]+\S.*|[ \t]*(?=\r?\n[ \t]+\S)))*)/m);
  if (!frontmatter || !line?.[1]) return draft;

  const raw = line[1].trim();
  let text: string;
  if (/^[|>]/.test(raw)) text = readFrontmatterScalar(frontmatter, "description") ?? "";
  else if (/^"(?:[^"\\]|\\.)*"$/.test(raw)) text = parseDoubleQuoted(raw);
  else if (/^'(?:[^']|'')*'$/.test(raw)) text = raw.slice(1, -1).replaceAll("''", "'");
  else text = raw;
  text = text.replace(/\s+/g, " ").trim();
  if (!text) return draft;

  const missing = triggers.filter((t) => t.trim() && !text.toLowerCase().includes(t.trim().toLowerCase()));
  if (missing.length > 0) text += ` (${missing.map((t) => `"${t.trim()}"`).join(", ")})`;
  // JSON string syntax is valid YAML.
  const fixed = frontmatter.replace(line[0], () => `description: ${JSON.stringify(text)}`);
  return draft.replace(frontmatter, () => fixed);
}

function parseDoubleQuoted(raw: string): string {
  try {
    return JSON.parse(raw.replace(/\s+/g, " ")) as string;
  } catch {
    return raw.slice(1, -1); // a YAML-only escape such as \x41: keep the text as written
  }
}

function parseFrontmatter(body: string): string {
  const match = body.match(FRONTMATTER_RE);
  if (!match?.[1]) {
    throw new Error("draft must start with YAML frontmatter");
  }
  return match[1];
}

async function checkInstallCommands(body: string): Promise<void> {
  const checks = [
    ...findRegistryCommands(body, /\b(?:npm\s+(?:install|add)|npx)[ \t]+([^\n]+)/gi, "npm"),
    ...findRegistryCommands(body, /\b(?:(?:python\s+-m\s+)?pip(?:x)?\s+(?:install|run)|uvx)[ \t]+([^\n]+)/gi, "pypi"),
  ];

  for (const check of checks) {
    await assertPackageResolves(check.registry, check.packageName);
  }
}

function findRegistryCommands(
  body: string,
  pattern: RegExp,
  registry: "npm" | "pypi"
): { registry: "npm" | "pypi"; packageName: string }[] {
  return [...body.matchAll(pattern)]
    .map((match) => firstPackageToken(match[1] ?? "", registry))
    .filter((packageName): packageName is string => Boolean(packageName))
    .map((packageName) => ({ registry, packageName }));
}

function firstPackageToken(args: string, registry: "npm" | "pypi"): string | null {
  for (const token of args.split(/\s+/)) {
    // Stop at a closing backtick or quote: "`npm install foo`를 실행" names foo.
    const cleaned = token.replace(/^["'(`]+/, "").replace(/["'`].*$/, "").replace(/[.,;:)]+$/, "");
    if (!cleaned || cleaned.startsWith("-")) {
      continue;
    }
    if (/^(https?:|git\+|\.{0,2}\/)/.test(cleaned)) {
      continue;
    }
    return registry === "npm" ? stripNpmVersion(cleaned) : stripPypiVersion(cleaned);
  }
  return null;
}

function stripNpmVersion(packageName: string): string {
  const versionSeparator = packageName.lastIndexOf("@");
  if (versionSeparator <= 0) {
    return packageName;
  }
  return packageName.slice(0, versionSeparator);
}

function stripPypiVersion(packageName: string): string {
  return packageName.split(/[<>=~![]/)[0] ?? packageName;
}

async function assertPackageResolves(
  registry: "npm" | "pypi",
  packageName: string
): Promise<void> {
  const url =
    registry === "npm"
      ? `https://registry.npmjs.org/${packageName.replace("/", "%2F")}`
      : `https://pypi.org/pypi/${encodeURIComponent(packageName)}/json`;
  const response = await fetch(url, {
    method: "HEAD",
    signal: AbortSignal.timeout(15_000),
  });

  if (!response.ok) {
    throw new Error(
      `draft install command references unresolved ${registry} package: ${packageName}`
    );
  }
}

function slugify(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 40)
    .replace(/^-|-$/g, "");
}

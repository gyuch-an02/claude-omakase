// anthropic-repos adapter.
// Source assumptions:
// - Source endpoint: GitHub git-trees API, one request per repository
//   GET https://api.github.com/repos/<repo>/git/trees/main?recursive=1
// - Lists EVERY SKILL.md in the repositories Anthropic publishes. The other sources
//   are samples (search results, a leaderboard) and held 56 of the 256 work skills:
//   none for human resources, and no contract review for lawyers.
// - partner-built/ and external_plugins/ are written by other companies, so they are
//   not official Anthropic work; those skills come in through the community sources.
// - anthropics/claude-for-legal is left out: its skills read a practice profile that
//   only the whole plugin sets up, so one installed alone does not work.
// - Works without a token (one API request per repository); SKILL.md files come from
//   raw.githubusercontent.com.

import type { Entry } from "../types.js";
import { buildHeaders, normalizeGithubSkills, skillFromSearchItem } from "./github-skills.js";

const REPOS = [
  "anthropics/skills",
  "anthropics/knowledge-work-plugins",
  "anthropics/financial-services",
  "anthropics/claude-plugins-official",
];
const BRANCH = "main";
const PARALLEL = 10;

export function skillPaths(tree: Array<{ path?: string; type?: string }>): string[] {
  return tree
    .filter((n) => n.type === "blob" && /(?:^|\/)SKILL\.md$/.test(n.path ?? ""))
    .map((n) => n.path as string)
    .filter((p) => !/(?:^|\/)(?:partner-built|external_plugins|example-plugin|template)\//.test(p));
}

export async function fetch(): Promise<Entry[]> {
  const entries: Entry[] = [];
  for (const repo of REPOS) {
    const res = await globalThis.fetch(`https://api.github.com/repos/${repo}/git/trees/${BRANCH}?recursive=1`, {
      signal: AbortSignal.timeout(20_000),
      headers: buildHeaders(),
    });
    if (!res.ok) throw new Error(`${repo}: HTTP ${res.status}`);
    const paths = skillPaths(((await res.json()) as { tree?: Array<{ path?: string; type?: string }> }).tree ?? []);
    for (let i = 0; i < paths.length; i += PARALLEL) {
      entries.push(...(await Promise.all(paths.slice(i, i + PARALLEL).map((p) => toEntry(repo, p)))).filter((e) => e !== null));
    }
  }
  return entries;
}

async function toEntry(repo: string, path: string): Promise<Entry | null> {
  const skill = await skillFromSearchItem({
    path,
    html_url: `https://github.com/${repo}/blob/${BRANCH}/${path}`,
    repository: { full_name: repo, default_branch: BRANCH, owner: { login: "anthropics" } },
  });
  // The plugin folder says what field the skill is for ("legal", "human-resources").
  const field = /([^/]+)\/skills\//.exec(path)?.[1];
  const entry = skill && normalizeGithubSkills({ ...skill, tags: [field ?? "anthropic"] });
  if (!entry) return null;
  return { ...entry, source_trust: "official", source: { ...entry.source, adapter: "anthropic-repos" } };
}

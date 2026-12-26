// Role defaults from profiles/*.json: which catalog entries to put first in the
// starter-pack picker for a researcher, an office worker, a DevOps engineer…
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Profile } from "./types.js";

const PROFILES_DIR = fileURLToPath(new URL("../profiles", import.meta.url));

interface RoleDefault {
  role: string;
  /** What a person sees when choosing their group. */
  label: string;
  match: string[];
  recommend: string[];
  /** Starter-pack ids that make no sense for this role. */
  skip?: string[];
  /** Plain picker titles for ids whose catalog name says little ("docx"). */
  titles?: Record<string, string>;
}

function loadRoleDefaults(): RoleDefault[] {
  try {
    return readdirSync(PROFILES_DIR)
      .filter((f) => f.endsWith(".json"))
      .sort()
      .map((f) => JSON.parse(readFileSync(join(PROFILES_DIR, f), "utf8")) as RoleDefault);
  } catch (e) {
    // The enum below is built at import: a damaged install must not stop the server.
    console.error(`omakase: role profiles unavailable: ${(e as Error).message}`);
    return [];
  }
}

const ROLES = loadRoleDefaults();
const EVERYDAY = "everyday";
// Broad profiles only serve when nothing narrower fits: a "React developer" is frontend.
const BROAD = ["developer", EVERYDAY];

/** Values of set_profile's role_group. */
export const ROLE_GROUPS = [EVERYDAY, ...ROLES.map((d) => d.role).filter((r) => r !== EVERYDAY)] as [string, ...string[]];

/** The groups with a short label for a person to choose from, everyday first. */
export function roleGroups(): Array<{ role: string; label: string }> {
  return ROLE_GROUPS.flatMap((role) => ROLES.filter((d) => d.role === role).map(({ label }) => ({ role, label })));
}

export interface WorkGroup {
  label: string;
  roles: string[];
  /** Useful to nearly everyone in a mixed group, so shown before the profiles take turns. */
  first?: string[];
}

// What a person ticks on the first screen: broader than the profiles, so nine fit the number keys.
const WORK: (Omit<WorkGroup, "label"> & { label?: string })[] = [
  { roles: [EVERYDAY] },
  { roles: ["legal"] },
  { roles: ["human-resources"] },
  { roles: ["finance"] },
  { label: "Sales and customer replies · 영업, 고객 응대", roles: ["sales", "customer-support"] },
  { label: "Planning and project management · 기획, 프로젝트 관리", roles: ["product-manager"] },
  {
    label: "Marketing and design · 마케팅, 디자인",
    roles: ["marketing", "designer"],
    first: ["coreyhaines31-marketingskills-social", "anthropics-skills-theme-factory", "coreyhaines31-marketingskills-copywriting"],
  },
  { label: "Research and data analysis · 연구, 데이터 분석", roles: ["researcher", "data-scientist"] },
  {
    label: "Development, servers, security · 개발, 서버, 보안",
    roles: ["developer", "frontend-dev", "devops", "security-engineer"],
    first: [
      "mattpocock-skills-diagnosing-bugs",
      "github-awesome-copilot-git-commit",
      "addyosmani-agent-skills-security-and-hardening",
      "anthropics-skills-webapp-testing",
      "addyosmani-agent-skills-ci-cd-and-automation",
    ],
  },
];

/** The nine kinds of work to choose from. A group of one profile goes by that profile's label. */
export function workGroups(): WorkGroup[] {
  const labels = new Map(roleGroups().map((g) => [g.role, g.label]));
  return WORK.map((g) => ({ ...g, label: g.label ?? labels.get(g.roles[0]!) ?? g.roles[0]! }));
}

// Where `term` occurs as whole Latin words ("ml" must not hit "html"). Korean terms still
// match with a particle attached ("연구원입니다"): only [a-z0-9] counts as a boundary.
function spans(text: string, term: string): Array<[number, number]> {
  const t = term.toLowerCase();
  const out: Array<[number, number]> = [];
  for (let i = text.indexOf(t); i !== -1; i = text.indexOf(t, i + 1)) {
    const end = i + t.length;
    if (!/[a-z0-9]/.test(text[i - 1] ?? " ") && !/[a-z0-9]/.test(text[end] ?? " ")) out.push([i, end]);
  }
  return out;
}

function rolesFor(profile: Profile): RoleDefault[] {
  // Claude's own classification beats keywords.
  const groups = (profile.role_group ?? []).flatMap((g) => ROLES.filter((d) => d.role === g));
  if (groups.length > 0) return groups;

  const who = [profile.role, profile.occupation].filter(Boolean).join(" ").trim().toLowerCase();
  if (!who) return [];
  const hits = ROLES.flatMap((d) => d.match.flatMap((term) => spans(who, term).map(([from, to]) => ({ d, from, to }))));
  // The longest term wins where two overlap: "UX researcher" is a designer, "데이터 과학자" is data.
  const longest = hits.filter(
    (h) => !hits.some((o) => o.from <= h.from && o.to >= h.to && o.to - o.from > h.to - h.from)
  );
  const matched = ROLES.filter((d) => longest.some((h) => h.d === d));
  const narrow = matched.filter((d) => !BROAD.includes(d.role));
  if (narrow.length > 0) return narrow;
  // A job we don't know (lawyer, nurse) gets everyday skills, never the developer ones.
  const broad = matched.find((d) => d.role === BROAD[0]) ?? ROLES.find((d) => d.role === EVERYDAY);
  return broad ? [broad] : [];
}

/** One from each list in turn, without repeats: a list whose next id was already taken gives the one after. */
function takeTurns(lists: string[][]): string[] {
  const out = new Set<string>();
  const left = lists.map((l) => [...l]);
  while (left.some((l) => l.length > 0)) {
    for (const l of left) {
      let id = l.shift();
      while (id !== undefined && out.has(id)) id = l.shift();
      if (id !== undefined) out.add(id);
    }
  }
  return [...out];
}

/** The role_group values a profile amounts to, read from the role's words when none is saved. */
export const groupsOf = (profile: Profile): string[] => rolesFor(profile).map((d) => d.role);

/** Catalog ids recommended for the user's roles, without repeats; two roles take turns. */
export const rolePicks = (profile: Profile): string[] => takeTurns(rolesFor(profile).map((d) => d.recommend));

/** The same for ticked kinds of work and a role typed in the user's own words. */
export function workPicks(groups: WorkGroup[], role?: string): string[] {
  const lists = groups.map((g) => [...(g.first ?? []), ...rolePicks({ role_group: g.roles })]);
  return takeTurns(role ? [...lists, rolePicks({ role })] : lists);
}

/** Starter-pack ids to leave out: only those every matched role leaves out. */
export function roleSkips(profile: Profile): Set<string> {
  const [first, ...rest] = rolesFor(profile).map((d) => d.skip ?? []);
  return new Set((first ?? []).filter((id) => rest.every((s) => s.includes(id))));
}

/** Plain picker title for a catalog id, if a profile gives one. */
export function plainTitle(id: string): string | undefined {
  return ROLES.find((d) => d.titles?.[id])?.titles?.[id];
}

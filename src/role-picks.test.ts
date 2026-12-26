import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { ROLE_GROUPS, roleGroups, rolePicks, roleSkips, workGroups, workPicks } from "./role-picks.js";

const root = new URL("../", import.meta.url);
const profiles = readdirSync(new URL("profiles/", root))
  .filter((f) => f.endsWith(".json"))
  .map((f) => JSON.parse(readFileSync(new URL(`profiles/${f}`, root), "utf8")) as {
    role: string;
    match: string[];
    recommend: string[];
    skip?: string[];
    titles?: Record<string, string>;
  });
const picksOf = (role: string) => profiles.find((p) => p.role === role)!.recommend;

test("rolePicks: roles in English and Korean land in the right profile", () => {
  const expected: Record<string, string[]> = {
    everyday: [
      "nurse", "journalist", "translator", "astronaut", "Office manager", "html fan of chrome",
      "everyday documents", "간호사입니다", "학생", "문서 작업", "clinician", "의사", "자영업자", "개인사업자", "운영업무 담당", "사회계열 대학생",
      "소상공인", "retired", "freelance",
      "사업개발자", "보안요원",
    ],
    legal: ["lawyer", "in-house counsel", "변호사입니다", "법무팀 대리", "계약 담당자"],
    "human-resources": ["recruiter", "human resources", "HR manager", "인사팀 과장", "채용 담당자"],
    finance: ["accountant", "CFO", "FP&A analyst", "회계사", "재무팀", "경리 직원"],
    sales: ["sales", "account executive", "sales manager", "영업사원", "해외영업 담당"],
    "customer-support": ["customer support agent", "customer success manager", "고객센터 상담원", "CS팀 매니저"],
    "product-manager": ["PM", "product manager", "서비스 기획자", "프로덕트 매니저예요"],
    designer: ["designer", "UX designer", "UX researcher", "graphic and UX designer", "디자이너", "제품 디자이너예요"],
    marketing: ["YouTuber", "marketing manager", "마케터", "유튜버", "유튜버 겸 소상공인"],
    developer: ["developer", "software engineer", "Python developer", "개발자", "백엔드 개발자", "backend developer"],
    "frontend-dev": ["frontend developer", "React developer", "프론트엔드 개발자", "웹 개발자"],
    "data-scientist": ["data scientist", "ML engineer", "데이터 과학자", "데이터 분석가"],
    devops: ["데브옵스 엔지니어", "AWS Kubernetes DevOps", "DevOps", "SRE", "인프라 엔지니어"],
    researcher: ["PhD student in biology", "biologist", "scientist", "대학원생입니다", "연구원", "생물학 박사과정생", "박사과정 학생"],
    "security-engineer": ["security engineer", "보안 엔지니어"],
  };
  for (const [group, roles] of Object.entries(expected)) {
    for (const role of roles) assert.deepEqual(rolePicks({ role }), picksOf(group), `${role} → ${group}`);
  }
  assert.deepEqual(rolePicks({}), []);
  assert.deepEqual(rolePicks({ role: "  " }), []);
});

test("rolePicks: role_group wins over keywords; an unknown group is ignored", () => {
  assert.deepEqual(rolePicks({ role: "developer relations", role_group: ["marketing"] }), picksOf("marketing"));
  assert.deepEqual(rolePicks({ role: "designer", role_group: ["gone"] }), picksOf("designer"));
});

test("rolePicks: several role_groups take turns without repeats", () => {
  const picks = rolePicks({ role_group: ["finance", "data-scientist"] });
  assert.deepEqual(picks.slice(0, 2), [picksOf("finance")[0], picksOf("data-scientist")[0]]);
  assert.deepEqual(new Set(picks), new Set([...picksOf("finance"), ...picksOf("data-scientist")]));
  assert.equal(new Set(picks).size, picks.length);
});

test("workGroups: nine choices with labels, and together they reach every profile once", () => {
  const groups = workGroups();
  assert.equal(groups.length, 9);
  assert.deepEqual(groups.flatMap((g) => g.roles).sort(), [...ROLE_GROUPS].sort());
  assert.ok(groups.every((g) => / · /.test(g.label)));
  for (const g of groups) {
    const known = g.roles.flatMap(picksOf);
    assert.ok((g.first ?? []).every((id) => known.includes(id)), g.label);
  }
});

test("workPicks: ticked groups and a typed role take turns", () => {
  const [documents, legal] = workGroups();
  assert.deepEqual(workPicks([documents!, legal!]).slice(0, 2), [picksOf("everyday")[0], picksOf("legal")[0]]);
  assert.deepEqual(workPicks([legal!], "youtuber").slice(0, 2), [picksOf("legal")[0], picksOf("marketing")[0]]);
  assert.deepEqual(workPicks([], "nurse"), picksOf("everyday"));
  assert.equal(workPicks([workGroups()[8]!])[0], picksOf("developer")[0]);
});

test("rolePicks: two roles take turns, and only what both skip is skipped", () => {
  const picks = rolePicks({ role: "researcher and SRE" });
  assert.deepEqual(new Set(picks.slice(0, 2)), new Set([picksOf("researcher")[0], picksOf("devops")[0]]));
  assert.equal(roleSkips({ role: "researcher and SRE" }).size, 0);
  assert.ok(roleSkips({ role: "lawyer" }).has("quick-review"));
  assert.ok(!roleSkips({ role: "개발자" }).has("quick-review"));
});

test("profiles: each is a role_group and every id exists in the committed catalog", () => {
  const catalog = JSON.parse(readFileSync(new URL("catalog.json", root), "utf8")) as { entries: { id: string }[] };
  const ids = new Set(catalog.entries.map((e) => e.id));
  assert.deepEqual([...ROLE_GROUPS].sort(), profiles.map((p) => p.role).sort());
  assert.equal(roleGroups().length, profiles.length);
  assert.ok(roleGroups().every((g) => g.label.length > 0));
  for (const p of profiles) {
    assert.deepEqual(rolePicks({ role: p.match[0]! }), p.recommend, `${p.match[0]} leads to ${p.role}`);
    for (const id of [...p.recommend, ...(p.skip ?? []), ...Object.keys(p.titles ?? {})]) {
      assert.ok(ids.has(id), `${p.role}: ${id} is not in catalog.json`);
    }
  }
});

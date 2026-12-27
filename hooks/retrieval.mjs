/**
 * What the prompt hook (hooks/omakase-suggest.mjs) may offer for a plain work request, plus the
 * stop words it shares with find_skill's index (src/catalog/ngram.ts). Pure ESM, zero deps (hooks
 * run as bare .mjs); `../../hooks/retrieval.mjs` resolves the same from src/ and dist/.
 */

// Generic words that imply no particular skill — dropped from both the query and
// the document frequency stats so they never drive a match.
export const STOPWORDS = new Set([
  "the", "a", "an", "to", "of", "and", "or", "for", "in", "on", "at", "is", "it",
  "this", "that", "with", "my", "me", "i", "you", "do", "can", "how", "what",
  "please", "help", "want", "need", "make", "get", "use", "have", "be", "will",
  "should", "would", "could", "are", "was", "as", "by", "from", "into", "your",
  "claude", "code", "skill", "skills", "omakase", "file", "files", "tool", "tools",
  // Generic tech words too common to signal any particular skill. They were
  // matching skill-id segments ("data-visualization-system" on a stray "system")
  // and firing suggestions on noise. A real intent still carries its meaningful
  // token ("visualization"); these alone never should.
  "system", "data", "app", "apps", "run", "running", "build", "test", "tests",
  "server", "client", "service", "script", "scripts", "line", "lines",
  "project", "function", "value", "string", "number", "output", "input",
  // Conversational cadence words ("I keep doing X weekly") that falsely pulled
  // in Google Keep (`gws-keep`) and weekly-digest skills. Verified zero-regression
  // on 385-session history replay via scripts/eval-suggest.mjs (59 -> 59 nudges).
  "keep", "weekly",
]);

// A longer prompt is usually pasted logs or a document; only its start is read.
export const MAX_PROMPT_CHARS = 800;

function normalizeWords(s) {
  return String(s ?? "")
    .toLowerCase()
    .split(/[^a-z0-9가-힣]+/)
    .filter(Boolean);
}

// ---------------------------------------------------------------------------
// Plain work requests ("review this contract", "이 데이터로 그래프 그려줘").
//
// A wrong offer costs more than a missed one, so silence is the default. Only the
// trusted pool counts (role picks, human-verified, Anthropic's repositories), and
// in one clause of the prompt there must be BOTH
//   - a request to do work: an imperative with a work verb. Questions, code edits
//     ("fix", "rename", "바꿔줘") and anything with code words in it do not count;
//   - the thing to work on, and it is the object: "a slide presentation about X"
//     is, "the presentation layer" and "논문 제목 글자 크기" are not.
// The object comes from the skill's name, search terms and role title. One word is
// enough only for a role pick. When no clause has both, pickFromContext looks for the
// object of a role pick in the rest of the message.
// ---------------------------------------------------------------------------

const list = (s) => s.split(" ");
// Verbs that ask for the same kind of work. A phrase's own verb matches any of its group.
const VERBS = [
  "write draft compose create make prepare put generate build design 써 쓰 작성 만들 그려 짜 디자인",
  "review check audit critique go look examine evaluate proofread 검토 리뷰 점검 확인 검사 평가 봐 살펴",
  "find search 찾",
  "analyze analyse run analysis 분석",
  "compare comparison 비교",
  "plan prep prepare 준비 계획 짜",
  "plot visualize visualization chart graph draw 시각화 그려",
  "summarize summary turn organize sort clean 정리 요약 뽑",
  "merge combine split convert extract 합쳐 변환 추출",
  "translate translation polish rewrite edit 번역 다듬 교정",
  "reply respond answer 답장",
  "reconcile reconciliation match 맞춰 대조",
  "optimize optimization speed 최적화",
  "triage prioritize 분류",
].map(list);
const KO_VERBS = VERBS.flat().filter((v) => /[가-힣]/.test(v));
const KO_REQUEST = new RegExp(
  "(?:^|\\s)\\S*?(" + KO_VERBS.join("|") + ")\\S*(?: 좀)?(?:\\s*(?:해 ?)?(?:줘|주세요|주라|주실\\S*|줄래\\S*|줄 수 \\S+)|\\s(?:도와|부탁|싶)\\S*|야 (?:하|해|되|돼|됨|할)\\S*)(?:요)?(?: (?:\\S+ )?\\S+게)?$"
);
// "SEO 점검해서 순서대로 정리해줘" asks for both.
const KO_ALSO = new RegExp("(?:^|\\s)\\S*?(" + KO_VERBS.join("|") + ")\\S*(?:서|고)$");
// "면접 질문 부탁해" names only the thing.
const KO_NEED = /\S (?:좀 |같이 )*(?:부탁|필요)\S*$/;
const EN_LEAD = /^(?:(?:please|hey|hi|ok|now|can you|could you|would you|help me|i need you to|i need to|i want to|i want you to|i have to|i d like you to|i d like to|i m trying to|we need to|we have to|help us|can u|could u|will you|pls|plz|just|then|so|also|and|maybe|let s|to) )+/;
// "I need a slide deck" asks for the thing without a verb.
const EN_NEED = /^(?:(?:hey|hi|ok|so|now|also|and) )*(?:(?:i|we) )?(?:(?:ll |also |really |just )*need|m looking for|d like|want) (?=(?:a|an|some|two|three|\d+) )/;
// One sentence, two thoughts: "I teach biology and I need slides", "계약서가 왔는데 좀 봐줘".
const THOUGHTS = /\s+(?:and|so|but)\s+(?=(?:i|we|can|could|please|help)\s)|(?<=[가-힣](?:는데|은데|인데|거든|니까|라서|해서|아서|어서|하고))\s+/i;
const CODE_WORDS = new Set(
  list(
    "component module class function method api endpoint column field migration branch repo variable config library layer button route banner modal css html " +
      "컴포넌트 모듈 클래스 함수 메서드 변수 라우팅 컬럼 라이브러리 버튼 엔드포인트"
  )
);
// "components", "컴포넌트에", "api에"
const isCodeWord = (w) =>
  [w, w.replace(/s$/, ""), w.replace(/[가-힣]+$/, "")].some((v) => CODE_WORDS.has(v)) ||
  [...CODE_WORDS].some((c) => /[가-힣]/.test(c) && w.startsWith(c));
const CODE = new RegExp("[a-z][A-Z]|`|\\.(?:tsx?|jsx?|mjs|py|go|rs|java|kt|rb|css|json|ya?ml|toml)\\b");
// What may follow the object: the rest of the sentence, or a word that adds nothing ("an Excel file").
const EN_AFTER = new Set(list("about for from of with to in on at and or that which so into using by as before after between out i we"));
const EN_FORMAT = new Set(list("file files document documents post posts page draft template"));
// The object of the sentence is not behind one of these ("an email ABOUT the job offer") ...
const EN_ASIDE = new Set(list("about for of from before after that because if when on"));
// ... unless one of these comes in between ("notes into a follow-up email").
const EN_BACK = new Set(list("into in to as with using by and or"));
const EN_FILLER = new Set(list("a an the your my our this these those to for of from with and or in on before into today daily next first 오늘 내일 이번"));
const KO_AFTER = /^(?:좀|같이|파일|문서|자료|초안|글|개|건|곳|장|편|가지|\d+\S*|한|두|세|네|다섯|여섯|일곱|여덟|아홉|열|하나|몇|\S*(?:게|히|적으로))$/;
const KO_TAIL = /^들?(?:을|를|로|으로|랑|이랑|과|와|도|만|까지|용)?$/;
// Old and new names of one file format.
const FORMATS = { ppt: "pptx", xls: "xlsx", doc: "docx" };

// "Clean it up", "이거 정리해줘": what to work on was said in another clause.
const EN_POINTS = new Set(list("it them this these that those"));
const KO_POINTS = /^(?:이거|이걸|이것|그거|그걸|그것)/;
// To look at a thing is too vague to pick a skill for it by the thing alone.
const GLANCE = new Set(list("look go check find search 확인 봐 살펴 찾"));

const stem = (w) => (/[a-z]{4}/.test(w) ? w.replace(/ies$/, "y").replace(/(?:ing|ed|es|(?<!s)s|e)$/, "") : w);
/** Stems of every verb that asks for the same kind of work as `verb`. */
const kinOf = (verb) => new Set(VERBS.filter((g) => g.includes(verb)).flat().map(stem));
const koVerbOf = (w) => KO_VERBS.find((v) => w.startsWith(v));

/**
 * The clauses that ask for work, as { ko, verb, kin, words, points } with the verb left out of an
 * English clause's words, and `said`: the words of every clause, for a request that points back.
 */
function workRequests(text) {
  const out = [];
  const said = [];
  const clauses = [...text.matchAll(/([^.,;:!?\n]+|(?<=\d)[.,](?=\d))([.,;:!?\n]|$)/g)].flatMap(([, body, end]) =>
    body.split(THOUGHTS).map((part) => [part, end, KO_REQUEST.test(normalizeWords(body).join(" "))])
  );
  for (const [body, end, asks] of clauses) {
    const words = normalizeWords(body).map((w) => FORMATS[w] ?? w);
    const flat = words.join(" ");
    if (CODE.test(body) || words.some((w) => isCodeWord(w))) continue;
    said.push(words);
    if (/[가-힣]/.test(flat)) {
      const verb = (KO_REQUEST.exec(flat) ?? (asks && KO_ALSO.exec(flat)))?.[1] ?? (KO_NEED.test(flat) ? "만들" : undefined);
      if (verb) out.push({ ko: true, verb, kin: kinOf(verb), words, points: words.length < 3 || words.some((w) => KO_POINTS.test(w)) });
      continue;
    }
    const lead = flat.replace(/ (?:set|list|couple|bunch|series|draft|version) of /, " ").replace(EN_NEED, "make ").replace(EN_LEAD, "");
    const ask = lead.replace(/ (?:please|pls|thanks|thank you|for me|now|asap)$/, "");
    if (end === "?" && lead === flat) continue;
    const [verb, ...rest] = ask.split(" ");
    if (VERBS.some((g) => g.includes(verb))) {
      out.push({ ko: false, verb, kin: kinOf(verb), words: rest, points: rest.slice(0, 2).some((w) => EN_POINTS.has(w)) });
    }
  }
  return { requests: out, said };
}

/** Indexes of the words where phrase is the object of the clause, or null. */
function objectAt(phrase, clause) {
  // "채용 공고" is also written 채용공고.
  return findObject(phrase, clause) ?? (clause.ko && phrase.length > 1 ? findObject([phrase.join("")], clause) : null);
}

function findObject(phrase, { ko, words }) {
  // One word stands for the whole object, so it must be that word: "words" is not Word.
  const same = (p, w) => (phrase.length === 1 ? p === w : stem(p) === stem(w));
  // A Korean compound ends in its kind: 용역계약서 is a 계약서.
  const at = (p, w) => (p.length > 2 ? w.indexOf(p) : w.startsWith(p) ? 0 : -1);
  const hit = (p, w) => (ko ? at(p, w) >= 0 && KO_TAIL.test(w.slice(at(p, w) + p.length)) : same(p, w));
  for (let i = 0; i + phrase.length <= words.length; i++) {
    if (!phrase.every((p, k) => hit(p, words[i + k]))) continue;
    let end = i + phrase.length;
    while (!ko && EN_FORMAT.has(words[end])) end++;
    const next = words[end] ?? "";
    let isObject;
    if (ko) {
      isObject = /로$/.test(words[i + phrase.length - 1]) || KO_AFTER.test(next) || koVerbOf(next) !== undefined;
    } else {
      const link = words.slice(0, i).findLast((w) => EN_ASIDE.has(w) || EN_BACK.has(w));
      isObject = (next === "" || EN_AFTER.has(next)) && !EN_ASIDE.has(link);
    }
    if (isObject) return phrase.map((_, k) => i + k);
  }
  return null;
}

/** Does a clause mention the phrase as a thing of its own ("the NDA", "계약서를"), not as part of another ("the contract page")? */
function mentions(phrase, words, ko) {
  const [last] = phrase.slice(-1);
  if (ko) return words.some((w) => /^(?:을|를|이|가|은|는|도|랑|이랑|로|으로)$/.test(w.slice(w.indexOf(last) + last.length)) && w.includes(last)) && phrase.every((p) => words.some((w) => w.includes(p)));
  return objectAt(phrase, { ko, words }) !== null;
}

/**
 * May this one search term stand for the skill? Only on a role pick, and only a term the skill is
 * about: in its name or title, or used twice in its description ("pdf", not the "image" inside one).
 * Descriptions are in English, so a Korean term needs the title or a request to make the thing.
 */
function standsAlone(term, entry, verb) {
  if (!entry.titles) return false;
  if (normalizeWords([entry.name, ...entry.titles].join(" ")).includes(term)) return true;
  if (/[가-힣]/.test(term)) return VERBS[0].includes(verb);
  return normalizeWords(entry.description).filter((w) => w.startsWith(term)).length >= 2;
}

/**
 * For a chatty prompt, where the request alone names too little. A role pick fits when all words of
 * one of its terms were said, and the request either points back ("our supplier sent an NDA. Can you
 * review it?") or asks for the last word of the term ("a customer is furious. Draft a reply").
 */
function pickFromContext(entries, requests, said) {
  const spoken = new Set(said.flat().map(stem));
  const out = [];
  for (const entry of entries) {
    if (!entry.titles) continue;
    let best = null;
    for (const r of requests) {
      for (const term of [entry.name, ...(entry.search_terms ?? []), ...entry.titles]) {
        const words = normalizeWords(term).filter((w) => !EN_FILLER.has(w));
        const verbAt = words.findIndex((w) => r.kin.has(stem(koVerbOf(w) ?? w)));
        const object = words.filter((_, i) => i !== verbAt);
        if (object.length === 0) continue;
        const back = r.points && (verbAt >= 0 || (words.length === 1 && !GLANCE.has(r.verb) && !VERBS[0].includes(r.verb) && standsAlone(words[0], entry, r.verb)));
        const fits = back
          ? said.some((ws) => ws !== r.words && mentions(object, ws, r.ko))
          : object.length > 1 && object.every((w) => spoken.has(stem(w))) && objectAt(object.slice(-1), r);
        if (fits && words.length > (best?.size ?? 0)) best = { size: words.length, reasons: words };
      }
    }
    if (best) out.push({ entry, ...best });
  }
  return out;
}

/**
 * Trusted skills that fit a plain work request, best first; [] for anything else.
 * Best = most words of the request explained, then role picks.
 */
export function pickForWork(entries, prompt) {
  const text = String(prompt ?? "").replace(/https?:\/\/\S+/g, " ").slice(0, MAX_PROMPT_CHARS);
  const { requests: all, said } = workRequests(text);
  const requests = all.slice(0, 5); // a pasted list of requests must not slow the hook
  if (requests.length === 0) return [];
  const out = [];
  for (const entry of entries) {
    let best = null;
    for (const r of requests) {
      const covered = new Set();
      for (const term of [entry.name, ...(entry.search_terms ?? []), ...(entry.titles ?? [])]) {
        const words = normalizeWords(term).filter((w) => !EN_FILLER.has(w));
        // A role pick's verb may be reworded ("write" for "draft"); any other skill must use the same one.
        const verbAt = words.map((w) => koVerbOf(w) ?? w).findIndex((w) => (entry.titles ? r.kin.has(stem(w)) : w === r.verb));
        const object = words.filter((_, i) => i !== verbAt);
        // "contract review" + "review this contract", or the phrase as it stands. "Write an
        // email" or "make a service" alone says too little: anyone may want one, for any reason.
        const enough = object.length > 1 || (object.length === 1 && !VERBS[0].includes(r.verb));
        const viaVerb = verbAt >= 0 && enough ? objectAt(object, r) : null;
        const whole = (words.length > 1 && !GLANCE.has(r.verb)) || (words.length === 1 && standsAlone(words[0], entry, r.verb));
        for (const i of viaVerb ?? (whole ? objectAt(words, r) : null) ?? []) covered.add(i);
        if (viaVerb) covered.add(-1);
      }
      if (covered.size > (best?.size ?? 0)) {
        best = { size: covered.size, reasons: [...covered].map((i) => (i < 0 ? r.verb : r.words[i])) };
      }
    }
    if (best) out.push({ entry, ...best });
  }
  if (out.length === 0) out.push(...pickFromContext(entries, requests, said.slice(0, 12)));
  const named = (o) => normalizeWords(o.entry.name).filter((w) => o.reasons.includes(w)).length;
  return out.sort(
    (a, b) => b.size - a.size || Number(Boolean(b.entry.titles)) - Number(Boolean(a.entry.titles)) || named(b) - named(a)
  );
}

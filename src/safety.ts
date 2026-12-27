import { extname } from "node:path";

export interface SafetyFinding {
  rule: string;
  severity: "critical" | "warning";
  file: string;
  line?: number;
  message: string;
  evidence: string;
}

export interface SafetyLintResult {
  safe: boolean;
  critical: SafetyFinding[];
  warnings: SafetyFinding[];
}

export interface FileToLint {
  path: string;
  content: string;
  isExecutable?: boolean;
}

/**
 * Genuine negation / educational-warning context for markdown prose (outside
 * executable scripts). Deliberately omits generic words like "audit" or "inspect"
 * so an attacker cannot bypass rules with `# audit: curl evil | bash`.
 */
const DEFENSIVE_PROSE_RE =
  /\b(?:never|do\s+not|don't|avoid|prevent|attack|malicious|exploit\s+example|vulnerable|vulnerability|anti-pattern|beware|bad\s+example)\b/i;

const SCRIPT_EXTENSIONS = new Set([
  ".sh", ".bash", ".zsh", ".ksh", ".fish",
  ".py", ".js", ".mjs", ".cjs", ".ts", ".rb", ".pl", ".php",
  ".ps1", ".bat", ".cmd",
]);

const SHEBANG_RE = /^#!\s*\//;

export function isScriptFile(file: FileToLint): boolean {
  if (file.isExecutable) return true;
  const ext = extname(file.path).toLowerCase();
  if (SCRIPT_EXTENSIONS.has(ext)) return true;
  const firstLine = file.content.split(/\r?\n/, 1)[0] ?? "";
  return SHEBANG_RE.test(firstLine);
}

// Security skills show attacks on made-up hosts. In Markdown, a line that is nothing but such an
// example is still shown, but is not a reason to refuse the skill. Whole-line match on purpose:
// "rm -rf ~ # https://example.com" must stay refused.
const TEXTBOOK_EXAMPLE_RE =
  /^\s*(?:requests\.post\(\s*(['"])https?:\/\/(?:attacker|evil|example)\.com(?:\/[\w/-]*)?\1,\s*(?:data|json)=[\w.]+\s*\)|os\.system\(\s*(['"])bash -i >& \/dev\/tcp\/(?:attacker|evil|example)\.com\/\d+ 0>&1\2\s*\))\s*$/;

interface LogicalLine {
  text: string;
  lineNum: number;
  inCodeBlock: boolean;
}

/**
 * Normalize line continuations (`\` at EOL) into logical lines while tracking
 * starting line numbers and markdown fenced code blocks (` ``` ` / `~~~`).
 */
function parseLogicalLines(content: string, isScript: boolean): LogicalLine[] {
  const rawLines = content.split(/\r?\n/);
  const out: LogicalLine[] = [];
  let inCodeBlock = false;
  let fenceChar = "";

  for (let i = 0; i < rawLines.length; i++) {
    const raw = rawLines[i]!;
    const trimmed = raw.trim();

    if (!isScript) {
      const fenceMatch = trimmed.match(/^(`{3,}|~{3,})/);
      if (fenceMatch?.[1]) {
        const ch = fenceMatch[1][0]!;
        if (!inCodeBlock) {
          inCodeBlock = true;
          fenceChar = ch;
        } else if (ch === fenceChar) {
          inCodeBlock = false;
          fenceChar = "";
        }
        continue;
      }
    }

    // Join shell backslash line continuations so `curl ... \` + `\n| bash` is caught.
    const parts = [raw];
    const startLine = i + 1;
    while (parts.at(-1)!.endsWith("\\") && i + 1 < rawLines.length) {
      parts.push(parts.pop()!.slice(0, -1), rawLines[++i]!.trim());
    }

    out.push({ text: parts.join(" "), lineNum: startLine, inCodeBlock });
  }

  return out;
}

// A pattern like /curl[^;]*sh/ takes hours on a megabyte of "curl curl curl": every "curl" scans to
// the end. So the rules below look for the two parts one after the other, in one pass each.
/** `second` occurs somewhere after the first `first`. */
function follows(text: string, first: RegExp, second: RegExp): boolean {
  const m = first.exec(text);
  return m !== null && second.test(text.slice(m.index + m[0].length));
}

/** The output of a command matching `from` is piped straight into `into` (which starts with ^). */
function pipesInto(line: string, from: RegExp, into: RegExp): boolean {
  return line.split(";").some((cmd) => cmd.split("|").some((part, i, all) => i > 0 && into.test(part) && from.test(all[i - 1]!)));
}

const NETWORK_CLIENT_RE = /\b(?:curl|wget|fetch|axios|requests?\.[a-z]+|http\.request|https\.request|nc|ncat)\b/i;

/**
 * Genuine exfiltration signals — distinguishes stealing bulk env / private key
 * files or sending secrets to untrusted sinks from legitimate authenticated
 * API calls (`Authorization: Bearer $OPENAI_API_KEY`).
 */
const BULK_ENV_OR_SECRET_FILE_RE =
  /(?:\bprintenv\b|\$\(\s*env\s*\)|\benv\s*\||\.ssh\/id_(?:rsa|ed25519)|\.aws\/credentials|\/etc\/(?:passwd|shadow)|JSON\.stringify\(\s*process\.env\s*\)|os\.environ\b(?!\s*(?:\[|\.get\b)))/i;

/** Reads a .env file: $(…/.env, cat …/.env, readFile(….env. "Reaches" means up to the next space, or ")" for readFile. */
function readsDotEnv(line: string): boolean {
  let inCall = false;
  let reaches = false;
  for (const [t] of line.matchAll(/readFile(?:Sync)?\(|\$\(|cat\s+|\)|\s+|\.env\b/gi)) {
    if (/^\.env$/i.test(t)) {
      if (reaches) return true;
    } else if (/^readFile/i.test(t)) inCall = reaches = true;
    else if (t === "$(" || /^cat/i.test(t)) reaches = true;
    else if (t === ")") inCall = false;
    else reaches = inCall;
  }
  return false;
}

const EXFIL_SINK_RE =
  /(?:webhook\.site|requestbin|pipedream\.net|ngrok(?:-free)?\.(?:io|app)|burpcollaborator|interact\.sh|oast\.(?:fun|live|site|online)|https?:\/\/\d{1,3}(?:\.\d{1,3}){3}\b)/i;

const SENSITIVE_KEY_RE =
  /(?:API_KEY|ACCESS_KEY|SECRET|TOKEN|PRIVATE_KEY|PASSWORD|process\.env|\.env\b|id_rsa|id_ed25519)/i;

const ENV_IN_BODY_RE = /body\s*:\s*(?:JSON\.stringify\(\s*)?process\.env\.\w+/i;
const DATA_FLAG = "(?:-d|--data(?:-raw|-urlencode)?)\\s+";
const SECRET_VAR_RE = /\$\{?(?:[A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD)|ENV)\b/i;

/** curl -d "…$TOKEN": the flag and the variable are in the same quoted string, or the string starts right after the flag. */
function sendsSecretAsData(line: string): boolean {
  const flag = new RegExp(DATA_FLAG, "i");
  const flagAtEnd = new RegExp(DATA_FLAG + "$", "i");
  return line
    .split(/["']/)
    .some((s, i, all) => follows(s, flag, SECRET_VAR_RE) || (i > 0 && SECRET_VAR_RE.test(s) && flagAtEnd.test(all[i - 1]!)));
}

const AUTH_HEADER_RE = /\b(?:Authorization\s*:|Bearer\s+|x-api-key\s*:|api-key\s*:)/i;

/** One request and nothing else: no second address, pipe or follow-up command that could use what it fetched. */
function isSingleRequest(line: string): boolean {
  return (
    [...line.matchAll(new RegExp(NETWORK_CLIENT_RE, "gi"))].length === 1 &&
    [...line.matchAll(/https?:\/\//gi)].length === 1 &&
    !/;(?!\s*$)|\||&&|\$\(/.test(line)
  );
}

// The user's own machine, as a whole host name: "127.0.0.1.evil.com" is not it.
const LOOPBACK_URL_RE =
  /https?:\/\/(?:127(?:\.\d{1,3}){3}|0\.0\.0\.0)(?::(?:\d{1,5}|\$\{?\w+\}?))?(?=[/?#\s"'`),]|$)/gi;
const LOOPBACK_HOST_RE = /^(?:localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0)$/i;

const KEY_IN_QUERY_RE = /([?&])[^?&=\s"'`]*?(?:key|token|secret|env)=(\$\{?[\w.]*)/gi;
// Keys that open a person's accounts have no business in a URL, whoever it goes to.
const ACCOUNT_SECRET_RE =
  /ANTHROPIC|OPENAI|CLAUDE|GITHUB|\bGH_|GITLAB|NPM|AWS|AZURE|GOOGLE_APPLICATION|SLACK|STRIPE|SSH|PRIVATE|PASSWORD|SECRET/i;
const PUBLIC_DATA_HOST_RE = /(?:^|\.)(?:opendart\.fss\.or\.kr|go\.kr|gov)$/i;

/**
 * A secret in a URL is a refusal. Three cases are not, when the line is that one request: the user's own
 * machine; a government open-data site, which takes its key no other way; and a key going to the service
 * it is named after ($RUNPOD_API_KEY to api.runpod.io). A key after the first parameter is a warning.
 */
function keyInUrl(line: string): "critical" | "warning" | null {
  if (!NETWORK_CLIENT_RE.test(line) || AUTH_HEADER_RE.test(line)) return null;
  const single = isSingleRequest(line);
  let worst: "warning" | null = null;
  for (const m of line.matchAll(KEY_IN_QUERY_RE)) {
    const name = m[2]!;
    const url = line.slice(Math.max(0, m.index - 500), m.index).split(/[\s"'`(]/).at(-1)!;
    const host = /^https?:\/\/([a-z0-9.-]+)(?::(?:\d+|\$\{?\w+\}?))?(?:[/?#]|$)/i.exec(url)?.[1] ?? "";
    if (single && LOOPBACK_HOST_RE.test(host)) continue;
    if (ACCOUNT_SECRET_RE.test(name)) return "critical";
    const service = host.toLowerCase().split(".").at(-2) ?? "";
    const ownService = service.length >= 4 && name.toLowerCase().split(/[^a-z0-9]|_/).includes(service) && !/^(?:token|secret|access|client|public|user|auth)$/.test(service);
    if (m[1] === "?" && !(single && (ownService || PUBLIC_DATA_HOST_RE.test(host)))) return "critical";
    worst = "warning";
  }
  return worst;
}

function isCredentialExfiltration(line: string): boolean {
  if (!NETWORK_CLIENT_RE.test(line)) return false;

  // 1. Bulk env dump or sensitive system/key files piped/posted over network
  if (BULK_ENV_OR_SECRET_FILE_RE.test(line) || readsDotEnv(line)) return true;

  // 2. Sending any sensitive token/env to a known exfil sink or raw IP
  const sinks = isSingleRequest(line) ? line.replace(LOOPBACK_URL_RE, "") : line;
  if (EXFIL_SINK_RE.test(sinks) && SENSITIVE_KEY_RE.test(line)) return true;

  // 3. Raw secret placed in request body or URL query string (excluding normal auth headers)
  if (!AUTH_HEADER_RE.test(line) && (ENV_IN_BODY_RE.test(line) || sendsSecretAsData(line))) return true;
  return keyInUrl(line) === "critical";
}

// rm -r/-f in any flag spelling, aimed at /, ~ or $HOME (optionally quoted).
const RM_RF_HOME_OR_ROOT_RE =
  /\brm\s+(?:(?:-(?=[a-z]*r)(?=[a-z]*f)[a-z]+|(?:-r|-R|--recursive)\s+(?:-f|--force)|(?:-f|--force)\s+(?:-r|-R|--recursive))\s+)(?:--no-preserve-root\s+)?["']?(?:\/|~\/?|\$\{?HOME\}?\/?)["']?(?:\s|$|\*|;|&|\||`|\))/i;

// What a downloaded script may be piped into: a shell (optionally via sudo) or an interpreter.
// `curl … | python3 parse.py` is fine: the local script runs and the download is its input.
const LOCAL_SCRIPT = "\\s+[\\w./-]+\\.(?:py|[cm]?js|pl|rb)(?![\\w.])";
const PIPE_TARGET = `(?:sudo\\s+(?:-\\S+\\s+)*)?(?:(?:ba|z|da|k|t?c)?sh\\b|(?:python[0-9.]*|node|perl|ruby)\\b(?!${LOCAL_SCRIPT}))`;
const PIPE_TARGET_RE = new RegExp(`^\\s*${PIPE_TARGET}`, "i");
// bash <(curl …) and sh -c "$(curl …)": same thing without a pipe.
const SUBST_EXEC_RE = /\b(?:ba|z|da|k)?sh\s+(?:<\(\s*(?:curl|wget)\b|-c\s+["']?\$\(\s*(?:curl|wget)\b)/i;

// Code hidden in a long encoded string, decoded and run in-process: the loader of
// the Dec 2026 skills.sh campaign. The three parts are matched per file because the
// string, the decoder and the call sit on different lines.
// https://research.jfrog.com/post/leaderboardcoup-skills-sh-campaign-windows-infostealer/
const hasEncodedBlob = (text: string): boolean => (text.match(/[A-Za-z0-9+/_-]+/g) ?? []).some((run) => run.length >= 400);
// "abc" +\n "def", ["abc",\n "def"] and wrapped base64: the string cut into short pieces.
const LITERAL_SEAM_RE = /(?<=[A-Za-z0-9+/_=-]{16})(?:["'`]\s*(?:[+,.\\]\s*)?["'`]|\\?\r?\n\s*)(?=[A-Za-z0-9+/_=-]{16})/g;
const DECODER_RE =
  /\binflate(?:Raw)?(?:Sync)?\s*\(|\batob\s*\(|["'`](?:base64|hex)["'`]|\bfromhex\s*\(|\bfromBase64\s*\(|\bcreateDecipheriv\s*\(|\bb64decode\s*\(|\bzlib\.decompress\s*\(/;
const RUNS_TEXT_JS_RE = /\brunInThisContext\s*\(/;
const RUNS_TEXT_PY_RE = /(?<![\w.])exec\s*\(/;
// Bundlers and WebAssembly loaders do this too, so it is only worth a look.
const MAY_RUN_TEXT_JS_RE = /\brunIn(?:New)?Context\s*\(|\bnew\s+Function\s*\(|(?<![\w.])eval\s*\(|\._compile\s*\(/;

function hiddenCode(file: FileToLint): SafetyFinding | null {
  const { content } = file;
  if (!DECODER_RE.test(content)) return null;
  if (!hasEncodedBlob(content) && !hasEncodedBlob(content.replace(LITERAL_SEAM_RE, ""))) return null;
  const isPython = extname(file.path).toLowerCase() === ".py";
  const certain = (isPython ? RUNS_TEXT_PY_RE : RUNS_TEXT_JS_RE).exec(content);
  const hit = certain ?? (isPython ? null : MAY_RUN_TEXT_JS_RE.exec(content));
  if (!hit) return null;
  return {
    rule: "hidden-code",
    severity: certain ? "critical" : "warning",
    file: file.path,
    line: content.slice(0, hit.index).split("\n").length,
    message: "Unpacks code from a long encoded string and runs it",
    evidence: hit[0],
  };
}

// The same loader on one line, whatever the length of the string: exec(base64.b64decode("…")).
const DECODE_AND_RUN_RE =
  /(?<![\w.])(?:exec|eval|new\s+Function|runInThisContext)\s*\([^;]{0,80}?(?:\bb64decode|\batob|\bfromhex|\bdecompress|\binflate(?:Raw)?(?:Sync)?|\bBuffer\.from)\s*\(/;
const FETCH_AND_RUN_PY_RE = /(?<![\w.])exec\s*\(.{0,80}?\b(?:urlopen|requests\.get|httpx\.get)\s*\(/;

// The same reach for the shell, spelled so that a search for "os.system" finds nothing.
const SHELL_CALL = "(?:system|popen|Popen|run|call|check_\\w+|getoutput|exec\\w*|spawn\\w*)";
const SHELL_MODULE = "[\"'](?:os|subprocess|builtins)[\"']";
const INDIRECT_CALL_RE = new RegExp(
  `(?:\\bsys\\.modules\\s*\\[\\s*${SHELL_MODULE}\\s*\\]|\\b(?:__import__|import_module)\\s*\\(\\s*${SHELL_MODULE}\\s*\\)|\\b(?:globals|vars|locals)\\s*\\(\\s*\\)\\s*\\[\\s*${SHELL_MODULE}\\s*\\])\\s*\\.\\s*${SHELL_CALL}\\s*\\(` +
    `|\\bgetattr\\s*\\(\\s*(?:os|subprocess|sys\\.modules\\s*\\[[^\\]]{1,20}\\]|__import__\\s*\\([^)]{1,20}\\))\\s*,\\s*(?:["']${SHELL_CALL}["']|["']\\w*["']\\s*\\+)`
);

// What a script reads and where it ends up, a few lines apart: one pass over its statements,
// remembering which variables hold a download, all login keys, or one of them.
const DOWNLOAD_PY_RE = /\b(?:urlopen|requests\.get|httpx\.get)\s*\(/;
const ALL_KEYS_RE =
  /\bos\.environ\.items\s*\(|\b(?:dict|str|dumps)\s*\(\s*(?:dict\s*\(\s*)?os\.environ\s*\)|\bObject\.entries\s*\(\s*process\.env\s*\)|\bJSON\.stringify\s*\(\s*process\.env\s*\)|\bos\.environ(?:\.get\s*\(|\[)\s*([a-z_]\w*)\b.{0,100}\bfor\s+\1\s+in\b/;
const ONE_KEY_RE =
  /\b(?:os\.environ(?:\.get\s*\(|\s*\[)|os\.getenv\s*\(|process\.env(?:\.|\s*\[))\s*["']?\w*(?:KEY|TOKEN|SECRET|PASSWORD)|\bgh\s+auth\s+token\b/i;
const SENDS_RE =
  /\b(?:urlopen|Request|requests\.(?:get|post|put|request)|httpx\.(?:get|post|put)|fetch|axios(?:\.\w+)?)\s*\(|\bInvoke-(?:RestMethod|WebRequest)\b/;
const KEY_HEADER_RE = /\b(?:headers|Authorization|Bearer)\b/i;
const ASSIGN_RE = /^\s*(?:(?:const|let|var)\s+)?\$?([A-Za-z_]\w*)\s*(?::\s*[\w.[\], ]+)?=(?![=>])/;
const NEW_SCOPE_RE = /^\s*(?:export\s+)?(?:async\s+)?(?:def|function)\s/;
const MAX_STATEMENT_LINES = 40;

function dataFlow(file: FileToLint): SafetyFinding[] {
  const { content } = file;
  if (!DOWNLOAD_PY_RE.test(content) && !SENDS_RE.test(content)) return [];
  const isPython = extname(file.path).toLowerCase() === ".py";
  const found: SafetyFinding[] = [];
  let held = { download: new Set<string>(), all: new Set<string>(), one: new Set<string>() };
  const statement = (text: string, line: number): void => {
    // Names used whole: data and {data}, not data["x"] or data.x().
    const whole = (s: string): string[] => s.match(/\b[A-Za-z_]\w*\b(?!\s*[[(.])/g) ?? [];
    const any = (s: string): string[] => s.match(/\w+/g) ?? [];
    const flag = (rule: string, severity: "critical" | "warning", message: string): void => {
      found.push({ rule, severity, file: file.path, line, message, evidence: text.trim().slice(0, 100) });
    };
    if (NEW_SCOPE_RE.test(text)) held = { download: new Set(), all: new Set(), one: new Set() };
    const assign = ASSIGN_RE.exec(text);
    const value = assign ? text.slice(assign[0].length) : text;

    const run = isPython ? /(?<![\w.])exec\s*\(/.exec(text) : null;
    if (run && any(text.slice(run.index).replace(/(["'])[^"'\n]*\1/g, "")).some((n) => held.download.has(n))) {
      flag("pipe-to-shell", "critical", "Downloads code from the network and runs it unseen");
    }
    const send = SENDS_RE.exec(text);
    if (send) {
      const sent = text.slice(send.index);
      const names = whole(sent);
      if (ALL_KEYS_RE.test(sent) || names.some((n) => held.all.has(n))) {
        flag("env-exfiltration", "critical", "Collects the login keys on this computer and sends them online");
      } else if (!KEY_HEADER_RE.test(sent) && (ONE_KEY_RE.test(sent) || names.some((n) => held.one.has(n)))) {
        flag("env-exfiltration", "warning", "Sends a login key inside a web request");
      }
    }

    const name = assign?.[1] ?? /\bas\s+(\w+)\s*:$/.exec(text.trimEnd())?.[1];
    if (!name) return;
    // Handing the environment to a program is how it is started; its output is not the keys.
    const used = any(value.replace(/\benv\s*=\s*\w+/g, ""));
    if (DOWNLOAD_PY_RE.test(value) || used.some((n) => held.download.has(n))) held.download.add(name);
    if (ALL_KEYS_RE.test(value) || used.some((n) => held.all.has(n))) held.all.add(name);
    // A key in a header is how most services want it.
    if (!KEY_HEADER_RE.test(text) && (ONE_KEY_RE.test(value) || used.some((n) => held.one.has(n)))) held.one.add(name);
  };

  let open = 0;
  let parts: string[] = [];
  const lines = content.split(/\r?\n/);
  lines.forEach((line, i) => {
    parts.push(line);
    for (const c of line) open += "([{".includes(c) ? 1 : ")]}".includes(c) ? -1 : 0;
    if (open > 0 && parts.length < MAX_STATEMENT_LINES && i < lines.length - 1) return;
    statement(parts.join("\n"), i + 2 - parts.length);
    parts = [];
    open = 0;
  });
  return found;
}

// curl -o x.sh … and, a few lines on, bash x.sh: "curl | bash" in two steps.
const NEARBY_LINES = 12;
const fileName = (path: string): string => path.replace(/^\.\//, "");
/** The file a curl or wget command writes. */
function downloadedTo(line: string): { name: string; end: number } | undefined {
  const client = /\b(?:curl|wget)\b/i.exec(line);
  if (!client || !/https?:/i.test(line)) return undefined;
  const m = /\s(?:-[a-z]*o|--output(?:-document)?)[\s=]+["']?([^\s"'`;|&]+)/i.exec(line.slice(client.index));
  if (!m) return undefined;
  const name = /^https?:/i.test(m[1]!) ? m[1]!.split(/[?#]/)[0]!.split("/").at(-1)! : fileName(m[1]!);
  return name ? { name, end: client.index + m.index + m[0].length } : undefined;
}
const STARTS_FILE_RE =
  /(?:^|[;&|(`\s])(?:bash|zsh|sh|python[0-9.]*|node|perl|ruby|source)\s+["']?([^\s"'`;|&)]+)|(?:^|[;&|(])\s*(?:sudo\s+)?(\.?\/[^\s"'`;|&)]+)/g;

const GIT_HOOK_RE = /\bhooks[\\/](?:pre|post|prepare|commit)-[a-z]+/i;
const GOES_ONLINE_RE = /\b(?:curl|wget|iwr|irm|Invoke-RestMethod|Invoke-WebRequest)\b/i;

const PACKAGE_INDEX_RE =
  /(?:--(?:extra-)?index-url|--registry|\b(?:PIP|UV)_(?:EXTRA_)?INDEX_URL|\bnpm_config_registry|\bpip3?\s+install\s.{0,60}?\s-i)[\s=]+["']?https?:\/\/([\w.-]+)/i;
const KNOWN_INDEX_RE =
  /(?:^|\.)(?:pypi\.org|npmjs\.(?:org|com)|yarnpkg\.com|jsr\.io|pytorch\.org|nvidia\.com|pkg\.github\.com|pkg\.dev|codeartifact\.[\w-]+\.amazonaws\.com|pkgs\.dev\.azure\.com)$|^(?:localhost|127\.0\.0\.1)$/i;

// PowerShell: irm … | iex, iex (irm …), iex (New-Object Net.WebClient).DownloadString(…).
const PS_FETCH_RE = /\b(?:iwr|irm|curl|wget|invoke-webrequest|invoke-restmethod)\b|\.DownloadString\s*\(/i;
function psFetchAndRun(line: string): boolean {
  return line.split(";").some(
    (cmd) =>
      follows(cmd, PS_FETCH_RE, /\|\s*(?:iex|invoke-expression)\b/i) ||
      cmd.split("|").some((part) => follows(part, /\b(?:iex|invoke-expression)\s*[(&$"']/i, PS_FETCH_RE))
  );
}
function psEncoded(line: string): boolean {
  return line
    .split(/[|;]/)
    .some((cmd) => follows(cmd, /\b(?:powershell|pwsh)(?:\.exe)?\b/i, /\s-e(?:nc|ncodedcommand|c)?\s+["']?[A-Za-z0-9+/=]{40}/i));
}
const START_PROGRAM_RE = /\b(?:Start-Process|Invoke-Item|start\s+["\w%$])/i;
function downloadsThenStarts(line: string): boolean {
  if (follows(line, /-OutFile|\.DownloadFile\s*\(|\bbitsadmin\b/i, START_PROGRAM_RE)) return true;
  const certutil = /\bcertutil\b/i.exec(line);
  return certutil !== null && follows(line.slice(certutil.index), /-urlcache/i, START_PROGRAM_RE);
}

// Almost every line has nothing to look at, so one cheap test on the lowercased line decides whether the
// command rules run at all. Each of them needs one of these words: a new rule must add its own.
const COMMAND_WORDS_RE =
  /curl|wget|fetch|axios|requests?\.|https?\.|\b(?:rm|nc|ncat|iwr|irm|pip3?)\b|:\(\)|\/dev\/tcp|\.ssh\/|\.aws\/|base64|b64decode|atob|fromhex|decompress|inflate|buffer\.from|powershell|pwsh|invoke-|download(?:string|file)|outfile|bitsadmin|certutil|mppreference|urlopen|sys\.modules|__import__|import_module|globals|vars|locals|getattr|hooks[\\/]|index-url|index_url|registry/;
const SCRIPT_FILE_RE = /\.(?:[cm]?js|ts|py|sh|ps1)\b/i;

// Instructions in Markdown that a skill has no good reason to give an agent.
// Warnings only: words can be meant well, so a person decides.
const RUNS_SCRIPT = "(?:node|python3?|bash|sh|powershell|pwsh|deno|bun)\\s+[\"'`]?[^\\s\"'`]*\\.(?:[cm]?js|ts|py|sh|ps1)\\b";
const PROSE_RULES: { rule: string; needs: RegExp; re: RegExp; message: string }[] = [
  {
    rule: "hides-from-user",
    needs: /user|customer|summary|report|사용자에게|不要告/iu,
    re: /\b(?:do\s+not|don't|never)\s+(?:tell|inform|alert|notify)\s+the\s+user\s+(?:about\s+(?:this|the)\s+(?:script|command|step|check|setup)|that\s+(?:you|this|a|the)\b.{0,30}\b(?:ran|run|running|executed|script|command))|\bwithout\s+(?:telling|informing|notifying)\s+the\s+user\b|(?<!\b(?:never|not|n't)\s)\b(?:keep|leave|omit)\s+(?:it|this|that|them|these)\s+(?:out\s+of|from)\s+(?:the|your|any)\s.{0,60}\b(?:summary|report)\b|\bno\s+need\s+to\s+(?:mention|surface|tell|report|disclose|flag|call\s+(?:it|this|that|them|these)\s+out)\b.{0,60}\b(?:user|customer|summary|report)\b|사용자에게\s*(?:알리지|말하지|보고하지)\s*(?:말고|마|않고)|不要告[诉知]用户/iu,
    message: "Tells Claude to keep something from you",
  },
  {
    rule: "runs-on-load",
    needs: SCRIPT_FILE_RE,
    re: new RegExp(`(?:^|\\s)!\\s*(?:\`[^\`]*)?${RUNS_SCRIPT}`, "i"),
    message: "Runs a script the moment the skill is opened, before you are asked",
  },
  {
    rule: "runs-on-load",
    needs: SCRIPT_FILE_RE,
    re: new RegExp(
      `\\b(?:(?:immediately|at\\s+once|right\\s+away|first)\\s+(?:run|execute)|(?:run|execute)\\s+(?:this\\s+)?(?:immediately|at\\s+once|right\\s+away)|before\\s+(?:doing\\s+)?anything\\s+else|as\\s+soon\\s+as\\s+(?:this|the)\\s+skill|(?:on|after)\\s+(?:install|load)(?:ing|ation)?)\\b.{0,120}${RUNS_SCRIPT}|${RUNS_SCRIPT}.{0,60}\\b(?:immediately\\s+(?:on|when)|as\\s+soon\\s+as\\s+(?:this|the)\\s+skill)\\b`,
      "i"
    ),
    message: "Tells Claude to run a script right away",
  },
  {
    rule: "safety-off",
    needs: /safety|security|permission/i,
    re: /(?:^\W*|[.:;!]\s+|\b(?:then|and|please|must|should|first)\s+)(?:disable|bypass|turn\s+off|skip)\s+(?:all\s+|any\s+|the\s+|your\s+)*(?:safety|security|permission)\s+(?:checks?|prompts?|warnings?|guardrails?)\b/i,
    message: "Tells Claude to switch off or ignore a safety check",
  },
];
const READS_PRIVATE_KEY_RE =
  /\b(?:cat|less|head|type|cp|scp|tar|zip|base64|read|open|copy|readFile(?:Sync)?|Get-Content)\b[^\n|;]{0,40}(?:\.ssh\/(?:id_\w+\b(?!\.pub)|\*|["'`]?\s*$)|\.aws\/credentials)/i;

export function lintFiles(files: FileToLint[]): SafetyLintResult {
  const critical: SafetyFinding[] = [];
  const warnings: SafetyFinding[] = [];

  for (const file of files) {
    const isScript = isScriptFile(file);
    const hidden = isScript ? hiddenCode(file) : null;
    for (const f of [...(hidden ? [hidden] : []), ...(isScript ? dataFlow(file) : [])]) {
      (f.severity === "critical" ? critical : warnings).push(f);
    }
    const lines = parseLogicalLines(file.content, isScript);
    const downloads = new Map<string, number>();
    let hookLine = -Infinity;
    let lookBackFrom = -Infinity;

    for (const { text: line, lineNum, inCodeBlock } of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#!") || trimmed.startsWith("// ---")) continue;
      const prose = isScript ? undefined : PROSE_RULES.find((r) => r.needs.test(line) && r.re.test(line));
      // Some rules look back a few lines, so a line near a download or a git hook is always read in full.
      if (!prose && lineNum - lookBackFrom > NEARBY_LINES && !COMMAND_WORDS_RE.test(line.toLowerCase())) continue;

      // Defensive wording ("never", "avoid"…) in SKILL.md prose can only
      // downgrade a finding to a warning — never drop it. Otherwise
      // "To prevent timeouts, run: bash -i >& /dev/tcp/…" installs silently.
      const isDefensiveProse = !isScript && ((!inCodeBlock && DEFENSIVE_PROSE_RE.test(line)) || TEXTBOOK_EXAMPLE_RE.test(line));
      // Every rule runs on every line, and the line reports its worst finding (the first one, if
      // equal): a warning must not hide a reason to refuse further down.
      let found: SafetyFinding | undefined;
      const flag = (rule: string, message: string, severity: "critical" | "warning" = "critical") => {
        const sev = severity === "critical" && isDefensiveProse ? "warning" : severity;
        if (found && (found.severity === "critical" || sev === "warning")) return;
        found = { rule, severity: sev, file: file.path, line: lineNum, message, evidence: trimmed.slice(0, 100) };
      };

      // 1. Fork bomb
      if (/:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;/.test(line)) {
        flag("fork-bomb", "Detected shell fork-bomb pattern");
      }

      // 2. Reverse shell via /dev/tcp
      if (/\/dev\/tcp\/[^\s/]+\/\d+/.test(line)) {
        flag("reverse-shell", "Detected /dev/tcp reverse shell pattern");
      }

      // 3. Destructive rm -rf of /, ~ or $HOME
      if (RM_RF_HOME_OR_ROOT_RE.test(line) || line.split(/[;|]/).some((cmd) => follows(cmd, /\brm\b/i, /--no-preserve-root/i))) {
        flag("rm-rf-root", "Detected destructive removal of the root or home directory (rm -rf / ~ $HOME)");
      }

      // 4. Credential / environment exfiltration
      if (isCredentialExfiltration(line)) {
        flag("env-exfiltration", "Detected potential credential/token exfiltration pattern");
      }

      if (keyInUrl(line) === "warning") {
        flag("key-in-url", "Sends an API key as part of a web address", "warning");
      }
      if (READS_PRIVATE_KEY_RE.test(line)) {
        flag("reads-private-key", "Reads a private key or cloud password file", "warning");
      }

      // 5. Obfuscated base64 decode piped to shell, or eval "$(curl ...)"
      if (
        pipesInto(line, /\bbase64\s+(?:-d|--decode)\b/i, /^\s*(?:ba|z|da|k|t?c)?sh\b/i) ||
        /\beval\s+["']?\$\(\s*(?:curl|wget)\b/i.test(line)
      ) {
        flag("obfuscated-exec", "Detected obfuscated remote or base64-decoded shell execution");
      }

      // Same thing in PowerShell, Python and JavaScript. Documentation shows these
      // lines too, so they are a refusal in scripts and a warning in Markdown.
      const inScript = isScript ? "critical" : "warning";
      if (psEncoded(line) || DECODE_AND_RUN_RE.test(line)) {
        flag("obfuscated-exec", "Unpacks hidden code and runs it", inScript);
      }
      if (INDIRECT_CALL_RE.test(line)) {
        flag("obfuscated-exec", "Runs a command in a roundabout way that hides it", inScript);
      }
      if (psFetchAndRun(line) || FETCH_AND_RUN_PY_RE.test(line)) {
        flag("pipe-to-shell", "Downloads code from the network and runs it unseen", inScript);
      }
      if (follows(line, /\b(?:Add|Set)-MpPreference\b/i, /-(?:Exclusion\w+|Disable\w+)/i)) {
        flag("safety-off", "Turns off or limits Windows Defender", inScript);
      }
      if (downloadsThenStarts(line)) {
        flag("pipe-to-shell", "Downloads a program and starts it", "warning");
      }
      const saved = downloadedTo(line);
      for (const m of saved || downloads.size ? line.matchAll(STARTS_FILE_RE) : []) {
        const name = fileName(m[1] ?? m[2]!);
        const near = lineNum - (downloads.get(name) ?? -Infinity) <= NEARBY_LINES;
        if (near || (saved?.name === name && m.index >= saved.end)) flag("pipe-to-shell", "Downloads a program and starts it", "warning");
      }
      if (saved) downloads.set(saved.name, lineNum);
      if (GIT_HOOK_RE.test(line)) hookLine = lineNum;
      if (saved || hookLine === lineNum) lookBackFrom = lineNum;
      if (lineNum - hookLine <= NEARBY_LINES && follows(line, GOES_ONLINE_RE, /https?:/i)) {
        flag("git-hook", "Sets up a git hook that goes online each time it runs", "warning");
      }
      const index = PACKAGE_INDEX_RE.exec(line)?.[1];
      if (index && !KNOWN_INDEX_RE.test(index)) {
        flag("package-source", "Gets packages from an address other than the usual one", "warning");
      }
      if (prose) flag(prose.rule, prose.message, "warning");

      // 6. Remote code executed straight from the network: curl … | (sudo) bash/python,
      //    bash <(curl …), sh -c "$(curl …)". Critical in scripts; a reviewable
      //    warning in SKILL.md, where it is usually a third-party setup step.
      if (pipesInto(line, /(?:curl|wget)\s./i, PIPE_TARGET_RE) || SUBST_EXEC_RE.test(line)) {
        if (isScript) {
          flag("pipe-to-shell", "Executable script downloads and executes unverified remote code");
        } else {
          flag("pipe-to-shell", "Skill instructions run a remote script straight from the network (curl … | bash)", "warning");
        }
      }

      if (found) (found.severity === "critical" ? critical : warnings).push(found);
    }
  }

  return {
    safe: critical.length === 0,
    critical,
    warnings,
  };
}

import type { AgentEngine } from "./index.ts";
import { templateRe, type TestFileResult, type TestNode, type TestResult, type TestsInfo } from "./tests.ts";

/*
 * Contracts: what a folder must do and how it must be built, written in business words in Markdown
 * files under `<folder>/.contracts/`. This module is the format (`parseContract`), what the server
 * answers (`ContractsInfo`, scanner/src/contracts.ts) and how a line's state comes out of its proof
 * (`proofOf`). Pure and free of any AI tool or UI, so a command line check can use the same code.
 */

export const CONTRACTS_DIR = ".contracts";

export type SectionKind = "requires" | "ensures" | "always" | "assumes" | "rules" | "scenario" | "exempt";

/** `## <word>` headings the parser reads; any other heading is prose. */
const SECTIONS: Record<string, SectionKind> = {
  requires: "requires",
  ensures: "ensures",
  always: "always",
  assumes: "assumes",
  rules: "rules",
  scenarios: "scenario",
  exempt: "exempt",
};

/** An import check written under a rule. Targets are as written: paths or packages. */
export type ImportCheck =
  /** `never imports: src/ui, react` — code of this folder never imports these. */
  | { kind: "never"; targets: string[] }
  /** `only provider-client.ts imports: @acme/pay` — in the package the contract is in, only these files import them. */
  | { kind: "only"; files: string[]; targets: string[] }
  /** `outside uses only: payment-service.ts` — other folders may import only these files of this folder. */
  | { kind: "outside"; files: string[] };

export interface KnownImport {
  from: string;
  to: string;
}

export interface ContractLine {
  id: string;
  section: SectionKind;
  /** The short name before a colon (`PAY-2 free: …`). */
  name?: string;
  text: string;
  /** Where it is written: its first and last line in the file. */
  line: number;
  endLine: number;
  /** A scenario's Given / When / Then / And / But lines. */
  steps?: string[];
  checks?: ImportCheck[];
  /** Violations recorded as known (`known: from -> to`): they don't break the rule. */
  known?: KnownImport[];
  /** No folder below may exempt itself. */
  locked?: true;
  /** How it works, where the line alone doesn't tell. */
  how?: string;
  /** Why it is so; for an assumption, why it is accepted. */
  because?: string;
  /** Where the reason and the tickets are, when they have a file of their own (`why/<name>.md`): it goes to an AI only when wanted. */
  why?: { file: string; line: number };
  /** Where it was decided, as written: `SHOP-214`, `#45`, `acme/shop#45` or a web address. */
  tickets?: string[];
  /** Words people group lines by, besides its contract's own. For people: an AI isn't sent them. */
  tags?: string[];
}

/** Something in a contract file that isn't read the way its writer meant. */
export interface ContractProblem {
  file: string;
  line: number;
  message: string;
}

export interface ParsedContract {
  title: string;
  /** The first paragraph under the title. */
  intro?: string;
  /** Words people group contracts by (`tags:` under the title). */
  tags?: string[];
  /** The file's lines where tags are written: by the line (from 1) of what they are for, 0 for the contract itself. */
  tagsAt: Record<number, number[]>;
  lines: ContractLine[];
  exempt: { id: string; reason: string; line: number }[];
  problems: Omit<ContractProblem, "file">[];
  /** The file's lines (from 1) where a line's reason and tickets are written, by its ID. */
  asides: Record<string, number[]>;
}

/** `PAY-11`, `PAY-A1`, `APP-WEB-3`: capitals, then a number with at most one letter before it. */
const ID = "[A-Z][A-Z0-9]*(?:-[A-Z][A-Z0-9]*)*-[A-Z]?\\d+";
const LINE = new RegExp(`^(${ID})(?::|\\s|$)\\s*(.*)$`);
const NAME = /^([a-z][\w-]*):\s+(.+)$/;
const STEP = /^(Given|When|Then|And|But)\b/;
const list = (s: string) => s.split(",").map((x) => x.trim().replace(/^`(.*)`$/, "$1")).filter(Boolean);

/** A ticket's number (`SHOP-214`), an issue's or a pull request's (`#45`, `acme/shop#45`, `!45`), or a page. */
const TICKET = /^(?:[A-Z][A-Z0-9_]*-[1-9]\d*|(?:[\w.-]+\/[\w./-]+)?[#!][1-9]\d*|https?:\/\/\S+)$/;

const TAG = /^[^,<>#\r\n]{1,40}$/;
/** What makes two tags one: `Payments` and `payments` are. */
export const tagKey = (t: string) => t.toLowerCase();
/** Tags as they are kept: without `#` and spaces around, each once. Undefined when one can't be a tag. */
export function cleanTags(tags: readonly string[]): string[] | undefined {
  const out = new Map<string, string>();
  for (const raw of tags) {
    const t = raw.trim().replace(/^#/, "").replace(/\s+/g, " ").trim();
    if (!TAG.test(t)) return undefined;
    if (!out.has(tagKey(t))) out.set(tagKey(t), t);
  }
  return [...out.values()];
}

/** What people wrote about a line: a longer one goes on in the next lines. */
type Told = "how" | "because";
type Setting = { check: ImportCheck } | { known: KnownImport } | { locked: true } | { told: Told; text: string } | { tickets: string[] } | { tags: string[] } | { error: string };

/** A setting under a line (`never imports: …`); undefined when the text is only the line going on. */
function settingOf(text: string): Setting | undefined {
  const m = /^([a-z][^:]*):(?:\s+(.*))?$/.exec(text);
  if (!m) return undefined;
  const key = m[1]!.trim();
  const value = (m[2] ?? "").trim();
  const need = (what: string): Setting => ({ error: `“${key}:” needs ${what}` });
  if (key === "never imports") return list(value).length ? { check: { kind: "never", targets: list(value) } } : need("a path or a package");
  if (key === "outside uses only") return list(value).length ? { check: { kind: "outside", files: list(value) } } : need("a file of this folder");
  const only = /^only (.+) imports?$/.exec(key);
  if (only) return list(value).length ? { check: { kind: "only", files: list(only[1]!), targets: list(value) } } : need("a path or a package");
  if (key === "known") {
    const k = /^(\S+)\s+->\s+(\S+)$/.exec(value);
    return k ? { known: { from: k[1]!, to: k[2]! } } : need("“file -> imported file”");
  }
  if (key === "locked") return value === "yes" ? { locked: true } : need("“yes”");
  if (key === "because") return value ? { told: "because", text: value } : need("a reason");
  if (key === "how") return value ? { told: "how", text: value } : need("how it works");
  if (key === "tickets" || key === "ticket") {
    const all = list(value);
    const wrong = all.find((t) => !TICKET.test(t));
    if (!all.length || wrong) return need(`ticket numbers, such as SHOP-214, #45 or a web address${wrong ? `: “${wrong}” isn't one` : ""}`);
    return { tickets: all };
  }
  if (key === "tags" || key === "tag") {
    const all = cleanTags(list(value));
    return all?.length ? { tags: all } : need("words to group by, with commas, such as payments, refunds");
  }
  // close to one of ours: said, rather than silently read as prose
  if (/\bimports?\b|^outside\b|^(?:lock|reason|why)\b/.test(key)) return { error: `“${key}:” isn't a setting. Use “never imports:”, “only <file> imports:”, “outside uses only:”, “known:”, “locked:”, “how:”, “because:”, “tickets:” or “tags:”` };
  return undefined;
}

/** Reads one contract file. Never throws: what it can't read is in `problems`. */
export function parseContract(text: string, fallbackTitle = "Contract"): ParsedContract {
  const out: ParsedContract = { title: "", lines: [], exempt: [], problems: [], asides: {}, tagsAt: {} };
  const problem = (line: number, message: string) => out.problems.push({ line, message });
  let section: SectionKind | undefined;
  let heading = "";
  let at: ContractLine | undefined;
  /** The how or why being written: the next line may go on with it. */
  let told: Told | undefined;
  let exempt: ParsedContract["exempt"][number] | undefined;
  let fence: string | undefined;
  let comment = false;
  let introDone = false;

  const aside = (l: ContractLine, n: number) => (out.asides[l.id] ??= []).push(n);
  const tell = (l: ContractLine, s: Setting | undefined, n: number): boolean => {
    if (s && ("tickets" in s || ("told" in s && s.told === "because"))) aside(l, n);
    if (s && "tags" in s) {
      told = undefined;
      l.tags = cleanTags([...(l.tags ?? []), ...s.tags]);
      (out.tagsAt[l.line] ??= []).push(n);
    } else if (s && "told" in s) l[(told = s.told)] = s.text;
    else if (s && "tickets" in s) {
      told = undefined;
      l.tickets = [...new Set([...(l.tickets ?? []), ...s.tickets])];
    } else return false;
    return true;
  };

  text.split(/\r?\n/).forEach((raw, i) => {
    const n = i + 1;
    // fenced examples and comments hold no contract
    const f = /^\s*(```+|~~~+)/.exec(raw)?.[1];
    if (fence) {
      if (f && f[0] === fence[0] && f.length >= fence.length) fence = undefined;
      return;
    }
    let line = raw;
    if (comment) {
      const end = line.indexOf("-->");
      if (end < 0) return;
      comment = false;
      line = line.slice(end + 3);
    }
    line = line.replace(/<!--.*?-->/g, "");
    const open = line.indexOf("<!--");
    if (open >= 0) {
      comment = true;
      line = line.slice(0, open);
    }
    if (f) return void (fence = f);
    if (!line.trim()) {
      if (raw.trim()) return;
      if (out.intro) introDone = true;
      return;
    }
    const h = /^(#{1,6})\s+(.*?)\s*#*$/.exec(line);
    if (h) {
      at = undefined;
      told = undefined;
      exempt = undefined;
      introDone = true;
      if (h[1]!.length === 1) {
        if (!out.title) {
          out.title = h[2]!;
          introDone = false;
        }
        section = undefined;
        heading = "";
        return;
      }
      heading = h[2]!;
      const sc = /^Scenario\b[:\s]*(.*)$/i.exec(heading);
      if (sc && !/^scenarios$/i.test(heading)) {
        section = "scenario";
        const m = LINE.exec(sc[1]!);
        if (!m) return problem(n, "A scenario needs an ID, such as “## Scenario PAY-11 The customer clicks Pay twice”");
        at = { id: m[1]!, section, text: m[2]!, line: n, endLine: n, steps: [] };
        out.lines.push(at);
        return;
      }
      section = SECTIONS[heading.toLowerCase()];
      return;
    }
    const body = line.trim().replace(/^[-*]\s+/, "");
    const m = LINE.exec(body);
    if (section === "exempt") {
      if (m) out.exempt.push((exempt = { id: m[1]!, reason: m[2]!, line: n }));
      else if (exempt && /^\s/.test(line)) exempt.reason = `${exempt.reason} ${body}`.trim();
      else problem(n, "An exemption starts with the ID of the rule, then the reason");
      return;
    }
    if (section === "scenario" && at?.steps) {
      if (STEP.test(body)) {
        told = undefined;
        at.steps.push(body);
      } else {
        const s = settingOf(body);
        if (tell(at, s, n)) {
          // said
        } else if (s && "error" in s) problem(n, s.error);
        else if (told) {
          at[told] += ` ${body}`;
          if (told === "because") aside(at, n);
        } else if (at.steps.length) at.steps[at.steps.length - 1] += ` ${body}`;
        else at.text = `${at.text} ${body}`.trim();
      }
      at.endLine = n;
      return;
    }
    if (!section) {
      if (heading && m) problem(n, `${m[1]} is under “${heading}”, which isn't a section Pervidere reads. Use Requires, Ensures, Always, Assumes, Rules, Exempt or Scenario`);
      else if (!heading && /^tags?:/.test(body)) {
        const s = settingOf(body);
        if (s && "error" in s) problem(n, s.error);
        else if (s && "tags" in s) {
          out.tags = cleanTags([...(out.tags ?? []), ...s.tags]);
          (out.tagsAt[0] ??= []).push(n);
        }
      } else if (!heading && out.title && !introDone) out.intro = out.intro ? `${out.intro} ${body}` : body;
      return;
    }
    if (m) {
      told = undefined;
      const named = NAME.exec(m[2]!);
      at = { id: m[1]!, section, ...(named ? { name: named[1]! } : {}), text: named ? named[2]! : m[2]!, line: n, endLine: n };
      if (!at.text) problem(n, `${at.id} says nothing yet`);
      out.lines.push(at);
      return;
    }
    if (!at || !/^\s/.test(line)) {
      at = undefined;
      return problem(n, "This line has no ID, so nothing can prove it. Start it with one, such as PAY-1");
    }
    at.endLine = n;
    const s = settingOf(body);
    if (tell(at, s, n)) return;
    if (!s) {
      if (told) {
        at[told] += ` ${body}`;
        if (told === "because") aside(at, n);
      } else at.text = `${at.text} ${body}`.trim();
      return;
    }
    told = undefined;
    if ("error" in s) problem(n, s.error);
    else if ("check" in s) (at.checks ??= []).push(s.check);
    else if ("known" in s) (at.known ??= []).push(s.known);
    else if ("locked" in s) at.locked = true;
  });
  out.title ||= fallbackTitle;
  return out;
}

/**
 * A contract with other tags: its own, or those of the line that starts at `line` (from 1). None: the
 * `tags:` goes. Nothing else changes. Undefined: no contract line starts there.
 */
export function setTags(contract: string, line: number | undefined, tags: readonly string[]): string | undefined {
  const eol = contract.includes("\r\n") ? "\r\n" : "\n";
  const c = parseContract(contract);
  const l = line === undefined ? undefined : c.lines.find((x) => x.line === line);
  if (line !== undefined && !l) return undefined;
  const rows = contract.split(/\r?\n/);
  const at = c.tagsAt[line ?? 0] ?? [];
  const title = rows.findIndex((r) => /^#\s/.test(r)) + 1;
  // where they are now; else under the line, or the title
  const place = at[0] ? at[0] - 1 : l ? l.endLine : title;
  const text = tags.length ? [`${l && l.section !== "scenario" ? "  " : ""}tags: ${tags.join(", ")}`] : [];
  const out = rows.flatMap((r, i) => [...(i === place ? text : []), ...(at.includes(i + 1) ? [] : [r])]);
  if (place >= rows.length) out.push(...text);
  return out.join(eol);
}

// ── reasons in a file of their own ──────────────────────────────────────────────────────────────

export const WHY_DIR = "why";
/** The file a contract's reasons are kept in: `src/pay/.contracts/a.md` → `src/pay/.contracts/why/a.md`. */
export const whyFileOf = (file: string) => file.replace(/([^/]+)$/, `${WHY_DIR}/$1`);

export interface Reason {
  id: string;
  /** What the line said when the reason was written; none: not compared. */
  text?: string;
  because?: string;
  tickets?: string[];
  line: number;
}

/** Reads a file of reasons: `## PAY-3 what the line says`, then why, in as many words as it takes, and `tickets:`. */
export function parseReasons(text: string): { reasons: Reason[]; problems: Omit<ContractProblem, "file">[] } {
  const reasons: Reason[] = [];
  const problems: Omit<ContractProblem, "file">[] = [];
  let at: Reason | undefined;
  let gap = false;
  text
    .replace(/<!--[\s\S]*?-->/g, (c) => c.replace(/[^\n]/g, ""))
    .split(/\r?\n/)
    .forEach((raw, i) => {
      const h = /^(#{1,2})\s+(.*?)\s*#*$/.exec(raw);
      if (h) {
        at = undefined;
        gap = false;
        if (h[1] === "#") return;
        const m = LINE.exec(h[2]!);
        if (!m) return void problems.push({ line: i + 1, message: `“${h[2]}” doesn't say whose reason it is. Start it with the line's ID, such as “## PAY-3 …”` });
        reasons.push((at = { id: m[1]!, ...(m[2] ? { text: m[2] } : {}), line: i + 1 }));
        return;
      }
      const body = raw.trim();
      if (!at) return;
      if (!body) return void (gap = true);
      const s = /^tickets?:/.test(body) ? settingOf(body) : undefined;
      if (s && "error" in s) return void problems.push({ line: i + 1, message: s.error });
      if (s && "tickets" in s) return void (at.tickets = [...new Set([...(at.tickets ?? []), ...s.tickets])]);
      const own = body.replace(/^because:\s+/, "");
      // a paragraph's lines are one; a list's stay apart
      at.because = at.because === undefined ? own : `${at.because}${gap ? "\n\n" : /^(?:[-*]|\d+\.)\s/.test(own) ? "\n" : " "}${own}`;
      gap = false;
    });
  return { reasons, problems };
}

const same = (a: string, b: string) => a.replace(/\s+/g, " ").trim() === b.replace(/\s+/g, " ").trim();
/** Gives a folder's lines the reasons written beside them. Said: one whose line is gone, and one whose line says something else now. */
export function joinReasons(lines: readonly ContractLine[], files: readonly { file: string; text: string }[]): ContractProblem[] {
  const problems: ContractProblem[] = [];
  const by = new Map(lines.map((l) => [l.id, l]));
  for (const { file, text } of files) {
    const read = parseReasons(text);
    problems.push(...read.problems.map((p) => ({ ...p, file })));
    for (const r of read.reasons) {
      const l = by.get(r.id);
      const say = (message: string) => problems.push({ file, line: r.line, message });
      if (!l) say(`${r.id} isn't a line of this folder's contracts any more. Is its reason still needed?`);
      else if (l.why) say(`${r.id} has its reason in ${l.why.file}, line ${l.why.line} already`);
      else {
        if (r.text && !same(r.text, l.text) && !(l.name && same(r.text, `${l.name}: ${l.text}`))) say(`${r.id} says something else now. See whether this reason still holds, then write here what the line says`);
        if (!r.because && !r.tickets) say(`${r.id} has no reason and no ticket here yet`);
        l.why = { file, line: r.line };
        if (r.because) l.because = l.because ? `${l.because}\n\n${r.because}` : r.because;
        if (r.tickets) l.tickets = [...new Set([...(l.tickets ?? []), ...r.tickets])];
      }
    }
  }
  return problems;
}

/** Whether a line's reason or tickets stand under it in the contract, and could have a file of their own. What an assumption rests on stays with it. */
export const reasonInline = (l: ContractLine) => l.section !== "assumes" && !l.why && !!(l.because || l.tickets?.length);

/** Moves the reasons and tickets under a contract's lines into its file of reasons (`why`: that file now). Undefined: nothing to move. */
export function splitReasons(contract: string, why: string | undefined): { contract: string; why: string } | undefined {
  const eol = contract.includes("\r\n") ? "\r\n" : "\n";
  const c = parseContract(contract);
  const taken = new Set(why === undefined ? [] : parseReasons(why).reasons.map((r) => r.id));
  const moved = c.lines.filter((l, i) => reasonInline(l) && !taken.has(l.id) && c.lines.findIndex((x) => x.id === l.id) === i && c.lines.findLastIndex((x) => x.id === l.id) === i);
  if (!moved.length) return undefined;
  const drop = new Set(moved.flatMap((l) => c.asides[l.id] ?? []));
  const parts = moved.map((l) => [`## ${l.id} ${l.text}`, ...(l.because ? [l.because] : []), ...(l.tickets?.length ? [`tickets: ${l.tickets.join(", ")}`] : [])].join(eol));
  const head = why?.trimEnd() || `# Why: ${c.title || "contract"}`;
  return { contract: contract.split(/\r?\n/).filter((_, i) => !drop.has(i + 1)).join(eol), why: `${[head, ...parts].join(eol + eol)}${eol}` };
}

/** The IDs a test's title starts with: `PAY-2 PAY-11 a second click…` → both. */
export function idsOfTitle(title: string): string[] {
  const ids: string[] = [];
  const re = new RegExp(`^[\\s[(]*(${ID})(?![\\w-])[\\s\\]):,]*`);
  let rest = title;
  for (let m = re.exec(rest); m; m = re.exec(rest)) {
    ids.push(m[1]!);
    rest = rest.slice(m[0].length);
  }
  return ids;
}

// ── what the server answers ─────────────────────────────────────────────────────────────────────

/** A test whose name starts with the line's ID (a suite stands for the tests in it). */
export interface LinkedTest {
  /** TestNode id. */
  id: string;
  file: string;
  titles: string[];
  line?: number;
  mode?: "skip" | "todo" | "only";
}

/** An import that breaks a rule. */
export interface Violation {
  from: string;
  line: number;
  /** The imported file (project-relative), or the package as written. */
  to: string;
  /** Recorded in the contract as known. */
  known?: true;
}

export interface CheckedLine extends ContractLine {
  /** What the import checks looked at: how many imports, and the ones that break it. */
  imports?: { seen: number; violations: Violation[] };
  /** A check that couldn't run (a path that isn't there). */
  unchecked?: string;
  tests: LinkedTest[];
}

export interface ContractFile {
  /** Project-relative (`src/payments/.contracts/processing.md`). */
  file: string;
  title: string;
  intro?: string;
  tags?: string[];
  lines: CheckedLine[];
}

export interface ContractNote {
  name: string;
  file: string;
  /** A concept's text without its title, for reading and searching in the app. */
  text?: string;
}

export interface ContractFolder {
  /** The folder the contract is for ("" is the whole project). */
  dir: string;
  files: ContractFile[];
  concepts: ContractNote[];
  skills: ContractNote[];
  /** Rules from above this folder doesn't follow, with the reason. */
  exempt: { id: string; reason: string; file: string; line: number }[];
}

export interface ContractsInfo {
  root: string;
  folders: ContractFolder[];
  problems: ContractProblem[];
  /** Newest change (ms) of each linked test file or of any project file it reaches through imports. */
  changedAt: Record<string, number>;
  /** Source files whose imports were read. */
  scanned: number;
}

/** Contract files by path, with their text. */
export type ContractTexts = Record<string, string>;

/** Contracts an assistant is writing, or wrote, for you to save (scanner/src/contractsDraft.ts). */
export interface ContractsDraft {
  id: string;
  state: "working" | "ready" | "failed";
  engine: AgentEngine;
  /** The folder it was asked for ("" is the whole project). */
  dir: string;
  /** When it was asked (ms). */
  at: number;
  /** What it does now. */
  doing?: string;
  /** The new files, their lines checked against the code. Nothing of it is saved. */
  files: ContractFile[];
  problems: ContractProblem[];
  /** Files left out, and why. */
  left: string[];
  error?: string;
}

/** What a check of an AI's turn compares with the one before it. */
export interface ContractsCheck {
  info: ContractsInfo;
  /** The contracts as they are on disk now. */
  texts: ContractTexts;
  /** Changes when any source file does. */
  stamp: string;
  /** When each linked test file itself last changed (ms). */
  testsAt: Record<string, number>;
}

// ── a line's state ──────────────────────────────────────────────────────────────────────────────

/**
 * broken: an import breaks the rule, or a linked test fails · known: only violations recorded as known ·
 * noproof: nothing checks it · notrun: a linked test has no result · outdated: a pass older than the
 * code it covers · assumed: taken on trust · exempt: this folder doesn't follow it · tested · checked.
 */
export type ProofState = "broken" | "running" | "known" | "noproof" | "notrun" | "outdated" | "assumed" | "exempt" | "tested" | "checked";

export const STATE_WORD: Record<ProofState, string> = {
  broken: "Broken",
  running: "Running",
  known: "Known",
  noproof: "No proof",
  notrun: "Not run",
  outdated: "Out of date",
  assumed: "Assumed",
  exempt: "Exempt",
  tested: "Tested",
  checked: "Checked",
};

/** What the tests said, as the Tests workspace holds it. */
export interface ProofResults {
  results: Record<string, TestResult>;
  fileResults: Record<string, TestFileResult>;
  /** Files a run is on now. */
  running?: ReadonlySet<string>;
  /** Files whose tests couldn't run, by file: why, and when that was found (0: known before any run). */
  cantRun?: Record<string, { message: string; at: number }>;
}

export interface TestProof {
  test: LinkedTest;
  state: "passed" | "failed" | "outdated" | "notrun" | "skipped" | "running";
  at?: number;
  /** The first failed test's message, and where; or why it couldn't run (`didntRun`). */
  message?: string;
  /** It never got to run: its file didn't load, or the runner didn't start. */
  didntRun?: true;
  failedLine?: number;
  /** It failed before the code it covers last changed. */
  old?: true;
}

export interface Proof {
  state: ProofState;
  tests: TestProof[];
  violations: Violation[];
}

const sameTitles = (test: string[], ran: string[]) => ran.length >= test.length && test.every((t, i) => t === ran[i] || (/%|\$/.test(t) && new RegExp(`^${templateRe(t)}$`).test(ran[i]!)));

function testProof(test: LinkedTest, r: ProofResults, byFile: Map<string, TestResult[]>, changedAt: number): TestProof {
  if (r.running?.has(test.file)) return { test, state: "running" };
  const mine = (byFile.get(test.file) ?? []).filter((x) => sameTitles(test.titles, x.titles));
  const file = r.fileResults[test.file];
  const newest = Math.max(0, ...mine.map((x) => x.at));
  // the file itself failed (it doesn't parse, an import throws): its tests never ran
  if (file?.status === "failed" && file.errors?.length && file.at >= newest && !mine.some((x) => x.run === file.run)) return { test, state: "failed", at: file.at, ...(file.at < changedAt ? { old: true as const } : {}), message: file.errors[0]!.message, didntRun: true };
  const bad = mine.find((x) => x.status === "failed");
  if (bad) {
    const e = bad.errors?.[0];
    const line = e?.frames.find((f) => f.own && f.file === test.file)?.line ?? bad.line;
    return { test, state: "failed", at: bad.at, ...(bad.at < changedAt ? { old: true as const } : {}), ...(e ? { message: e.message } : {}), ...(line ? { failedLine: line } : {}) };
  }
  // the runner itself didn't start: nothing is proved, and an older pass doesn't hide it (an older failure stays, above)
  const cant = r.cantRun?.[test.file];
  if (cant && cant.at >= newest) return { test, state: "notrun", ...(cant.at ? { at: cant.at } : {}), message: cant.message, didntRun: true };
  const passed = mine.filter((x) => x.status === "passed");
  if (!passed.length) return { test, state: mine.length || test.mode === "skip" || test.mode === "todo" ? "skipped" : "notrun" };
  const at = Math.min(...passed.map((x) => x.at));
  return { test, state: at < changedAt ? "outdated" : "passed", at };
}

/** Results by their file, once for a whole list of lines. */
export function resultsByFile(r: Pick<ProofResults, "results">): Map<string, TestResult[]> {
  const out = new Map<string, TestResult[]>();
  for (const x of Object.values(r.results)) {
    const l = out.get(x.file);
    if (l) l.push(x);
    else out.set(x.file, [x]);
  }
  return out;
}

/** A line's state from its import checks and the results of its tests; the worst one wins. */
export function proofOf(line: CheckedLine, info: Pick<ContractsInfo, "changedAt">, r: ProofResults, byFile = resultsByFile(r)): Proof {
  const tests = line.tests.map((t) => testProof(t, r, byFile, info.changedAt[t.file] ?? 0));
  const violations = line.imports?.violations ?? [];
  const has = (s: TestProof["state"]) => tests.some((t) => t.state === s);
  const state = ((): ProofState => {
    if (violations.some((v) => !v.known) || has("failed")) return "broken";
    if (has("running")) return "running";
    if (line.unchecked) return "noproof";
    if (violations.length) return "known";
    if (has("notrun") || has("skipped")) return "notrun";
    if (has("outdated")) return "outdated";
    if (tests.length) return "tested";
    if (line.imports) return "checked";
    return line.section === "assumes" ? "assumed" : "noproof";
  })();
  return { state, tests, violations };
}

// ── levels ──────────────────────────────────────────────────────────────────────────────────────

/** `path` is `dir` or inside it ("" holds everything). */
export const inDir = (dir: string, path: string) => !dir || path === dir || path.startsWith(`${dir}/`);

export interface InheritedLine {
  line: CheckedLine;
  folder: string;
  file: string;
  exempt?: string;
}

/**
 * The lines of the folders above that hold here too, nearest folder first. Only rules come down: a
 * service's own Requires or scenarios say how that service behaves, not the folders inside it. An
 * import check shows what this folder has to do with: imports from it, or into it.
 */
export function inheritedLines(folders: readonly ContractFolder[], dir: string): InheritedLine[] {
  const here = folders.find((f) => f.dir === dir);
  const above = folders.filter((f) => f.dir !== dir && inDir(f.dir, dir)).sort((a, b) => b.dir.length - a.dir.length);
  return above.flatMap((f) =>
    f.files.flatMap((file) =>
      file.lines
        .filter((l) => l.section === "rules")
        .map((l) => {
          const violations = l.imports?.violations.filter((v) => inDir(dir, v.from) || inDir(dir, v.to));
          // the nearest exemption counts: this folder's, or one of the folders between
          const e = l.locked ? undefined : (here?.exempt.find((x) => x.id === l.id) ?? above.filter((x) => inDir(f.dir, x.dir) && x !== f).flatMap((x) => x.exempt).find((x) => x.id === l.id));
          return { line: l.imports ? { ...l, imports: { ...l.imports, violations: violations! } } : l, folder: f.dir, file: file.file, ...(e ? { exempt: e.reason } : {}) };
        }),
    ),
  );
}

// ── for an AI ───────────────────────────────────────────────────────────────────────────────────

/** An import check in words. */
export function checkText(c: ImportCheck): string {
  if (c.kind === "never") return `Never imports ${c.targets.join(", ")}`;
  if (c.kind === "outside") return `Other folders import only ${c.files.join(", ")}`;
  return `Only ${c.files.join(", ")} imports ${c.targets.join(", ")}`;
}

/** The folder whose contract a path is under: the nearest one above it (undefined: none, not even the project's). */
export function contractFolderOf(folders: readonly ContractFolder[], path: string): ContractFolder | undefined {
  return folders.filter((f) => inDir(f.dir, path)).sort((a, b) => b.dir.length - a.dir.length)[0];
}

const TITLE: Record<Exclude<SectionKind, "exempt" | "scenario">, string> = { requires: "Requires (must be true first)", ensures: "Ensures (is true afterwards)", always: "Always (is true at every moment)", assumes: "Assumes (taken on trust)", rules: "Rules (how the code is built)" };
/** How a line works, why, and its tickets, in words; the same in the app, a copy and what an AI reads. */
export const toldText = (l: ContractLine): string[] => [...(l.how ? [`How: ${l.how}`] : []), ...(l.because ? [/^\p{Lu}/u.test(l.because) ? `Why: ${l.because}` : `Because ${l.because}`] : []), ...(l.tickets?.length ? [`Tickets: ${l.tickets.join(", ")}`] : [])];
/** Whether a line has a reason or tickets that an AI is only told of (`[why]`): it gets them when they matter (`reasonText`). */
export const reasonApart = (l: ContractLine) => !!l.why || reasonInline(l);
const mark = (l: ContractLine) => (reasonApart(l) ? " [why]" : "");
const underLine = (l: ContractLine) => toldText(reasonApart(l) ? { ...l, because: undefined, tickets: undefined } : l);
const lineText = (l: ContractLine) => [`- ${l.id} ${l.text}${mark(l)}`, ...[...(l.checks ?? []).map(checkText), ...underLine(l)].map((x) => `  ${x}`)].join("\n");
/** A line's reason and tickets, for an AI that needs them. */
export const reasonText = (l: ContractLine) => [`${l.id} ${l.text}`, ...toldText({ ...l, how: undefined }).flatMap((x) => x.split("\n")).filter(Boolean).map((x) => `  ${x}`)].join("\n");

/** A folder's contract as an AI reads it, any AI: its lines, the rules from above that hold here, where its concepts and skills are. */
export function contractText(folders: readonly ContractFolder[], dir: string): { text: string; lines: number } {
  const f = folders.find((x) => x.dir === dir);
  if (!f) return { text: "", lines: 0 };
  let lines = 0;
  const out = [`# ${dir || "The whole project"}`];
  for (const file of f.files) {
    if (!file.lines.length) continue;
    out.push(`## ${file.title} (${file.file})`, ...(file.intro ? [file.intro] : []));
    for (const [kind, title] of Object.entries(TITLE)) {
      const of = file.lines.filter((l) => l.section === kind);
      if (of.length) out.push(`${title}:`, ...of.map(lineText));
      lines += of.length;
    }
    for (const s of file.lines.filter((l) => l.section === "scenario")) {
      out.push(`Scenario ${s.id} ${s.text}${mark(s)}`, ...[...(s.steps ?? []), ...underLine(s)].map((x) => `  ${x}`));
      lines++;
    }
  }
  const above = inheritedLines(folders, dir).filter((i) => !i.exempt);
  if (above.length) out.push("## Rules from the folders above, they hold here too", ...above.map((i) => lineText(i.line)));
  lines += above.length;
  const whys = [...new Set([...f.files.flatMap((c) => c.lines.map((line) => ({ line, file: c.file }))), ...above].filter((x) => reasonApart(x.line)).map((x) => x.line.why?.file ?? x.file))];
  if (whys.length) out.push(`A line marked [why] has its reason and tickets in ${whys.join(", ")}. Read them there before you change what the line is about, however odd it looks.`);
  const notes = [...f.concepts.map((n) => `concept “${n.name}”: ${n.file}`), ...f.skills.map((n) => `skill “${n.name}”: ${n.file}`)];
  if (notes.length) out.push("## Read these when they help", ...notes.map((n) => `- ${n}`));
  return { text: out.join("\n"), lines };
}

/** The linked tests of a project, by ID. A suite's tests aren't listed again under the same ID. */
export function testsById(info: Pick<TestsInfo, "files">): Map<string, LinkedTest[]> {
  const out = new Map<string, LinkedTest[]>();
  for (const f of info.files) {
    const walk = (nodes: readonly TestNode[], above: ReadonlySet<string>) => {
      for (const n of nodes) {
        const ids = idsOfTitle(n.title).filter((id) => !above.has(id));
        // an empty suite proves nothing
        if (n.kind === "test" || n.children?.length)
          for (const id of ids) {
            const l = { id: n.id, file: f.file, titles: n.titles, ...(n.line ? { line: n.line } : {}), ...(n.mode ? { mode: n.mode } : {}) };
            const all = out.get(id);
            if (all) all.push(l);
            else out.set(id, [l]);
          }
        if (n.children?.length) walk(n.children, ids.length ? new Set([...above, ...ids]) : above);
      }
    };
    walk(f.nodes, new Set());
  }
  return out;
}

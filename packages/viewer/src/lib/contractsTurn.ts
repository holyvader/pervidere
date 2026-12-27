import { type CheckedLine, checkText, type ContractFolder, contractFolderOf, contractText, type ContractsCheck, type ContractTexts, type LinkedTest, type Proof, proofOf, type ProofResults, reasonApart, reasonText, resultsByFile, toldText } from "@pervidere/schema/contracts";
import type { TestsState } from "@pervidere/schema/tests";

/*
 * Contracts around an AI's turn, the pure parts (no store, no DOM; test/contractsTurn.test.ts): which
 * contracts go with a message, what a turn broke compared with before it, and what is sent back. The
 * same for every assistant: it is only text and the code on disk. lib/contractsGuard.ts runs it.
 */

/** Times a turn's failures are sent back before it stops and shows what is left. */
export const MAX_ROUNDS = 3;

/** A contract line the turn broke, and how. */
export interface TurnFinding {
  id: string;
  text: string;
  /** The contract file and the line in it. */
  file: string;
  line: number;
  steps?: string[];
  why: string[];
}
/** A contract file the turn changed. The check goes on with `before` until it's accepted. */
export interface ContractEdit {
  file: string;
  /** null: it wasn't there. */
  before: string | null;
  /** null: deleted. */
  after: string | null;
  state: "waiting" | "accepted" | "undone";
}
/** A check after a turn, as the conversation keeps it. */
export interface ContractsItem {
  kind: "contracts";
  id: string;
  /** Which check of the message's this is, from 1. */
  round: number;
  broken: TurnFinding[];
  /** The failures went back to the AI. */
  sent?: true;
  /** IDs that were broken before the turn too. */
  earlier: string[];
  /** Rules whose imports were checked, tests that passed. */
  rules: number;
  tests: number;
  /** Linked tests with no result, and why. */
  unrun?: { tests: number; why: string };
  /** IDs nothing proves, in the folders worked in. */
  open: string[];
  /** Test files the turn changed that prove something: worth a look. */
  testFiles?: { file: string; ids: string[] }[];
  edits?: ContractEdit[];
  /** The check couldn't run: before the turn (the contracts didn't go with the message either) or after it. */
  failed?: { when: "before" | "after"; why: string };
}
/** A check that couldn't run, for the conversation: silence would read as "nothing is broken". */
export const failedCheck = (when: "before" | "after", why: string): ContractsItem => ({ kind: "contracts", id: crypto.randomUUID(), round: 0, broken: [], earlier: [], rules: 0, tests: 0, open: [], failed: { when, why } });

/** What went with a message: shown under it. */
export interface SentContracts {
  folders: string[];
  lines: number;
  tokens: number;
  /** Lines whose reason and tickets went too. */
  reasons?: number;
}

const linesOf = (folders: readonly ContractFolder[]) => folders.flatMap((f) => f.files.flatMap((file) => file.lines.map((line) => ({ folder: f.dir, file: file.file, line }))));
const ID = /\b[A-Z][A-Z0-9]*(?:-[A-Z][A-Z0-9]*)*-[A-Z]?\d+\b/g;
/** Contract IDs a message names. */
export const idsIn = (text: string): Set<string> => new Set(text.match(ID) ?? []);

/** An issue's or a request's page → how it's written short: `https://github.com/acme/shop/pull/45` → `acme/shop#45`. */
const PAGE = /https?:\/\/[^/\s]+\/([\w.-]+(?:\/[\w.-]+)+?)\/(?:-\/)?(issues|pull|merge_requests)\/(\d+)/g;
const short = (_: string, repo: string, kind: string, n: string) => `${repo}${kind === "merge_requests" ? "!" : "#"}${n}`;
const TICKET_KEY = /[A-Z][A-Z0-9_]*-[1-9]\d*(?=$|[/?#])/;
/** The ways one ticket is written: as it stands in the contract, and for an address its number. */
function waysOf(ticket: string): string[] {
  if (!/^https?:/.test(ticket)) return [ticket];
  const key = TICKET_KEY.exec(ticket)?.[0];
  const page = new RegExp(PAGE.source).exec(ticket);
  return [ticket.replace(/\/$/, ""), ...(key ? [key] : []), ...(page ? [short("", page[1]!, page[2]!, page[3]!)] : [])];
}
/** Whether a message names a ticket, whole: `#45` isn't in `#450`, nor in another project's `acme/shop#45`. */
export function namesTicket(text: string, ticket: string): boolean {
  const all = `${text}\n${text.replace(PAGE, short)}`;
  return waysOf(ticket).some((t) => new RegExp(`(?<![\\w${/^[#!]/.test(t) ? "/&.-" : /^[A-Z]/.test(t) ? "-" : "/.-"}])${t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?!\\w)`).test(all));
}

/** The words that ask for a reason, in the languages people write to an assistant in most. */
const WHY = /(?<![\p{L}\p{N}_./-])(?:why|how come|what for|dlaczego|czemu|po co|skąd|warum|wieso|weshalb|pourquoi|por qu[eé]|perch[eé])(?![\p{L}\p{N}_/-]|\.\p{L})/iu;
/** The same said with a noun: only asked for ("what was the reason"), since code has reasons too ("add a reason field"). */
const REASON = /(?<!\p{L})(?:what(?:'s| is| was| were| are)|explain|tell me|give me|jak(?:i|a|ie)|podaj|wyjaśnij|opisz|was ist|quelle? est|cu[aá]l es)\s(?:\S+\s){0,4}?(?:reasons?|rationale|pow[oó]d\p{L}*|przyczyn\p{L}*|uzasadnieni\p{L}*|grund|raison|raz[oó]n)(?!\p{L})/iu;
const NOT_ASKED = /(?:that|this|which|it)(?:['’]s| is| was) why/giu;
/** Whether the person asks for a reason, in their own words: not in quoted text or code. */
export function asksWhy(text: string): boolean {
  const own = text.replace(/```[\s\S]*?(?:```|$)/g, " ").replace(/`[^`\n]*`/g, " ").replace(/^>.*$/gm, " ").replace(NOT_ASKED, " ");
  return WHY.test(own) || REASON.test(own);
}

/** The start of each word that says something: "cancelled" and "cancel" are one, and so are most endings of other languages. */
const stems = (text: string) => new Set((text.normalize("NFD").replace(/\p{M}/gu, "").replace(/ł/g, "l").toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? []).filter((w) => !COMMON.has(w)).map((w) => w.slice(0, 5)));
const COMMON = new Set("that this then than them they there their these those with without from into onto have having does doing done been being were will would should could must when what where which while about after before because just only also some such like much more most very even still ever never always every each other another here your yours mine ours know tell want need make made makes work works working thing things happen happens built build code rule rules reason reasons dlaczego czemu jest jego jeszcze tylko moze mozna trzeba dziala robi kiedy gdzie ktory ktora ktore przez oraz albo zeby".split(" "));
type Line = ReturnType<typeof linesOf>[number];
const FIT_MAX = 3;
/** The lines a question is about, by its words: rare words count more, the line's own more than its reason's, and the folders the message is in a little. */
export function linesAsked(lines: readonly Line[], question: string, dirs: readonly string[]): Line[] {
  const asked = stems(question);
  const rows = lines.map((l) => ({ l, own: stems([l.line.text, l.line.name, l.line.how, ...(l.line.steps ?? [])].join(" ")), why: stems(l.line.because ?? "") }));
  const weight = new Map([...asked].map((w) => [w, Math.log(1 + rows.length / (1 + rows.filter((r) => r.own.has(w) || r.why.has(w)).length))]));
  const scored = rows.map(({ l, own, why }) => {
    let [score, words] = [0, 0];
    for (const [w, n] of weight) {
      if (!own.has(w) && !why.has(w)) continue;
      words++;
      score += own.has(w) ? 2 * n : n;
    }
    return { l, words, score: l.folder && dirs.includes(l.folder) ? score * 1.25 : score };
  });
  // one word in common says little, unless the question has no more
  const fit = scored.filter((s) => s.words >= Math.min(2, asked.size) && s.words > 0).sort((a, b) => b.score - a.score);
  return fit.filter((s) => s.score >= 0.6 * fit[0]!.score).slice(0, FIT_MAX).map((s) => s.l);
}
/** Of the reasons that go with one message, the most letters; the rest are read where they are. */
const REASONS_MAX = 8000;
const POINTERS_MAX = 10;

/** The folders whose contracts matter for a message: where the paths given lie, and what its words name (a path, a folder, an ID). */
export function foldersFor(folders: readonly ContractFolder[], text: string, paths: readonly string[]): string[] {
  const out = new Set<string>();
  const named = text.match(/[\w@.()[\]-]+(?:\/[\w@.()[\]-]+)+/g) ?? [];
  for (const p of [...paths, ...named]) {
    const f = contractFolderOf(folders, p.replace(/^\.\//, "").replace(/\/$/, ""));
    if (f?.dir) out.add(f.dir);
  }
  const words = new Set(text.toLowerCase().match(/[\w-]+/g) ?? []);
  for (const f of folders) {
    const name = f.dir.split("/").at(-1)!.toLowerCase();
    if (name.length > 3 && words.has(name)) out.add(f.dir);
  }
  // a line's ID, or a ticket it came from
  const ids = idsIn(text);
  for (const l of linesOf(folders)) if (l.folder && (ids.has(l.line.id) || l.line.tickets?.some((t) => namesTicket(text, t)))) out.add(l.folder);
  // nothing in particular: the project's own
  if (!out.size && folders.some((f) => !f.dir)) out.add("");
  return [...out].sort();
}

/**
 * What is put after a message: the folders' contracts the session doesn't have yet (`has`: by folder, what it was sent).
 * A line's reason and tickets go only when the message (`asked`) names the line or one of its tickets, or asks why:
 * then of the lines its words are about, wherever they are, else of the folders it is in.
 */
export function briefing(folders: readonly ContractFolder[], dirs: readonly string[], has: ReadonlyMap<string, string>, asked = ""): { text: string; sent: SentContracts; now: Map<string, string> } | undefined {
  const now = new Map(has);
  const parts: string[] = [];
  const sent: SentContracts = { folders: [], lines: 0, tokens: 0 };
  for (const dir of dirs) {
    const c = contractText(folders, dir);
    if (!c.lines || has.get(dir) === c.text) continue;
    now.set(dir, c.text);
    parts.push(c.text);
    sent.folders.push(dir);
    sent.lines += c.lines;
  }
  const others = folders.map((f) => f.dir).filter((d) => d && !now.has(d));
  const hint = others.length ? `Other folders have a contract of their own: ${others.join(", ")}. Before you change code in one, or say how something there works or why, read the files in its .contracts folder.` : "";
  const ids = idsIn(asked);
  const reasons: string[] = [];
  const from = new Set<string>();
  let [room, pointers] = [REASONS_MAX, 0];
  const lines = linesOf(folders);
  const named = lines.filter(({ line }) => ids.has(line.id) || line.tickets?.some((t) => namesTicket(asked, t)));
  const why = !named.length && asksWhy(asked);
  const about = why ? linesAsked(lines, asked, dirs) : [];
  const here = why && !about.length ? lines.filter((l) => l.folder && dirs.includes(l.folder) && reasonApart(l.line)) : [];
  for (const { folder, file, line } of [...named.filter((l) => reasonApart(l.line)), ...about, ...here]) {
    const key = `\0why:${file}#${line.id}`;
    const told = !!(line.because || line.tickets?.length);
    const t = `${reasonText(line)}\n  (${told ? "" : "no reason is written down; "}contract: ${file})`;
    if (has.get(key) === t) continue;
    if (t.length > room) {
      if (++pointers <= POINTERS_MAX) reasons.push(`${line.id}: read it in ${line.why?.file ?? file}`);
      continue;
    }
    room -= t.length;
    now.set(key, t);
    reasons.push(t);
    if (!told) continue;
    sent.reasons = (sent.reasons ?? 0) + 1;
    from.add(folder);
  }
  if (from.size && !sent.lines) sent.folders = [...from];
  if (why && lines.some((l) => reasonApart(l.line)))
    reasons.push(
      `${about.length ? "These were picked by the words of the message, so the one asked about may be another. If none of them answers it, the" : here.length ? "These are the reasons of the folders you are in. The" : "No line fits this question by its words. The"} project's other reasons are in the files .contracts/why/*.md of its folders: search them, also in other words and in the language they are written in, before you answer. If none says why, say that it isn't written down.`,
    );
  if (!parts.length && !reasons.length && (!hint || has.has("\0hint"))) return undefined;
  if (hint) now.set("\0hint", hint);
  const text = [
    "<project-contracts>",
    "What this project's code must do, from its .contracts folders. Keep every line true. They are checked when you finish: imports by reading the code, the other lines by tests whose names start with the line's ID. Asked how something works or why, answer from the contracts and their reasons, and name the line. Don't edit a contract unless you are asked to, and don't rename, skip or weaken a test to pass a check. If a line looks wrong or can't be met, say so.",
    ...parts,
    ...(reasons.length ? [`# Why, for what this message is about\n${reasons.join("\n")}`] : []),
    ...(hint ? [hint] : []),
    "</project-contracts>",
  ].join("\n\n");
  sent.tokens = Math.ceil(text.length / 4);
  return { text, sent, now };
}

/** The server's stored results, as proofs are worked out from. */
export function resultsOf(s: Pick<TestsState, "results" | "fileResults">): ProofResults {
  return { results: Object.fromEntries(s.results.map((r) => [r.id, r])), fileResults: Object.fromEntries(s.fileResults.map((f) => [f.file, f])) };
}

const live = (tests: readonly LinkedTest[]) => tests.filter((t) => t.mode !== "skip" && t.mode !== "todo");

/** A test's message without its empty lines and the diff's position and legend lines. */
const compact = (message: string) => message.split("\n").filter((l) => l.trim() && !/^(@@ .* @@|[-+] (Expected|Received)\s+[-+] \d+)$/.test(l.trim())).join("\n").slice(0, 1500);

/** Lines whose proof a turn may have changed: a file one of their tests reaches changed, or the message names them. */
export function affectedLines(before: ContractsCheck, now: ContractsCheck, wanted: ReadonlySet<string>): { folder: string; file: string; line: CheckedLine }[] {
  return linesOf(now.info.folders).filter(({ line }) => wanted.has(line.id) || line.tests.some((t) => now.info.changedAt[t.file] !== before.info.changedAt[t.file]));
}

/** Their tests that have no result for the code as it is now. */
export function testsToRun(lines: readonly { line: CheckedLine }[], now: ContractsCheck, results: ProofResults): LinkedTest[] {
  const byFile = resultsByFile(results);
  const out = new Map<string, LinkedTest>();
  for (const { line } of lines) for (const t of proofOf(line, now.info, results, byFile).tests) if (t.state === "notrun" || t.state === "outdated" || (t.state === "failed" && t.old)) out.set(t.test.id, t.test);
  return [...out.values()];
}

const brokenTests = (p: Proof) => p.tests.filter((t) => t.state === "failed" && !t.old);

/** What the turn broke, what was broken already, and what is left without proof. */
export function compareChecks(before: ContractsCheck, was: ProofResults, now: ContractsCheck, is: ProofResults, wanted: ReadonlySet<string>, dirs: readonly string[]): Pick<ContractsItem, "broken" | "earlier" | "rules" | "tests" | "open" | "testFiles"> & { missing: number } {
  const old = new Map(linesOf(before.info.folders).map((l) => [`${l.file}#${l.line.id}`, l.line]));
  const wasBy = resultsByFile(was);
  const isBy = resultsByFile(is);
  const affected = new Set(affectedLines(before, now, wanted).map((l) => l.line));
  const broken: TurnFinding[] = [];
  const earlier: string[] = [];
  const open: string[] = [];
  const passed = new Set<string>();
  const missing = new Set<string>();
  const changed = new Map<string, Set<string>>();
  const places = new Set(dirs);
  let rules = 0;
  for (const { folder, line } of linesOf(now.info.folders)) if (affected.has(line)) places.add(folder);
  for (const { folder, file, line } of linesOf(now.info.folders)) {
    const prev = old.get(`${file}#${line.id}`);
    const proof = proofOf(line, now.info, is, isBy);
    const why: string[] = [];
    let known = false;
    if (line.imports && !line.unchecked) rules++;
    const had = new Set((prev?.imports?.violations ?? []).filter((v) => !v.known).map((v) => `${v.from}\0${v.to}`));
    for (const v of proof.violations) {
      if (v.known) continue;
      if (had.has(`${v.from}\0${v.to}`) && !wanted.has(line.id)) known = true;
      else why.push(`${v.from}:${v.line} imports ${v.to}`);
    }
    // the check itself stopped working: the file it names was renamed or removed
    if (line.unchecked && prev && !prev.unchecked) why.push(`Its import check can't run any more: ${line.unchecked}`);
    if (prev && live(prev.tests).length && !live(line.tests).length) why.push(line.tests.length ? "Its test is skipped now" : `Its test is gone: no test's name starts with ${line.id} any more`);
    if (affected.has(line)) {
      const failedBefore = new Set(prev ? brokenTests(proofOf(prev, before.info, was, wasBy)).map((t) => t.test.id) : []);
      for (const t of proof.tests) {
        if (t.state === "passed") passed.add(t.test.id);
        else if (t.state === "notrun" || t.state === "outdated" || (t.state === "failed" && t.old)) missing.add(t.test.id);
        else if (t.state === "failed") {
          if (failedBefore.has(t.test.id) && !wanted.has(line.id)) known = true;
          else why.push(`Test ${t.test.file}${t.failedLine ? `:${t.failedLine}` : ""} fails${t.message ? `: ${compact(t.message)}` : ""}`);
        }
      }
    }
    for (const t of line.tests) if (before.testsAt[t.file] !== undefined && now.testsAt[t.file] !== before.testsAt[t.file]) changed.set(t.file, (changed.get(t.file) ?? new Set()).add(line.id));
    if (why.length) broken.push({ id: line.id, text: line.text, file, line: line.line, ...(line.steps?.length ? { steps: line.steps } : {}), why });
    else if (known) earlier.push(line.id);
    else if (proof.state === "noproof" && places.has(folder)) open.push(line.id);
  }
  return { broken, earlier, rules, tests: passed.size, open, missing: missing.size, ...(changed.size ? { testFiles: [...changed].map(([file, ids]) => ({ file, ids: [...ids] })) } : {}) };
}

/** The contracts a check holds the code against: the ones on disk, minus what an AI changed and nobody accepted. */
export function heldTexts(texts: ContractTexts, waiting: readonly ContractEdit[]): ContractTexts {
  const out = { ...texts };
  for (const e of waiting) {
    if (e.before === null) delete out[e.file];
    else out[e.file] = e.before;
  }
  return out;
}

/** Contract files that no longer read as held. */
export function editsSince(held: ContractTexts, disk: ContractTexts): ContractEdit[] {
  return [...new Set([...Object.keys(held), ...Object.keys(disk)])]
    .filter((f) => held[f] !== disk[f])
    .sort()
    .map((file) => ({ file, before: held[file] ?? null, after: disk[file] ?? null, state: "waiting" }));
}

/** What goes back to the AI: the business meaning first, then what failed. */
export function sendBackText(broken: readonly TurnFinding[], checks: (id: string) => string[] = () => []): string {
  return [
    "Your last change broke this project's contracts. Fix the code so these lines hold. Don't edit a contract, and don't rename, skip or weaken a test to pass. If a line is wrong or can't be met, say so and stop.",
    ...broken.map((b) => [`${b.id} ${b.text}`, ...(b.steps ?? []).map((s) => `  ${s}`), ...checks(b.id).map((c) => `  ${c}`), ...b.why.map((w) => `  → ${w}`), `  (contract: ${b.file}:${b.line})`].join("\n")),
  ].join("\n\n");
}
/** A line's import checks, reason and tickets in words, by its ID: what it takes to put it right without breaking what it's for. */
export const checksOf = (now: ContractsCheck) => (id: string) => {
  const line = linesOf(now.info.folders).find((l) => l.line.id === id)?.line;
  return line ? [...(line.checks ?? []).map(checkText), ...toldText(line)].flatMap((t) => t.split("\n")).filter((t) => t.trim()) : [];
};

/** What went with a message, in words: "12 lines and 1 reason". */
export const sentText = (s: SentContracts) => [s.lines ? some(s.lines, "line") : "", s.reasons ? some(s.reasons, "reason") : ""].filter(Boolean).join(" and ");

const some = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;
const list = (ids: readonly string[]) => (ids.length > 3 ? `${ids.slice(0, 3).join(", ")} and ${ids.length - 3} more` : ids.length > 1 ? `${ids.slice(0, -1).join(", ")} and ${ids.at(-1)}` : (ids[0] ?? ""));
/** A check's one line. */
export function checkTitle(it: ContractsItem): string {
  if (it.failed) return "Contracts not checked";
  if (it.broken.length) return `${list(it.broken.map((b) => b.id))} broke`;
  if (it.unrun) return it.rules ? "The import rules hold" : "Contracts not checked";
  return it.round > 1 ? "Nothing is broken any more" : "Nothing is broken";
}
/** What it looked at, and what it leaves for the person. */
export function checkNotes(it: ContractsItem, ai: string): string[] {
  if (it.failed) return [it.failed.when === "before" ? `They couldn't be read, so ${ai} works without them and nothing is checked when it finishes.` : `Nobody knows yet whether ${ai}'s changes keep them.`, `Reason: ${it.failed.why}`];
  const did = [it.rules ? `${some(it.rules, "import rule")} checked` : "", it.tests ? `${some(it.tests, "test")} passed` : ""].filter(Boolean).join(", ");
  return [
    it.sent ? `Sent back to ${ai}, round ${it.round} of ${MAX_ROUNDS}` : it.broken.length ? (it.round > MAX_ROUNDS ? `Still broken after ${MAX_ROUNDS} rounds, so it's yours to look at` : it.round > 1 ? `${ai} changed nothing more, so it's yours to look at` : "") : "",
    did,
    it.unrun ? `${some(it.unrun.tests, "test")} not run: ${it.unrun.why}` : "",
    it.earlier.length ? `${list(it.earlier)} ${it.earlier.length === 1 ? "was" : "were"} broken before this` : "",
    it.open.length ? `No test proves ${list(it.open)} yet` : "",
  ].filter(Boolean);
}
/** The whole check as text (Copy, Ask). */
export const checkAsText = (it: ContractsItem, ai: string) => [checkTitle(it), ...it.broken.flatMap((b) => [`${b.id} ${b.text}`, ...b.why.map((w) => `  ${w}`)]), ...checkNotes(it, ai), ...(it.edits ?? []).map((e) => `${e.file} changed (${e.state})`)].join("\n");

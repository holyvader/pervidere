import { isAbsolute, join, relative } from "node:path";
import type { TestAttachment, TestError, TestFrame, TestStatus } from "@pervidere/schema/tests";

/*
 * Where results come from (F3): a reporter module of ours for vitest ≥ 3 (live, one JSON line per
 * test into PERVIDERE_TESTS_PROGRESS; the fake writes the same lines), jest's `--json --outputFile`, bun's
 * junit XML. Each is read into the same raw shape; the run engine (testsRun.ts) scopes and stores it.
 */

/**
 * The vitest reporter (written to the run folder as pv-vitest-reporter.mjs). Titles are built by
 * walking `parent` up to the module (A7: never by splitting fullName on " > "); status from
 * `options.mode` first (A8: vitest reports a todo as skipped). Imports only node:fs.
 */
export const VITEST_REPORTER_SOURCE = String.raw`
import { appendFileSync } from "node:fs";
const out = process.env.PERVIDERE_TESTS_PROGRESS;
const w = (o) => { if (out) try { appendFileSync(out, JSON.stringify(o) + "\n"); } catch {} };
const str = (v) => (typeof v === "string" ? v : undefined);
const errs = (list) => (Array.isArray(list) ? list : []).slice(0, 20).map((e) => ({
  message: String(e?.message ?? e ?? "Error"),
  expected: str(e?.expected), actual: str(e?.actual), diff: str(e?.diff),
  stacks: (Array.isArray(e?.stacks) ? e.stacks : []).slice(0, 30).map((s) => ({ file: s.file, line: s.line, column: s.column, method: s.method })),
  stack: str(e?.stack)?.slice(0, 4000),
}));
const titlesOf = (c) => { const t = [c.name]; for (let p = c.parent; p && p.type !== "module"; p = p.parent) t.unshift(p.name); return t; };
export default class PvReporter {
  onTestModuleStart(m) { w({ t: "module-start", file: m.moduleId }); }
  onTestCaseResult(c) {
    const r = c.result();
    const mode = c.options && c.options.mode;
    const state = mode === "todo" ? "todo" : mode === "skip" ? "skipped" : r.state === "pending" ? "skipped" : r.state;
    const d = typeof c.diagnostic === "function" ? c.diagnostic() : undefined;
    w({ t: "case", file: c.module.moduleId, titles: titlesOf(c), fullName: c.fullName, line: c.location && c.location.line, col: c.location && c.location.column, state, ms: d && d.duration, errors: errs(r.errors) });
  }
  onTestModuleEnd(m) {
    let cases = 0, failedCases = 0;
    try { for (const c of m.children.allTests()) { cases++; if (c.result().state === "failed") failedCases++; } } catch {}
    w({ t: "module-end", file: m.moduleId, state: typeof m.state === "function" ? m.state() : undefined, cases, failedCases, errors: errs(typeof m.errors === "function" ? m.errors() : []) });
  }
}
`;

/**
 * The Playwright reporter (F2; written to the run folder as pv-playwright-reporter.cjs, CommonJS so
 * any project loads it). Public Reporter API only: one line per test into PERVIDERE_TESTS_PROGRESS in the
 * vitest reporter's shape, plus `flaky`, `project`, `retry` and `attachments`. Titles: the describe
 * path and the title (project and file left out). Errors: ANSI stripped, the code frame kept in `snippet`.
 */
export const PLAYWRIGHT_REPORTER_SOURCE = String.raw`
"use strict";
const { appendFileSync } = require("node:fs");
const out = process.env.PERVIDERE_TESTS_PROGRESS;
const w = (o) => { if (out) try { appendFileSync(out, JSON.stringify(o) + "\n"); } catch {} };
const ansi = (s) => (typeof s === "string" ? s.replace(/\u001b\[[0-9;]*m/g, "") : undefined);
const titlesOf = (t) => { const p = t.titlePath(); return p.slice(3); };
const kind = (a) => (/^image\//.test(a.contentType || "") ? "image" : /trace/.test(a.name || "") ? "trace" : /^video\//.test(a.contentType || "") ? "video" : "file");
class PvReporter {
  printsToStdio() { return false; }
  onBegin(config, suite) { w({ t: "begin", file: config.rootDir || "", total: suite.allTests().length, projects: config.projects.map((p) => p.name) }); }
  onTestBegin(test) { w({ t: "test-start", file: test.location.file, titles: titlesOf(test), line: test.location.line }); }
  onTestEnd(test, result) {
    const outcome = test.outcome();
    const last = result.retry >= test.retries || result.status === "passed" || result.status === "skipped";
    if (!last && outcome !== "flaky") return;
    const state = result.status === "passed" ? "passed" : result.status === "skipped" ? "skipped" : "failed";
    const errors = (result.errors || []).slice(0, 20).map((e) => ({ message: ansi(e.message) || "Error", stack: ansi(e.stack), snippet: ansi(e.snippet), stacks: e.location ? [{ file: e.location.file, line: e.location.line, column: e.location.column }] : [] }));
    const attachments = (result.attachments || []).filter((a) => a.path).slice(0, 20).map((a) => ({ kind: kind(a), path: a.path, name: a.name }));
    w({ t: "case", file: test.location.file, titles: titlesOf(test), fullName: titlesOf(test).join(" "), line: test.location.line, col: test.location.column, state, ms: result.duration, errors, flaky: outcome === "flaky", project: test.parent.project() ? test.parent.project().name : undefined, retry: result.retry, attachments });
  }
  onStdOut(chunk) { process.stdout.write(chunk); }
  onStdErr(chunk) { process.stderr.write(chunk); }
  onError(error) { process.stderr.write((ansi(error.message) || "Error") + "\n"); }
  onEnd(result) { w({ t: "end", file: "", status: result.status }); }
}
module.exports = PvReporter;
`;

/** A test as a runner reported it (absolute file). */
export interface RawCase {
  file: string;
  titles: string[];
  status: TestStatus;
  durationMs?: number;
  line?: number;
  errors: TestError[];
  /** Playwright: passed on a retry. */
  flaky?: boolean;
  attachments?: TestAttachment[];
}
/** A file-level outcome (a file that failed to load). */
export interface RawFile {
  file: string;
  status: "passed" | "failed" | "skipped";
  errors: TestError[];
}
export type RawEvent = { kind: "start"; file: string } | { kind: "case"; c: RawCase } | { kind: "end"; file: string; failed?: RawFile };

const fileOf = (f: string, cwd: string) => {
  const p = f.startsWith("file://") ? decodeURIComponent(f.slice(7)) : f;
  return isAbsolute(p) ? p : join(cwd, p);
};
/** A frame's file as shown: project-relative when inside, else as given; `own` = inside and not a package's. */
export function frameOf(file: string, line: number, col: number | undefined, fn: string | undefined, root: string, cwd = root): TestFrame {
  const abs = fileOf(file, cwd);
  const rel = relative(root, abs).split("\\").join("/");
  const inside = !rel.startsWith("..") && !isAbsolute(rel);
  return { file: inside ? rel : abs, line, ...(col ? { col } : {}), ...(fn ? { fn } : {}), own: inside && !/(^|\/)node_modules\//.test(rel) };
}

/** Frames out of a stack's text: `at fn (file:line:col)` and `at file:line:col`. */
export function framesOf(stack: string, root: string, cwd = root): TestFrame[] {
  const out: TestFrame[] = [];
  for (const m of stack.matchAll(/^\s*at (?:(.+?) \()?((?:file:\/\/)?[^\s()]+?):(\d+):(\d+)\)?\s*$/gm)) {
    if (m[2]!.startsWith("node:") || m[2] === "<anonymous>") continue;
    out.push(frameOf(m[2]!, Number(m[3]), Number(m[4]), m[1], root, cwd));
    if (out.length >= 30) break;
  }
  return out;
}

const stringOr = (v: unknown) => (typeof v === "string" ? v : undefined);
function errorsOf(list: unknown, root: string, cwd = root): TestError[] {
  if (!Array.isArray(list)) return [];
  return list.map((e) => {
    const o = (e ?? {}) as Record<string, unknown>;
    const stacks = Array.isArray(o.stacks) ? (o.stacks as Record<string, unknown>[]) : [];
    const frames = stacks.filter((s) => typeof s.file === "string" && typeof s.line === "number").map((s) => frameOf(s.file as string, s.line as number, typeof s.column === "number" ? s.column : undefined, stringOr(s.method) || undefined, root, cwd));
    const stack = stringOr(o.stack);
    const snippet = stringOr(o.snippet);
    return {
      message: (stringOr(o.message) ?? "Error") + (snippet && !(stringOr(o.message) ?? "").includes(snippet) ? `\n\n${snippet}` : ""),
      ...(stringOr(o.expected) !== undefined ? { expected: o.expected as string } : {}),
      ...(stringOr(o.actual) !== undefined ? { actual: o.actual as string } : {}),
      ...(stringOr(o.diff) ? { diff: o.diff as string } : {}),
      frames: frames.length ? frames : stack ? framesOf(stack, root, cwd) : [],
      ...(stack ? { stack } : {}),
    };
  });
}

const KINDS = new Set(["image", "trace", "video", "file"]);
/** A Playwright test's attachments (files only), paths project-relative when inside. */
function attachmentsOf(list: unknown, root: string, cwd: string): { attachments?: TestAttachment[] } {
  if (!Array.isArray(list)) return {};
  const out: TestAttachment[] = [];
  for (const a of list.slice(0, 20) as Record<string, unknown>[]) {
    if (typeof a?.path !== "string" || typeof a.name !== "string") continue;
    const abs = fileOf(a.path, cwd);
    const rel = relative(root, abs).split("\\").join("/");
    out.push({ kind: KINDS.has(String(a.kind)) ? (a.kind as TestAttachment["kind"]) : "file", path: rel.startsWith("..") || isAbsolute(rel) ? abs : rel, name: a.name });
  }
  return out.length ? { attachments: out } : {};
}

const STATES = new Set(["passed", "failed", "skipped", "todo"]);
/** One line of the progress file (vitest reporter / fake), or null for anything else. Frames: project-relative (`root`); relative paths are the package's (`cwd`). */
export function parseReporterLine(line: string, root: string, cwd = root): RawEvent | null {
  let o: Record<string, unknown>;
  try {
    o = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (!o || typeof o !== "object" || typeof o.file !== "string") return null;
  const file = fileOf(o.file, cwd);
  if (o.t === "module-start") return { kind: "start", file };
  if (o.t === "case") {
    if (!Array.isArray(o.titles) || !o.titles.every((t) => typeof t === "string") || !STATES.has(String(o.state))) return null;
    return { kind: "case", c: { file, titles: o.titles as string[], status: o.state as TestStatus, ...(typeof o.ms === "number" ? { durationMs: Math.round(o.ms * 10) / 10 } : {}), ...(typeof o.line === "number" ? { line: o.line } : {}), errors: errorsOf(o.errors, root, cwd), ...(o.flaky === true ? { flaky: true } : {}), ...attachmentsOf(o.attachments, root, cwd) } };
  }
  if (o.t === "module-end") {
    const errors = errorsOf(o.errors, root, cwd);
    const cases = typeof o.cases === "number" ? o.cases : 0;
    const failedCases = typeof o.failedCases === "number" ? o.failedCases : 0;
    // a file-level failure (A8): errors with no test cases, or a failed module with no failed case
    const failed = errors.length && (cases === 0 || (o.state === "failed" && failedCases === 0)) ? { file, status: "failed" as const, errors } : undefined;
    return { kind: "end", file, ...(failed ? { failed } : {}) };
  }
  return null;
}

const firstLines = (text: string) => text.split(/\n\s+at /)[0]!.replace(/^Error: /, "").trim();
const pretty = (v: unknown) => (v === undefined ? undefined : typeof v === "string" ? v : JSON.stringify(v, null, 2));

/** jest's `--json` result file (F3). */
export function parseJest(json: unknown, root: string): { cases: RawCase[]; files: RawFile[] } {
  const cases: RawCase[] = [];
  const files: RawFile[] = [];
  const d = (json ?? {}) as { testResults?: Record<string, unknown>[] };
  for (const t of d.testResults ?? []) {
    const file = typeof t.name === "string" ? t.name : "";
    const asserts = Array.isArray(t.assertionResults) ? (t.assertionResults as Record<string, unknown>[]) : [];
    if (t.status === "failed" && !asserts.length) files.push({ file, status: "failed", errors: [{ message: (stringOr(t.message) ?? "The test file failed").trim(), frames: framesOf(stringOr(t.message) ?? "", root) }] });
    for (const a of asserts) {
      const st = String(a.status);
      const status: TestStatus = st === "passed" ? "passed" : st === "failed" ? "failed" : st === "todo" ? "todo" : "skipped";
      const msgs = Array.isArray(a.failureMessages) ? (a.failureMessages as unknown[]).filter((m): m is string => typeof m === "string") : [];
      const details = Array.isArray(a.failureDetails) ? (a.failureDetails as Record<string, unknown>[]) : [];
      const errors: TestError[] = msgs.map((m, i) => {
        const mr = (details[i]?.matcherResult ?? undefined) as Record<string, unknown> | undefined;
        const expected = mr && "expected" in mr ? pretty(mr.expected) : undefined;
        const actual = mr && "actual" in mr ? pretty(mr.actual) : undefined;
        return { message: firstLines(m), ...(expected !== undefined ? { expected } : {}), ...(actual !== undefined ? { actual } : {}), frames: framesOf(m, root), stack: m };
      });
      const loc = a.location as { line?: number } | null | undefined;
      cases.push({ file, titles: [...((a.ancestorTitles as string[]) ?? []), String(a.title)], status, ...(typeof a.duration === "number" ? { durationMs: a.duration } : {}), ...(typeof loc?.line === "number" ? { line: loc.line } : {}), errors });
    }
  }
  return { cases, files };
}

const ENTITIES: Record<string, string> = { "&#10;": "\n", "&quot;": '"', "&lt;": "<", "&gt;": ">", "&amp;": "&", "&apos;": "'", "&#13;": "\r", "&#9;": "\t" };
const decode = (s: string) => s.replace(/&#10;|&#13;|&#9;|&quot;|&lt;|&gt;|&apos;|&amp;/g, (m) => ENTITIES[m]!);
const attrs = (s: string) => Object.fromEntries([...s.matchAll(/([\w:-]+)="([^"]*)"/g)].map((m) => [m[1]!, decode(m[2]!)]));

/** bun's junit XML (exactly the shape it writes): nested testsuite → testcase, failure / skipped. */
export function parseJunit(xml: string, cwd: string, root: string): { cases: RawCase[]; files: RawFile[] } {
  const cases: RawCase[] = [];
  const files: RawFile[] = [];
  /** Open suites: [name, file-level?, cases inside]. */
  const stack: { name: string; top: boolean; file?: string; count: number }[] = [];
  let open: RawCase | undefined;
  let failureText: { attrs: Record<string, string>; start: number } | undefined;
  for (const m of xml.matchAll(/<(\/?)(testsuites|testsuite|testcase|failure|skipped)\b([^>]*?)(\/?)>/g)) {
    const [, close, tag, rest, self] = m;
    if (tag === "testsuite") {
      if (close) {
        const s = stack.pop();
        if (s?.top && s.count === 0 && s.file) files.push({ file: s.file, status: "skipped", errors: [] });
        continue;
      }
      const a = attrs(rest!);
      // a file's suite is the outermost one (N1)
      const top = !stack.length;
      stack.push({ name: a.name ?? "", top, ...(a.file ? { file: fileOf(a.file, cwd) } : {}), count: 0 });
      if (self) stack.pop();
      continue;
    }
    if (tag === "testcase") {
      if (close) {
        if (open) cases.push(open);
        open = undefined;
        continue;
      }
      const a = attrs(rest!);
      for (const s of stack) s.count++;
      const titles = [...stack.filter((s) => !s.top).map((s) => s.name), a.name ?? ""];
      const file = a.file ? fileOf(a.file, cwd) : (stack[0]?.file ?? "");
      const c: RawCase = { file, titles, status: "passed", ...(a.time ? { durationMs: Math.round(Number(a.time) * 10000) / 10 } : {}), ...(a.line ? { line: Number(a.line) } : {}), errors: [] };
      if (self) cases.push(c);
      else open = c;
      continue;
    }
    if (!open) continue;
    if (tag === "skipped") {
      const sk = attrs(rest!);
      open.status = sk.message === "TODO" || sk.type === "todo" ? "todo" : "skipped";
      continue;
    }
    if (tag === "failure") {
      if (close && failureText) {
        const text = decode(xml.slice(failureText.start, m.index));
        open.status = "failed";
        open.errors.push({ message: firstLines(failureText.attrs.message ?? text), frames: framesOf(text, root, cwd), stack: text });
        failureText = undefined;
      } else if (self) {
        const a = attrs(rest!);
        open.status = "failed";
        open.errors.push({ message: firstLines(a.message ?? a.type ?? "Failed"), frames: [] });
      } else failureText = { attrs: attrs(rest!), start: m.index! + m[0].length };
    }
  }
  return { cases, files };
}

/** What went wrong in a block of output: from its error line on (without the code printed above it), at most 4000 characters. */
const errorText = (block: string) => (/^(?:error|[\w$.]*Error)\b.*:[^]*/m.exec(block)?.[0] ?? block).trim().slice(0, 4000);

/**
 * bun's words for a test file that didn't load (a package that isn't installed, a syntax error): its junit
 * leaves such a file out, or isn't written at all, so they are read from stderr. A file's name stands
 * on a line of its own (`src/a.test.ts:`), the error between two dashed lines below it.
 */
export function bunFileErrors(stderr: string, root: string, cwd: string): RawFile[] {
  const out = new Map<string, RawFile>();
  let file: string | undefined;
  let block: string[] | undefined;
  let heading = false;
  for (const line of stderr.split(/\r?\n/)) {
    if (block) {
      if (!/^-{10,}$/.test(line)) {
        block.push(line);
        continue;
      }
      const text = errorText(block.join("\n"));
      block = undefined;
      if (!file || !text) continue;
      const f = out.get(file) ?? { file, status: "failed" as const, errors: [] };
      f.errors.push({ message: text.split(/\n\s+at /)[0]!.trim(), frames: framesOf(text, root, cwd), stack: text });
      out.set(file, f);
    } else if (heading && /^-{10,}$/.test(line)) block = [];
    else {
      const name = /^(?:::group::)?(\S.*\.[cm]?[jt]sx?):$/.exec(line)?.[1];
      if (name) file = fileOf(name, cwd);
    }
    heading = /^# Unhandled error between tests$/.test(line);
  }
  return [...out.values()];
}

/** node --test names a file that didn't load as if it were a test, and says only "test failed": those cases, as files. */
export function nodeFileErrors(cases: readonly RawCase[], files: readonly string[], root: string, cwd: string): { cases: RawCase[]; files: RawFile[] } {
  const out: RawFile[] = [];
  const left = cases.filter((c) => {
    const file = c.status === "failed" && c.titles.length === 1 ? fileOf(c.titles[0]!, cwd) : undefined;
    if (!file || !files.includes(relative(root, file).split("\\").join("/"))) return true;
    out.push({ file, status: "failed", errors: [{ message: "The test file stopped before its tests ran. Run it with node to see why.", frames: [] }] });
    return false;
  });
  return { cases: left, files: out };
}

/**
 * node --test's junit (F1): no file, no line; `<testsuite>` per describe, nested; cases at the top are
 * top-level tests. Read as bun's with an outer suite added, so the describe path becomes the titles.
 */
export function parseNodeJunit(xml: string, root: string, cwd: string): RawCase[] {
  const wrapped = xml.replace(/<testsuites\b([^>]*)>/, "<testsuites$1><testsuite name=\"\">").replace(/<\/testsuites>/, "</testsuite></testsuites>");
  return parseJunit(wrapped, cwd, root).cases;
}

/**
 * Places Node's cases on the run's files (Node's junit names none): by the discovered titles of each
 * file; a failure's stack naming a file of the run wins; one file in scope takes what's left; a name
 * found in several files goes to the first (spec §9: "ambiguous"). `unmatched`: cases placed nowhere.
 */
export function placeNodeCases(cases: readonly RawCase[], files: readonly string[], titlesByFile: ReadonlyMap<string, string[][]>): { byFile: Map<string, RawCase[]>; unmatched: number } {
  const byFile = new Map<string, RawCase[]>();
  let unmatched = 0;
  const key = (t: readonly string[]) => t.join("\u0000");
  const index = new Map<string, string[]>();
  for (const f of files) for (const t of titlesByFile.get(f) ?? []) index.set(key(t), [...(index.get(key(t)) ?? []), f]);
  for (const c of cases) {
    const fromStack = c.errors.flatMap((e) => e.frames).map((fr) => fr.file).find((f) => files.includes(f));
    const known = index.get(key(c.titles));
    const file = fromStack ?? known?.[0] ?? (files.length === 1 ? files[0] : undefined);
    if (!file) {
      unmatched++;
      continue;
    }
    byFile.set(file, [...(byFile.get(file) ?? []), c]);
  }
  return { byFile, unmatched };
}

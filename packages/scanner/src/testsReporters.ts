import { isAbsolute, join, relative } from "node:path";
import type { TestError, TestFrame, TestStatus } from "@rae/schema/tests";

/*
 * Where results come from (F3): a reporter module of ours for vitest ≥ 3 (live, one JSON line per
 * test into RAE_TESTS_PROGRESS; the fake writes the same lines), jest's `--json --outputFile`, bun's
 * junit XML. Each is read into the same raw shape; the run engine (testsRun.ts) scopes and stores it.
 */

/**
 * The vitest reporter (written to the run folder as rae-vitest-reporter.mjs). Titles are built by
 * walking `parent` up to the module (A7: never by splitting fullName on " > "); status from
 * `options.mode` first (A8: vitest reports a todo as skipped). Imports only node:fs.
 */
export const VITEST_REPORTER_SOURCE = String.raw`
import { appendFileSync } from "node:fs";
const out = process.env.RAE_TESTS_PROGRESS;
const w = (o) => { if (out) try { appendFileSync(out, JSON.stringify(o) + "\n"); } catch {} };
const str = (v) => (typeof v === "string" ? v : undefined);
const errs = (list) => (Array.isArray(list) ? list : []).slice(0, 20).map((e) => ({
  message: String(e?.message ?? e ?? "Error"),
  expected: str(e?.expected), actual: str(e?.actual), diff: str(e?.diff),
  stacks: (Array.isArray(e?.stacks) ? e.stacks : []).slice(0, 30).map((s) => ({ file: s.file, line: s.line, column: s.column, method: s.method })),
  stack: str(e?.stack)?.slice(0, 4000),
}));
const titlesOf = (c) => { const t = [c.name]; for (let p = c.parent; p && p.type !== "module"; p = p.parent) t.unshift(p.name); return t; };
export default class RaeReporter {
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

/** A test as a runner reported it (absolute file). */
export interface RawCase {
  file: string;
  titles: string[];
  status: TestStatus;
  durationMs?: number;
  line?: number;
  errors: TestError[];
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
    return {
      message: stringOr(o.message) ?? "Error",
      ...(stringOr(o.expected) !== undefined ? { expected: o.expected as string } : {}),
      ...(stringOr(o.actual) !== undefined ? { actual: o.actual as string } : {}),
      ...(stringOr(o.diff) ? { diff: o.diff as string } : {}),
      frames: frames.length ? frames : stack ? framesOf(stack, root, cwd) : [],
      ...(stack ? { stack } : {}),
    };
  });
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
    return { kind: "case", c: { file, titles: o.titles as string[], status: o.state as TestStatus, ...(typeof o.ms === "number" ? { durationMs: Math.round(o.ms * 10) / 10 } : {}), ...(typeof o.line === "number" ? { line: o.line } : {}), errors: errorsOf(o.errors, root, cwd) } };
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
      open.status = attrs(rest!).message === "TODO" ? "todo" : "skipped";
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

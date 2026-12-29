import { type ChildProcess, spawn } from "node:child_process";
import { closeSync, existsSync, fstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import type { CoverageSnapshotInfo } from "@pervidere/schema/coverage";
import type { TestCounts, TestFileResult, TestResult, TestRunEvent, TestRunMode, TestRunSummary, TestRunnerId } from "@pervidere/schema/tests";
import { type PathTitle, pathMatches, testId } from "@pervidere/schema/tests";
import { FAKE_RUNNER_SOURCE, type FakePlan } from "./fakeTests.ts";
import { ANSI, inspectorHooks, inspectorScan, kill, onStopAll, stopAllOnExit } from "./scripts.ts";
import { userPath, which } from "./userPath.ts";
import { bunFileErrors, nodeFileErrors, parseJest, parseJunit, parseNodeJunit, parseReporterLine, placeNodeCases, PLAYWRIGHT_REPORTER_SOURCE, type RawCase, type RawFile, VITEST_REPORTER_SOURCE } from "./testsReporters.ts";
import { templateRe } from "./testsDiscover.ts";

/*
 * The run engine (F3, F7): builds the runner's argv (no shell, every option `--name=value`), spawns it
 * in its own process group with a scrubbed env, reads results as they come (vitest's reporter / the
 * fake through the progress file) or at exit (jest JSON, bun junit), keeps them in this process's
 * memory, and ends the run by the rules of A11. One run per project root at a time.
 */

// ── pure parts ──────────────────────────────────────────────────────────────────────────────────

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Control characters as `\xHH` (S2: a NUL in an argument makes spawn throw; the regex still matches the title). */
// oxlint-disable-next-line no-control-regex -- deliberately matching control characters
const escapeCtl = (s: string) => s.replace(/[\x00-\x1f\x7f]/g, (c) => `\\x${c.charCodeAt(0).toString(16).padStart(2, "0")}`);
/** One title as part of a name filter: a template's placeholders become `.*` (only for templates). */
const titleRe = (t: { title: string; template?: boolean }) => escapeCtl(t.template ? templateRe(t.title) : escapeRe(t.title));
/**
 * The name filter for one node, from its path of titles: joined with `(?: > | )` (vitest 5 joins
 * with " > ", jest and bun with a space), anchored; a suite matches what starts with it.
 */
export function titlePattern(path: readonly { title: string; template?: boolean }[], suite = false): string {
  return `^${path.map(titleRe).join("(?: > | )")}${suite ? "(?: > | )" : "$"}`;
}
export const PATTERN_MAX = 8000;
/**
 * node --test's name filter (F1): Node matches a test's names joined with a space (`suite A bad two`),
 * so one anchored pattern per node, joined by `|`; a suite matches what starts with it.
 */
export function nodeNamePattern(nodes: readonly { path: readonly { title: string; template?: boolean }[]; suite?: boolean }[]): string | undefined {
  const p = nodes.map((n) => `^${n.path.map(titleRe).join(" ")}${n.suite ? " " : "$"}`).join("|");
  return p.length > PATTERN_MAX ? undefined : p;
}
/**
 * Playwright's `--grep` (F2): it greps `project file describe title` joined with spaces, so the
 * titles are matched at the end (a suite: followed by a space), escaped, never anchored at the start.
 */
export function playwrightGrep(nodes: readonly { path: readonly { title: string; template?: boolean }[]; suite?: boolean }[]): string | undefined {
  const p = nodes.map((n) => `(?:^| )${n.path.map(titleRe).join(" ")}${n.suite ? " " : "$"}`).join("|");
  return p.length > PATTERN_MAX ? undefined : p;
}
/** Playwright's words for a browser that isn't installed (F2: the install callout). */
export const MISSING_BROWSER = /Executable doesn't exist at|Looks like Playwright Test or Playwright was just installed or updated|npx playwright install/;
/** The browsers a missing-browser message names (`npx playwright install chromium`), else what was asked. */
export function missingBrowsers(text: string): string[] | undefined {
  if (!MISSING_BROWSER.test(text)) return undefined;
  const named = /playwright install(?: --with-deps)?((?: [a-z-]+)*)/.exec(text)?.[1]?.trim();
  const fromPath = [...text.matchAll(/[\\/](chromium|firefox|webkit)(?:_headless_shell)?-\d+[\\/]/g)].map((m) => m[1]!);
  return [...new Set([...(named ? named.split(" ").filter((w) => /^(chromium|firefox|webkit|msedge|chrome)$/.test(w)) : []), ...fromPath])];
}
/** Several nodes' filters joined by `|`; undefined over PATTERN_MAX (the run falls back to whole files). */
export function namePattern(nodes: readonly { path: readonly { title: string; template?: boolean }[]; suite?: boolean }[]): string | undefined {
  const p = nodes.map((n) => titlePattern(n.path, n.suite)).join("|");
  return p.length > PATTERN_MAX ? undefined : p;
}

/** NODE_OPTIONS for a debug run (F7, A3): the user's own without any inspector flag, plus ours. */
export function debugEnv(nodeOptions: string | undefined, nodeVersion = process.versions.node): { value: string; note?: string } {
  const own = (nodeOptions ?? "").replace(/--inspect(?:-brk|-wait|-port|-publish-uid)?(?:=\S*)?/g, "").replace(/\s+/g, " ").trim();
  const [maj = 0, min = 0] = nodeVersion.split(".").map(Number);
  const wait = maj > 20 || (maj === 20 && min >= 15);
  return { value: `${own} ${wait ? "--inspect-wait=127.0.0.1:0" : "--inspect=127.0.0.1:0"}`.trim(), ...(wait ? {} : { note: "Breakpoints may be missed on this Node version" }) };
}

export interface ArgvInput {
  runner: TestRunnerId;
  mode: TestRunMode;
  /** The runner's entry file (vitest, jest). */
  entry?: string;
  runDir: string;
  /** Test files, absolute. */
  files: string[];
  /** The package folder (cwd): bun gets `./relative` files. */
  cwd: string;
  pattern?: string;
  /** Absolute --config. */
  config?: string;
  /** All tests of the package (jest: no --runTestsByPath, no files). */
  all?: boolean;
  /** node --test: the script's own arguments (files / globs, --import / --require). */
  scriptArgs?: string[];
  /** Playwright: chosen projects. */
  projects?: string[];
  /** Playwright "Run one": one worker. */
  one?: boolean;
  /** Node's version (debug flag names). */
  nodeVersion?: string;
  /** F0: the fake plays this runner (gets the real argv after `--`). */
  fakeAs?: "node" | "playwright" | "bun";
}
/** node --test's flags carried from the script (`--import x`, `--require=x`, `-r x`), and its file / glob arguments. */
export function nodeScriptArgs(args: readonly string[] = []): { flags: string[]; files: string[] } {
  const flags: string[] = [];
  const files: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const w = args[i]!;
    if (/^--(?:import|require|loader|experimental-loader)=/.test(w)) flags.push(w);
    else if ((w === "--import" || w === "--require" || w === "-r" || w === "--loader") && args[i + 1]) flags.push(`${w === "-r" ? "--require" : w}=${args[++i]}`);
    else if (!w.startsWith("-")) files.push(w);
  }
  return { flags, files };
}
/** The executable and its arguments, per runner and mode (spec §3.3); a fake playing a runner (F0) gets that runner's argv after `--`. */
export function buildArgv(i: ArgvInput): { exe: "node" | "bun"; args: string[] } {
  if (i.fakeAs) {
    const real = realArgv({ ...i, entry: i.entry ?? "playwright/cli.js" });
    return { exe: "node", args: [join(i.runDir, "pv-fake-runner.mjs"), `--plan=${join(i.runDir, "plan.json")}`, `--as=${i.fakeAs}`, "--", ...real.args] };
  }
  return realArgv(i);
}
function realArgv(i: ArgvInput): { exe: "node" | "bun"; args: string[] } {
  const cov = join(i.runDir, "coverage");
  switch (i.runner) {
    case "vitest":
      return {
        exe: "node",
        args: [
          i.entry!,
          "run",
          "--reporter=default",
          `--reporter=${join(i.runDir, "pv-vitest-reporter.mjs")}`,
          "--includeTaskLocation",
          ...(i.config ? [`--config=${i.config}`] : []),
          ...(i.pattern ? [`--testNamePattern=${i.pattern}`] : []),
          ...(i.mode === "coverage" ? ["--coverage.enabled=true", "--coverage.reporter=json", `--coverage.reportsDirectory=${cov}`, "--coverage.reportOnFailure=true"] : []),
          ...(i.mode === "debug" ? ["--no-file-parallelism", "--pool=forks", "--testTimeout=0"] : []),
          ...(i.all ? [] : i.files),
        ],
      };
    case "jest":
      return {
        exe: "node",
        args: [
          i.entry!,
          "--json",
          `--outputFile=${join(i.runDir, "result.json")}`,
          "--testLocationInResults",
          ...(i.config ? [`--config=${i.config}`] : []),
          ...(i.pattern ? [`--testNamePattern=${i.pattern}`] : []),
          ...(i.mode === "coverage" ? ["--coverage", "--coverageReporters=json", `--coverageDirectory=${cov}`] : []),
          ...(i.mode === "debug" ? ["--runInBand", "--testTimeout=3600000"] : []),
          ...(i.all ? [] : ["--runTestsByPath", ...i.files]),
        ],
      };
    case "bun":
      return {
        exe: "bun",
        args: [
          // F3 (experimental): bun's inspector waits for us; one process, no timeout while paused
          ...(i.mode === "debug" ? ["--inspect-wait=127.0.0.1:0", "--no-orphans"] : []),
          "test",
          ...(i.mode === "debug" ? ["--timeout=0"] : []),
          "--reporter=junit",
          `--reporter-outfile=${join(i.runDir, "result.xml")}`,
          ...(i.pattern ? [`--test-name-pattern=${i.pattern}`] : []),
          ...(i.mode === "coverage" ? ["--coverage", "--coverage-reporter=lcov", `--coverage-dir=${cov}`] : []),
          ...(i.all ? [] : i.files.map((f) => `./${relative(i.cwd, f).split("\\").join("/")}`)),
        ],
      };
    case "node": {
      const { flags, files } = nodeScriptArgs(i.scriptArgs);
      const major = Number((i.nodeVersion ?? process.versions.node).split(".")[0]);
      return {
        exe: "node",
        args: [
          ...flags,
          ...(i.mode === "debug" ? ["--inspect-wait=127.0.0.1:0", major >= 23 ? "--test-isolation=none" : "--experimental-test-isolation=none"] : []),
          "--test",
          "--test-reporter=junit",
          `--test-reporter-destination=${join(i.runDir, "result.xml")}`,
          ...(i.mode === "coverage" ? ["--experimental-test-coverage", "--test-reporter=lcov", `--test-reporter-destination=${join(cov, "lcov.info")}`] : []),
          ...(i.pattern ? [`--test-name-pattern=${i.pattern}`] : []),
          ...(i.all ? files : i.files),
        ],
      };
    }
    case "playwright":
      return {
        exe: "node",
        args: [
          i.entry!,
          "test",
          `--reporter=${join(i.runDir, "pv-playwright-reporter.cjs")}`,
          ...(i.config ? [`--config=${i.config}`] : []),
          ...(i.projects ?? []).map((p) => `--project=${p}`),
          ...(i.pattern ? [`--grep=${i.pattern}`] : []),
          ...(i.one ? ["--workers=1"] : []),
          ...(i.all ? [] : i.files),
        ],
      };
    case "fake":
      return { exe: "node", args: [join(i.runDir, "pv-fake-runner.mjs"), `--plan=${join(i.runDir, "plan.json")}`, ...(i.mode === "coverage" ? [`--coverage-dir=${cov}`] : [])] };
    default:
      throw new Error(`${i.runner} can't be run from here`);
  }
}

/** The child's env (A17): the scripts' env with every PERVIDERE_* of the server removed, then ours. */
export function childEnv(base: Record<string, string | undefined>, path: string, extra: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(base)) if (v !== undefined && !k.startsWith("PERVIDERE_")) out[k] = v;
  return { ...out, PATH: path, NO_COLOR: "1", FORCE_COLOR: "0", CI: base.CI ?? "", ...extra };
}

/** The missing coverage provider line vitest prints (F8). */
export const MISSING_PROVIDER = /MISSING DEPENDENCY\s+Cannot find dependency '(@vitest\/coverage-[\w-]+)'/;

export interface EndingInput {
  stopped: boolean;
  /** The missing-provider package, when the output named it. */
  provider?: string;
  exitCode: number | null;
  runner: TestRunnerId;
  /** In-scope test results this run stored. */
  results: number;
  /** In-scope files with no result at all (no case, no file-level outcome). */
  filesWithoutResult: number;
  /** jest / bun: the result file wasn't written. */
  resultFileMissing: boolean;
  /** Output said bun matched no test. */
  bunMatchedNone: boolean;
  anyFailed: boolean;
  lastStderr?: string;
  /** Playwright said a browser is missing: the run ends with the install hint, never as a crash. */
  browserMissing?: boolean;
}
/** The last stderr line worth showing: box-drawing banner characters dropped, blank lines skipped. */
export function stderrLine(text: string): string | undefined {
  return text.split("\n").map((l) => l.replace(/[\u2500-\u257F]/g, "").replace(/\s+/g, " ").trim()).filter(Boolean).at(-1);
}
/** The line of a crash's output that says what went wrong: the last error in it, else its last line. */
export function crashLine(text: string): string | undefined {
  return stderrLine(text.split("\n").filter((l) => /^\s*(?:error|[\w$.]*Error)\b.*:\s*\S/.test(l)).join("\n")) ?? stderrLine(text);
}
/** How a run ended, by the rules of A11, in order. */
export function endingOf(i: EndingInput): { status: TestRunSummary["status"]; note?: string } {
  if (i.stopped) return { status: "stopped" };
  if (i.provider) return { status: "failed", note: `${i.provider} isn't installed` };
  if (i.results === 0 && !i.anyFailed && ((i.exitCode === 0 && i.runner !== "bun") || (i.runner === "bun" && i.bunMatchedNone))) return { status: "passed", note: "No test matched: refresh the tests" };
  if (i.browserMissing) return { status: "failed" };
  if (i.exitCode !== 0 && (i.filesWithoutResult > 0 || i.resultFileMissing)) return { status: "crashed", ...(i.lastStderr ? { note: i.lastStderr.slice(0, 500) } : {}) };
  if (i.anyFailed) return { status: "failed" };
  return { status: "passed" };
}

/**
 * Reads a growing file from a byte offset (A14): whole lines only (a partial last line waits for the
 * next read), at most `cap` bytes in all. `read()` returns false once past the cap.
 */
export function tailer(path: string, onLine: (line: string) => void, cap = 20 * 1024 * 1024) {
  let offset = 0;
  let partial = "";
  return {
    read(): boolean {
      let fd: number;
      try {
        fd = openSync(path, "r");
      } catch {
        return true;
      }
      try {
        const size = fstatSync(fd).size;
        if (size > cap) return false;
        while (offset < size) {
          const buf = Buffer.alloc(Math.min(size - offset, 1 << 20));
          const n = readSync(fd, buf, 0, buf.length, offset);
          if (n <= 0) break;
          offset += n;
          const lines = (partial + buf.subarray(0, n).toString("utf8")).split("\n");
          partial = lines.pop()!;
          for (const l of lines) if (l.trim()) onLine(l);
        }
      } finally {
        closeSync(fd);
      }
      return true;
    },
  };
}

/** Removes `pv-tests-*` folders of this user in `dir` older than `maxAgeMs` (crash leftovers, A12). */
export function sweepOld(dir = tmpdir(), now = Date.now(), maxAgeMs = 24 * 3600 * 1000): string[] {
  const gone: string[] = [];
  let names: string[] = [];
  try {
    names = readdirSync(dir).filter((n) => n.startsWith("pv-tests-"));
  } catch {
    return gone;
  }
  const uid = typeof process.getuid === "function" ? process.getuid() : undefined;
  for (const n of names) {
    const p = join(dir, n);
    try {
      const st = statSync(p);
      if (!st.isDirectory() || (uid !== undefined && st.uid !== uid) || now - st.mtimeMs < maxAgeMs) continue;
      rmSync(p, { recursive: true, force: true });
      gone.push(p);
    } catch {
      /* gone */
    }
  }
  return gone;
}

// ── runs ────────────────────────────────────────────────────────────────────────────────────────

/** Which tests a run may store results for (the scope guard): files, and when given test ids / templates / suites. */
export interface ScopeGuard {
  files: Set<string>;
  /**
   * Selected nodes, each with its whole path of titles (a template at any level: `describe.each`,
   * B2); none = every test of the files. A file none of them is in runs whole.
   */
  nodes?: { id: string; kind: "suite" | "test"; path: PathTitle[] }[];
}
export function inScope(g: ScopeGuard, file: string, titles: readonly string[]): boolean {
  if (!g.files.has(file)) return false;
  if (!g.nodes) return true;
  const id = testId(file, titles);
  const mine = g.nodes.filter((n) => n.id.startsWith(`${file}::`));
  // a file with no selected node runs whole (Run failed: a file that failed as a whole)
  if (!mine.length) return true;
  return mine.some((n) => n.id === id || pathMatches(n.path, titles, n.kind === "suite"));
}

/**
 * Results an ended run made stale (tester issue 5): older results of a file the run ran whole (no
 * selected test in it) and stored results for, which this run didn't report again.
 */
export function staleResults(results: Iterable<Pick<TestResult, "id" | "file" | "run">>, runId: string, guard: ScopeGuard, reported: ReadonlySet<string>): string[] {
  const whole = (f: string) => guard.files.has(f) && reported.has(f) && !guard.nodes?.some((n) => n.id.startsWith(`${f}::`));
  return [...results].filter((r) => r.run !== runId && whole(r.file)).map((r) => r.id);
}

export interface StartInput {
  root: string;
  /** Package dir (relative) and folder (absolute). */
  pkg: { dir: string; abs: string; runner: TestRunnerId; entry?: string; config?: string; scriptArgs?: string[]; fakeAs?: "node" | "playwright" | "bun"; manager?: string };
  /** Playwright: chosen projects. */
  projects?: string[];
  /** Playwright "Run one" (one test): one worker. */
  one?: boolean;
  /** node --test: discovered titles by file (relative), to place Node's junit cases, which name no file. */
  titlesByFile?: Map<string, string[][]>;
  mode: TestRunMode;
  label: string;
  /** In-scope test files (relative), in order. */
  files: string[];
  guard: ScopeGuard;
  /** The name filter (real runners), when not whole files. */
  pattern?: string;
  /** All of the package (jest / vitest without positionals). */
  all?: boolean;
  /** Fake only. */
  plan?: Omit<FakePlan, "files">;
  note?: string;
  /** Started by watch mode (spec test-watch F4). */
  trigger?: "watch";
  /** A coverage run: keeps the run folder's report as a snapshot (F11) once the run ended with results. */
  keepCoverage?: (coverageDir: string, summary: TestRunSummary) => Promise<{ snapshot?: CoverageSnapshotInfo; note?: string }>;
}

interface Run {
  summary: TestRunSummary;
  child?: ChildProcess;
  dir: string;
  guard: ScopeGuard;
  events: TestRunEvent[];
  outSize: number;
  seq: number;
  listeners: Set<(e: TestRunEvent) => void>;
  stopping?: boolean;
  /** Ends the run (its close / error handler); for a run that has no child to wait for. */
  finish?: (code: number | null, signal?: string, error?: string) => void;
  /** Stopped by us for too much reporter output (not the user). */
  overflow?: boolean;
  ending?: boolean;
  seenFiles: Set<string>;
  stored: number;
  anyFailed: boolean;
}
interface Shared {
  runs: Map<string, Run>;
  results: Map<string, Map<string, TestResult>>;
  fileResults: Map<string, Map<string, TestFileResult>>;
  nextId: number;
  swept: boolean;
  /** Roots whose run is being set up (S1: taken before the first await, so two starts can't both pass the check). */
  starting: Set<string>;
}
const shared: Shared = ((globalThis as { __pvTestRuns?: Shared }).__pvTestRuns ??= { runs: new Map(), results: new Map(), fileResults: new Map(), nextId: 0, swept: false, starting: new Set() });
shared.starting ??= new Set();
const OUT_LIMIT = 1_000_000;
const KEEP_FINISHED = 5;
const STDERR_KEEP = 1_000_000;

const rel = (root: string, abs: string) => relative(root, abs).split("\\").join("/");
const emptyCounts = (): TestCounts => ({ passed: 0, failed: 0, skipped: 0, todo: 0, total: 0 });

export function runningIn(root: string): TestRunSummary | undefined {
  for (const r of shared.runs.values()) if (r.summary.root === root && r.summary.status === "running") return r.summary;
  return undefined;
}
/** Takes `root` for a run being set up (synchronously: S1); undefined when one runs or is starting there. Call the release when done. */
export function reserveRoot(root: string): (() => void) | undefined {
  if (runningIn(root) || shared.starting.has(root)) return undefined;
  shared.starting.add(root);
  return () => void shared.starting.delete(root);
}
export function getRun(id: string): TestRunSummary | undefined {
  return shared.runs.get(id)?.summary;
}
/** A root's runs (newest first), results and file outcomes. */
export function stateOf(root: string): { runs: TestRunSummary[]; results: TestResult[]; fileResults: TestFileResult[] } {
  return {
    runs: [...shared.runs.values()].filter((r) => r.summary.root === root).map((r) => r.summary).sort((a, b) => b.startedAt - a.startedAt),
    results: [...(shared.results.get(root)?.values() ?? [])],
    fileResults: [...(shared.fileResults.get(root)?.values() ?? [])],
  };
}
/** Stored failed results of a root (Run failed): their ids and the files failed as a whole. */
export function failedOf(root: string): { tests: TestResult[]; files: string[] } {
  return { tests: [...(shared.results.get(root)?.values() ?? [])].filter((r) => r.status === "failed"), files: [...(shared.fileResults.get(root)?.values() ?? [])].filter((f) => f.status === "failed" && f.errors?.length).map((f) => f.file) };
}
/** Clear results: a root's stored results go (finished runs too). */
export function clearResults(root: string) {
  shared.results.delete(root);
  shared.fileResults.delete(root);
  for (const r of [...shared.runs.values()]) if (r.summary.root === root && r.summary.status !== "running") drop(r);
}

function emit(run: Run, e: TestRunEvent) {
  run.events.push(e);
  if (e.type === "out") {
    run.outSize += e.text.length;
    while (run.outSize > OUT_LIMIT) {
      const i = run.events.findIndex((x) => x.type === "out");
      if (i < 0) break;
      run.outSize -= (run.events[i] as { text: string }).text.length;
      run.events.splice(i, 1);
    }
  }
  tell(run, e);
}

/** Each listener in turn: one that throws (a closed stream) neither stops the others nor the run's ending (N8). */
function tell(run: Run, e: TestRunEvent) {
  for (const l of run.listeners) {
    try {
      l(e);
    } catch {
      run.listeners.delete(l);
    }
  }
}

function drop(run: Run) {
  shared.runs.delete(run.summary.id);
  try {
    rmSync(run.dir, { recursive: true, force: true });
  } catch {
    /* gone */
  }
  tell(run, { type: "exit", seq: run.seq, run: run.summary });
  run.listeners.clear();
}

/** At most KEEP_FINISHED finished runs per root (A12): older ones and their folders go. */
function retain(root: string) {
  const done = [...shared.runs.values()].filter((r) => r.summary.root === root && r.summary.status !== "running").sort((a, b) => b.summary.startedAt - a.summary.startedAt);
  for (const r of done.slice(KEEP_FINISHED)) drop(r);
}

/** Starts a run (the caller checked the scope). `held`: the caller took the root with reserveRoot. */
export async function startTestRun(i: StartInput, held = false): Promise<TestRunSummary | { error: string }> {
  const release = held ? () => {} : reserveRoot(i.root);
  if (!release || runningIn(i.root)) return { error: "A run is in progress" };
  try {
    return await setUpRun(i);
  } finally {
    release();
  }
}

async function setUpRun(i: StartInput): Promise<TestRunSummary | { error: string }> {
  if (!shared.swept) {
    shared.swept = true;
    sweepOld();
  }
  stopAllOnExit();
  onStopAll(stopAllTestRuns);
  const path = await userPath();
  const runDir = mkdtempSync(join(tmpdir(), "pv-tests-"));
  const progress = join(runDir, "progress.ndjson");
  const absFiles = i.files.map((f) => join(i.root, f));
  let exe: string | null;
  let argv: { exe: "node" | "bun"; args: string[] };
  try {
    argv = buildArgv({ runner: i.pkg.runner, mode: i.mode, ...(i.pkg.entry ? { entry: i.pkg.entry } : {}), runDir, files: absFiles, cwd: i.pkg.abs, ...(i.pattern ? { pattern: i.pattern } : {}), ...(i.pkg.config ? { config: join(i.pkg.abs, i.pkg.config) } : {}), ...(i.all ? { all: true } : {}), ...(i.pkg.scriptArgs ? { scriptArgs: i.pkg.scriptArgs } : {}), ...(i.projects?.length ? { projects: i.projects } : {}), ...(i.one ? { one: true } : {}), ...(i.pkg.fakeAs ? { fakeAs: i.pkg.fakeAs } : {}) });
    if (argv.exe === "node") exe = /(?:^|[\\/])node(?:\.exe)?$/.test(process.execPath) ? process.execPath : which("node", path);
    else exe = which("bun", path) ?? (process.versions.bun ? process.execPath : null);
    if (!exe) throw new Error(`${argv.exe} isn't installed (or not on your PATH)`);
    if (i.pkg.runner === "vitest") writeFileSync(join(runDir, "pv-vitest-reporter.mjs"), VITEST_REPORTER_SOURCE);
    if (i.pkg.runner === "playwright") writeFileSync(join(runDir, "pv-playwright-reporter.cjs"), PLAYWRIGHT_REPORTER_SOURCE);
    if (i.pkg.runner === "node" && i.mode === "coverage" && !i.pkg.fakeAs) mkdirSync(join(runDir, "coverage"), { recursive: true });
    if (i.pkg.runner === "fake" || i.pkg.fakeAs) {
      writeFileSync(join(runDir, "pv-fake-runner.mjs"), FAKE_RUNNER_SOURCE);
      writeFileSync(join(runDir, "plan.json"), JSON.stringify({ ...(i.plan ?? { tests: [] }), files: absFiles }));
    }
  } catch (e) {
    rmSync(runDir, { recursive: true, force: true });
    return { error: (e as Error).message };
  }
  // node --test and bun take their inspector flags on the command line (F1, F3); the fake playing them uses Node's
  const debug = i.mode === "debug" && ((i.pkg.runner !== "node" && i.pkg.runner !== "bun") || i.pkg.fakeAs) ? debugEnv(process.env.NODE_OPTIONS) : undefined;
  const pwEnv: Record<string, string> = i.pkg.runner === "playwright" ? { PW_TEST_HTML_REPORT_OPEN: "never" } : {};
  const env = childEnv(process.env, path, { PERVIDERE_TESTS_PROGRESS: progress, ...pwEnv, ...(debug ? { NODE_OPTIONS: debug.value } : {}) });
  const quote = (a: string) => (/^[\w@%+=:,./-]+$/.test(a) ? a : `'${a.replaceAll("'", `'\\''`)}'`);
  const summary: TestRunSummary = {
    id: `trun-${++shared.nextId}-${Date.now().toString(36)}`,
    root: i.root,
    package: i.pkg.dir,
    runner: i.pkg.runner,
    mode: i.mode,
    label: i.label,
    status: "running",
    counts: emptyCounts(),
    files: i.files,
    startedAt: Date.now(),
    endedAt: null,
    exitCode: null,
    command: [argv.exe, ...argv.args].map(quote).join(" "),
    ...(i.note || debug?.note ? { note: [i.note, debug?.note].filter(Boolean).join(" · ") } : {}),
    ...(i.trigger ? { trigger: i.trigger } : {}),
  };
  const run: Run = { summary, dir: runDir, guard: i.guard, events: [], outSize: 0, seq: 0, listeners: new Set(), seenFiles: new Set(), stored: 0, anyFailed: false };
  shared.runs.set(summary.id, run);
  const results = shared.results.get(i.root) ?? new Map<string, TestResult>();
  shared.results.set(i.root, results);
  const fileResults = shared.fileResults.get(i.root) ?? new Map<string, TestFileResult>();
  shared.fileResults.set(i.root, fileResults);
  const next = () => ++run.seq;

  const storeCase = (c: RawCase) => {
    const file = rel(i.root, c.file);
    if (!inScope(run.guard, file, c.titles)) return;
    const r: TestResult = { id: testId(file, c.titles), file, titles: c.titles, status: c.status, ...(c.durationMs !== undefined ? { durationMs: c.durationMs } : {}), ...(c.line ? { line: c.line } : {}), ...(c.errors.length ? { errors: c.errors } : {}), ...(c.flaky ? { flaky: true as const } : {}), ...(c.attachments?.length ? { attachments: c.attachments } : {}), run: summary.id, at: Date.now() };
    results.set(r.id, r);
    run.seenFiles.add(file);
    run.stored++;
    summary.counts[c.status]++;
    summary.counts.total++;
    if (c.status === "failed") run.anyFailed = true;
    for (const e of c.errors) noteMissingBrowsers(e.message);
    emit(run, { type: "test", seq: next(), result: r });
  };
  const fileCases = new Map<string, boolean>();
  const startFile = (abs: string) => {
    const file = rel(i.root, abs);
    if (!run.guard.files.has(file)) return;
    emit(run, { type: "file", seq: next(), file, state: "running" });
  };
  const endFile = (abs: string, failed?: RawFile) => {
    const file = rel(i.root, abs);
    if (!run.guard.files.has(file)) return;
    let result: TestFileResult;
    if (failed && failed.status === "failed") {
      result = { file, status: "failed", errors: failed.errors, run: summary.id, at: Date.now() };
      run.anyFailed = true;
      run.seenFiles.add(file);
    } else {
      const anyFail = [...results.values()].some((r) => r.file === file && r.run === summary.id && r.status === "failed");
      result = { file, status: anyFail ? "failed" : run.seenFiles.has(file) ? "passed" : "skipped", run: summary.id, at: Date.now() };
    }
    if (result.status === "skipped" && !run.seenFiles.has(file)) return void emit(run, { type: "file", seq: next(), file, state: "done" });
    fileResults.set(file, result);
    fileCases.set(file, true);
    emit(run, { type: "file", seq: next(), file, state: "done", result });
  };
  const tail = tailer(progress, (line) => {
    const e = parseReporterLine(line, i.root, i.pkg.abs);
    if (!e) return;
    if (e.kind === "start") startFile(e.file);
    else if (e.kind === "case") storeCase(e.c);
    else endFile(e.file, e.failed);
  });

  /** The end of what the runner said on stderr. */
  let stderr = "";
  let provider: string | undefined;
  let bunNone = false;
  const scan =
    i.mode === "debug"
      ? inspectorScan(
          (ws) => {
            (summary.inspectors ??= []).push(ws);
            inspectorHooks()?.add(ws, i.pkg.abs, { holdOnLoad: true, ...(i.pkg.runner === "bun" && !i.pkg.fakeAs ? { webkit: true } : {}) });
          },
          () => {
            // A1: the program is done; it holds until we let go: let go of every inspector of this run,
            // and end it ourselves if it hasn't gone 2 s later
            run.ending = true;
            for (const ws of summary.inspectors ?? []) inspectorHooks()?.remove(ws);
            setTimeout(() => {
              if (summary.status === "running" && run.child) kill(run.child, 500);
            }, 2000).unref?.();
          },
          { bun: i.pkg.runner === "bun" && !i.pkg.fakeAs },
        )
      : undefined;
  // Playwright's missing-browser words come in a test's error (our reporter) or on stderr (F2, AC2.7)
  function noteMissingBrowsers(text: string) {
    if (i.pkg.runner === "playwright" && !summary.installHint) {
      const missing = missingBrowsers(text);
      if (missing) {
        const list = missing.length ? missing : (i.projects?.length ? i.projects : ["chromium"]);
        const pm = i.pkg.manager ?? "npm";
        summary.installHint = { command: `${pm === "npm" ? "npx" : pm === "bun" ? "bunx" : `${pm} exec`} playwright install ${list.join(" ")}`, why: `Browsers aren't installed for ${list.join(", ")}` };
      }
    }
  }
  const out = (stream: "stdout" | "stderr") => (data: Buffer) => {
    let text = data.toString("utf8").replace(ANSI, "");
    if (scan) text = scan(text);
    if (!text) return;
    provider ??= MISSING_PROVIDER.exec(text)?.[1];
    noteMissingBrowsers(text);
    // bun's own line only (N17), not a test's printout mentioning it
    if (i.pkg.runner === "bun" && /^\s*(?:error: .*matched 0 tests\b|No tests found!?\s*$)/im.test(text)) bunNone = true;
    if (stream === "stderr") stderr = (stderr + text).slice(-STDERR_KEEP);
    emit(run, { type: "out", seq: next(), text, stream });
  };

  let poll: ReturnType<typeof setInterval> | undefined;
  let ended = false;
  let spawnError: string | undefined;
  const end = (code: number | null, signal?: string, error?: string) => {
    if (ended) return;
    ended = true;
    clearInterval(poll);
    if (error) out("stderr")(Buffer.from(`${error}\n`));
    tail.read();
    let resultFileMissing = false;
    if (i.pkg.runner === "node") {
      const file = join(runDir, "result.xml");
      if (!existsSync(file)) resultFileMissing = true;
      else {
        try {
          const parsed = nodeFileErrors(parseNodeJunit(readFileSync(file, "utf8"), i.root, i.pkg.abs), i.files, i.root, i.pkg.abs);
          for (const f of parsed.files) {
            startFile(f.file);
            endFile(f.file, f);
          }
          const placed = placeNodeCases(parsed.cases, i.files, i.titlesByFile ?? new Map());
          for (const [f, list] of placed.byFile) {
            const abs = join(i.root, f);
            startFile(abs);
            for (const c of list) storeCase({ ...c, file: abs });
            endFile(abs);
          }
          if (placed.unmatched) summary.note = [summary.note, `${placed.unmatched} result${placed.unmatched === 1 ? "" : "s"} not in the list: refresh`].filter(Boolean).join(" · ");
        } catch {
          resultFileMissing = true;
        }
      }
    }
    if (i.pkg.runner === "jest" || i.pkg.runner === "bun") {
      const file = join(runDir, i.pkg.runner === "jest" ? "result.json" : "result.xml");
      if (!existsSync(file)) resultFileMissing = true;
      else {
        try {
          const text = readFileSync(file, "utf8");
          const parsed = i.pkg.runner === "jest" ? parseJest(JSON.parse(text), i.root) : parseJunit(text, i.pkg.abs, i.root);
          const byFile = new Map<string, RawCase[]>();
          for (const c of parsed.cases) byFile.set(c.file, [...(byFile.get(c.file) ?? []), c]);
          const failedFiles = new Map(parsed.files.map((f) => [f.file, f]));
          for (const abs of new Set([...byFile.keys(), ...failedFiles.keys()])) {
            startFile(abs);
            for (const c of byFile.get(abs) ?? []) storeCase(c);
            endFile(abs, failedFiles.get(abs));
          }
        } catch {
          resultFileMissing = true;
        }
      }
    }
    if (i.pkg.runner === "bun") {
      const failed = bunFileErrors(stderr, i.root, i.pkg.abs).filter((f) => run.guard.files.has(rel(i.root, f.file)));
      for (const f of failed) {
        startFile(f.file);
        endFile(f.file, f);
      }
      // bun writes no junit when nothing it ran had a test: that's not a crash once the files say why
      if (failed.length) resultFileMissing = false;
    }
    for (const ws of summary.inspectors ?? []) inspectorHooks()?.remove(ws);
    const lastStderr = crashLine(stderr);
    const filesWithoutResult = i.files.filter((f) => !run.seenFiles.has(f) && !fileCases.has(f)).length;
    const ending = spawnError ? { status: "crashed" as const, note: spawnError } : run.overflow ? { status: "crashed" as const, note: "Too much output from the reporter" } : endingOf({ stopped: !!run.stopping, provider, exitCode: code, runner: i.pkg.runner, results: run.stored, filesWithoutResult, resultFileMissing, bunMatchedNone: bunNone, anyFailed: run.anyFailed, ...(lastStderr ? { lastStderr } : {}), browserMissing: !!summary.installHint });
    const finish = (extraNote?: string) => {
      summary.status = ending.status;
      if (ending.status === "passed" || ending.status === "failed") {
        const stale = staleResults(results.values(), summary.id, run.guard, run.seenFiles);
        for (const id of stale) results.delete(id);
        if (stale.length) summary.pruned = stale;
      }
      const notes = [ending.note, extraNote].filter(Boolean).join(" · ");
      if (notes) summary.note = summary.note ? `${summary.note} · ${notes}` : notes;
      summary.exitCode = code;
      if (signal) summary.signal = signal;
      summary.endedAt = Date.now();
      emit(run, { type: "exit", seq: next(), run: summary });
      run.listeners.clear();
      retain(i.root);
    };
    // a coverage run that ended with results: its report becomes a snapshot before the exit event (F8, F11)
    // (a crashed run keeps what its report holds: vitest writes it on failure, the fake too)
    if (i.mode === "coverage" && i.keepCoverage && ending.status !== "stopped" && !spawnError && !run.overflow && !provider) {
      i.keepCoverage(join(runDir, "coverage"), summary).then(
        (c) => {
          if (c.snapshot) {
            summary.coverage = c.snapshot.id;
            emit(run, { type: "coverage", seq: next(), snapshot: c.snapshot });
          }
          finish(c.note);
        },
        (e: Error) => finish(`Coverage couldn't be kept: ${String(e?.message ?? e).slice(0, 200)}`),
      ).catch(() => {
        /* finish itself can't throw now (listeners are guarded); never an unhandled rejection (N8) */
      });
      return;
    }
    finish();
  };
  run.finish = end;
  let child: ChildProcess;
  try {
    child = spawn(exe!, argv.args, { cwd: i.pkg.abs, shell: false, detached: process.platform !== "win32", windowsHide: true, stdio: ["ignore", "pipe", "pipe"], env });
  } catch (e) {
    // S2: spawn throws for some arguments; the run ends here (crashed, with why) so the project isn't stuck
    spawnError = `Couldn't start the runner: ${(e as Error).message}`;
    end(null, undefined, spawnError);
    return summary;
  }
  run.child = child;
  child.stdout?.on("data", out("stdout"));
  child.stderr?.on("data", out("stderr"));
  poll = setInterval(() => {
    if (!tail.read()) {
      run.overflow = true;
      run.stopping = true;
      kill(child);
    }
  }, 100);
  child.on("error", (e) => end(null, undefined, e.message));
  child.on("close", (code, signal) => end(code, signal ?? undefined));
  return summary;
}

/** Stops a run: its process group, then SIGKILL after 3 s. */
export function stopTestRun(id: string): TestRunSummary | { error: string } {
  const run = shared.runs.get(id);
  if (!run) return { error: "No such run" };
  if (run.summary.status === "running") {
    run.stopping = true;
    if (run.child) kill(run.child);
    // no child to wait for (it never started): end it now
    else run.finish?.(null);
  }
  return run.summary;
}

/** Forgets a finished run and its folder (A12); a running one is refused. */
export function dismissTestRun(id: string): { ok: true } | { error: string } {
  const run = shared.runs.get(id);
  if (!run) return { ok: true };
  if (run.summary.status === "running") return { error: "It's still running: stop it first" };
  drop(run);
  return { ok: true };
}

/** A run's events from `from` on, then live ones; null for an unknown run. */
export function followTestRun(id: string, from: number, listener: (e: TestRunEvent) => void): (() => void) | null {
  const run = shared.runs.get(id);
  if (!run) return null;
  for (const e of run.events) if (e.seq >= from) listener(e);
  if (run.summary.status !== "running") {
    if (!run.events.some((e) => e.type === "exit" && e.seq >= from)) listener({ type: "exit", seq: run.seq, run: run.summary });
    return () => {};
  }
  run.listeners.add(listener);
  return () => run.listeners.delete(listener);
}

/** Every test run stopped and every run folder removed (the app quitting, A13). */
export async function stopAllTestRuns(graceMs = 150): Promise<void> {
  const live = [...shared.runs.values()].filter((r) => r.summary.status === "running");
  for (const r of live) {
    r.stopping = true;
    if (r.child) kill(r.child, graceMs);
  }
  const deadline = Date.now() + graceMs;
  while (graceMs > 0 && Date.now() < deadline && live.some((r) => r.summary.status === "running")) await new Promise((ok) => setTimeout(ok, 20));
  for (const r of live) if (r.child?.pid) kill(r.child, 0);
  for (const r of shared.runs.values()) {
    try {
      rmSync(r.dir, { recursive: true, force: true });
    } catch {
      /* gone */
    }
  }
}

/** The run folder (tests only). */
export const runDirOf = (id: string) => shared.runs.get(id)?.dir;

import { NOT_JSON, appSent, youGave } from "@pervidere/schema/say";
import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { type ChangedRunAnswer, isE2eRunner, isTestFile, pathMatches, type TestFile, type TestNode, type TestRunMode, type TestScope, type TestsInfo, type TestsState } from "@pervidere/schema/tests";
import { type Answer } from "./agentLibrary.ts";
import { projectFiles } from "./codeNav.ts";
import { fakeConfig, type FakePlan, type FakePlanTest } from "./fakeTests.ts";
import { isInside } from "./threads.ts";
import { type DetectedPackage, detectPackages, packageOf, publicPackage } from "./testsDetect.ts";
import { discoverTests, linkTests } from "./testsDiscover.ts";
import { createHash } from "node:crypto";
import type { CoverageSnapshotInfo } from "@pervidere/schema/coverage";
import { git } from "./git.ts";
import { readCoverageDir } from "./testsCoverage.ts";
import { clearAllCoverage, coverageSummary, deleteCoverage, fileCoverage, listCoverage, newestPerPackage, pinCoverage, saveCoverage, SNAPSHOT_ID } from "./testsCoverageStore.ts";
import { type StartInput, clearResults, dismissTestRun, failedOf, getRun, namePattern, nodeNamePattern, playwrightGrep, reserveRoot, runningIn, type ScopeGuard, startTestRun, stateOf, stopTestRun } from "./testsRun.ts";

export { followTestRun, stopAllTestRuns } from "./testsRun.ts";

/*
 * /api/tests: what both servers answer (vite-plugin-snapshots.ts and packages/server), so they
 * can't drift. Gates in order (A15): (trusted origin: the server, before this) · method 405 ·
 * JSON 415 (testsGate, which the servers call before reading a body) · body 413 (the server, TESTS_BODY_MAX) · a project open in the app 403 · relative paths
 * with no `..` 400 · inside the project 400 · a test file discovery found / a known test id 400 ·
 * at most 200 files and 200 ids 400. Nothing here takes a command, a flag or an absolute path from
 * the page: the argv is built from detection (testsDetect.ts) and the run engine (testsRun.ts).
 *
 *   GET  /api/tests?path=[&refresh=1]         → TestsInfo (packages, test files and trees, links)
 *   GET  /api/tests/state?path=                → TestsState (runs, stored results)
 *   POST /api/tests/run {path, scope, mode}    → TestRunSummary (409 {error, running} when one runs)
 *   POST /api/tests/run-changed {path, files, mode, trigger?: "watch"} → ChangedRunAnswer: the linked tests of changed files, one run (F17;
 *        trigger: started by watch mode, labelled "Watch · …")
 *   GET  /api/tests/watch?path=                → TestsWatchEvent NDJSON: changed test / source files (watch mode, testsWatch.ts)
 *   POST /api/tests/stop {path, id?} · dismiss {path, id} · clear {path}
 *   GET  /api/tests/events?id=&from=           → TestRunEvent NDJSON (each server streams it; see testsEvents)
 *   GET  /api/tests/coverage?path=&file=[&snapshot=] → FileCoverage (404: that run has no such file)
 *   POST /api/tests/coverage/files {path, files, snapshot?, raw?} → FileCoverage[] (≤ 200 files; raw: the run's own
 *        ranges and text, not placed on the file now: comparing two runs, F18)
 *   GET  /api/tests/coverage/snapshots?path=   → CoverageSnapshotInfo[] (newest first)
 *   GET  /api/tests/coverage/summary?path=&snapshot= → CoverageSummary
 *   POST /api/tests/coverage/pin {path, snapshot, name | null} · delete {path, snapshot | "all"}
 *   POST /api/tests/coverage/clear-all {} → every project's coverage deleted (Clear user data)
 * A snapshot id must match SNAPSHOT_ID and be in the root's own index (400): it is never joined into a path from the request.
 */

export const TESTS_BODY_MAX = 64 * 1024;
export const MAX_SCOPE = 200;

export interface TestsContext {
  /** The project is one the app has open (indexed). */
  knownRoot: (root: string) => boolean;
  env?: Record<string, string | undefined>;
  /** The app's data folder (coverage snapshots live in `<dataDir>/coverage`); none: kept in memory only. */
  dataDir?: string;
}

const fail = (status: number, error: string, extra: Record<string, unknown> = {}): Answer => ({ status, body: { error, ...extra } });
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const NOT_OPEN = "Not a project open in the app";
const NOT_TEST = "Not a test file of this project";

interface Known {
  info: TestsInfo;
  packages: DetectedPackage[];
}
const known: Map<string, Known> = ((globalThis as { __pvTestsInfo?: Map<string, Known> }).__pvTestsInfo ??= new Map());

/** Detection + discovery + links for a root (discovery reparses changed files only). */
export async function testsInfo(root: string, env: Record<string, string | undefined> = process.env): Promise<Known> {
  const files = await projectFiles(root);
  const scripts = files.filter((f) => isTestFile(f) && !f.includes("node_modules/"));
  // bun:test / node:test imports (bun and node detection): a few test files of the package, read
  const hasImport = (pkgDir: string, spec: string) => {
    const rel = relative(root, pkgDir).split("\\").join("/");
    const mine = scripts.filter((f) => !rel || f.startsWith(`${rel}/`)).slice(0, 20);
    return mine.some((f) => {
      try {
        const text = readFileSync(join(root, f), "utf8");
        return text.includes(`"${spec}"`) || text.includes(`'${spec}'`);
      } catch {
        return false;
      }
    });
  };
  const { packages, truncated: pTrunc } = detectPackages(root, { env, hasImport });
  const runnable = packages.filter((p) => p.runner !== "node" || p.state === "ready");
  const { files: testFiles, truncated: fTrunc } = discoverTests(root, files, (file, text) => {
    const p = packageOf(runnable, file, text);
    return p && { dir: p.dir, e2e: isE2eRunner(p.runner) };
  });
  const info: TestsInfo = {
    root,
    packages: packages.map(publicPackage),
    files: testFiles,
    links: linkTests(testFiles, files, packages.map((p) => p.dir)),
    ...(pTrunc || fTrunc ? { truncated: true as const } : {}),
    ...(packages.some((p) => p.runner === "fake") ? { fake: true as const } : {}),
  };
  const k = { info, packages };
  known.set(root, k);
  return k;
}

/** A relative project path the page sent: no absolute path, no `..`, inside the root on disk. */
export function relPathOk(root: string, p: unknown): p is string {
  if (typeof p !== "string" || !p || p.length > 1024 || isAbsolute(p) || /^[a-zA-Z]:/.test(p) || p.includes("\0")) return false;
  if (p.split(/[\\/]/).includes("..")) return false;
  return isInside(root, join(root, p));
}

interface Walked {
  node: TestNode;
  path: { title: string; template?: boolean }[];
  /** Inherited from an ancestor: skip / todo. */
  mode?: TestNode["mode"];
}
function walk(nodes: readonly TestNode[], out: Map<string, Walked> = new Map(), path: Walked["path"] = [], mode?: TestNode["mode"]): Map<string, Walked> {
  for (const n of nodes) {
    const p = [...path, { title: n.title, ...(n.template ? { template: true } : {}) }];
    const m = n.mode === "skip" || n.mode === "todo" ? n.mode : mode;
    out.set(n.id, { node: n, path: p, ...(m ? { mode: m } : {}) });
    if (n.children) walk(n.children, out, p, m);
  }
  return out;
}
const base = (f: string) => f.split("/").pop() ?? f;

export interface PlannedRun {
  pkg: DetectedPackage;
  files: string[];
  guard: ScopeGuard;
  pattern?: string;
  all?: boolean;
  label: string;
  note?: string;
  plan?: { tests: FakePlanTest[]; debugEntry?: string; coverage?: FakePlan["coverage"] };
  /** Playwright: chosen projects; one test → one worker. */
  projects?: string[];
  one?: boolean;
  /** node --test: each file's discovered test titles (Node's junit names no file). */
  titlesByFile?: Map<string, string[][]>;
}

/** run-changed's answer when nothing is linked (F17 AC 7). */
export const NO_LINKED = "No tests are linked to the changed files";

/**
 * Run tests for my changes (F17): the changed files' linked tests (F5's links: by name or direct
 * import) plus the changed test files themselves, as one scope. A scope is one package: the package
 * with the most of them runs (a tie: the first named), the others are answered in `more`. Changed
 * source files with no linked test: `unlinked`. Every file is checked against the project (pure).
 */
export function planChanged(root: string, k: Known, files: unknown): { scope: TestScope; more: string[]; unlinked: string[] } | Answer {
  if (!Array.isArray(files) || !files.length || files.length > MAX_SCOPE) return fail(400, appSent(`files`, `a list of 1 to ${MAX_SCOPE} paths`));
  const tests: string[] = [];
  const unlinked: string[] = [];
  const known = new Map(k.info.files.filter((f) => !f.e2e).map((f) => [f.file, f]));
  for (const f of files) {
    if (!relPathOk(root, f)) return fail(400, appSent("files", "relative paths inside the project"));
    // a file deleted meanwhile has nothing to run
    if (!existsSync(join(root, f))) continue;
    if (isTestFile(f)) {
      if (known.has(f) && !tests.includes(f)) tests.push(f);
      continue;
    }
    const linked = (k.info.links[f] ?? []).map((l) => l.test).filter((t) => known.has(t));
    if (!linked.length) unlinked.push(f);
    for (const t of linked) if (!tests.includes(t)) tests.push(t);
  }
  if (!tests.length) return fail(400, NO_LINKED, { unlinked });
  const byPkg = new Map<string, string[]>();
  for (const t of tests) {
    const pkg = known.get(t)!.package;
    byPkg.set(pkg, [...(byPkg.get(pkg) ?? []), t]);
  }
  let best: string | undefined;
  for (const [pkg, list] of byPkg) if (best === undefined || list.length > byPkg.get(best)!.length) best = pkg;
  return { scope: { package: best!, files: byPkg.get(best!)! }, more: [...byPkg.keys()].filter((p) => p !== best), unlinked };
}

/** Checks a scope against what discovery found and turns it into a run (pure but for fakeConfig). */
export function planRun(root: string, k: Known, scope: unknown, mode: TestRunMode, env: Record<string, string | undefined> = process.env): PlannedRun | Answer {
  if (!isObj(scope) || typeof scope.package !== "string") return fail(400, "scope.package is required");
  const s = scope as Partial<TestScope> & { package: string };
  // a folder may hold a unit runner and an e2e one (B1): the unit runner is the one that runs
  const pkg = s.e2e ? k.packages.find((p) => p.dir === s.package && p.runner === "playwright") : (k.packages.find((p) => p.dir === s.package && !isE2eRunner(p.runner)) ?? k.packages.find((p) => p.dir === s.package));
  if (!pkg) return fail(400, "No such test package in this project");
  const e2eEntry = k.packages.find((p) => p.dir === s.package && isE2eRunner(p.runner));
  const e2eWhy = e2eEntry ? (e2eEntry.why ?? "An end-to-end test: run it from its Playwright entry") : undefined;
  if (pkg.state !== "ready" || !pkg.can.run) return fail(400, pkg.why ?? `${pkg.runner} can't be run from here`);
  if (mode === "debug" && !pkg.can.debug) return fail(400, pkg.debugNote?.why ?? `${pkg.runner} can't be debugged from here`);
  if (s.projects !== undefined && (!Array.isArray(s.projects) || s.projects.length > 20 || !s.projects.every((x) => typeof x === "string" && (pkg.can.browsers ?? []).some((b) => b.name === x)))) return fail(400, appSent("projects", "names of this entry's projects"));
  if (mode === "coverage") {
    if (!pkg.can.coverage) return fail(400, `${pkg.runner} can't measure coverage from here`);
    // F8: vitest without its coverage provider: nothing is spawned, the page shows the install command
    const cp = pkg.coverageProvider;
    if (pkg.runner === "vitest" && cp && !cp.installed) return fail(409, "coverage-provider", { provider: cp.name, package: pkg.dir, ...(cp.install ? { install: cp.install } : {}) });
  }
  if (s.files !== undefined && (!Array.isArray(s.files) || s.files.length > MAX_SCOPE)) return fail(400, appSent(`files`, `a list of at most ${MAX_SCOPE}`));
  if (s.tests !== undefined && (!Array.isArray(s.tests) || s.tests.length > MAX_SCOPE)) return fail(400, appSent(`tests`, `a list of at most ${MAX_SCOPE}`));
  const e2eFile = (f: string) => k.info.files.some((x) => x.file === f && x.package === pkg.dir && x.e2e);
  const mine = new Map(k.info.files.filter((f) => f.package === pkg.dir && !!f.e2e === isE2eRunner(pkg.runner)).map((f) => [f.file, f]));
  const nodes = new Map<string, Walked & { file: TestFile }>();
  for (const f of mine.values()) for (const [id, w] of walk(f.nodes)) nodes.set(id, { ...w, file: f });

  let files: string[];
  let selected: (Walked & { file: TestFile })[] | undefined;
  let label: string;
  let all = false;
  if (s.failed) {
    const failed = failedOf(root);
    const ids = failed.tests.filter((t) => mine.has(t.file)).map((t) => t.id);
    const whole = failed.files.filter((f) => mine.has(f));
    const pick = (id: string) => nodes.get(id) ?? runTimeNode(id, mine);
    selected = ids.map(pick).filter((n): n is Walked & { file: TestFile } => !!n);
    // a failed result no static test expands (a name only the run knew): its file runs whole
    for (const t of failed.tests) if (mine.has(t.file) && !pick(t.id) && !whole.includes(t.file)) whole.push(t.file);
    files = [...new Set([...selected.map((n) => n.file.file), ...whole])];
    if (!files.length) return fail(400, "No failed tests to run");
    const count = ids.length + whole.filter((f) => !selected!.some((n) => n.file.file === f)).length;
    label = `${count} failed test${count === 1 ? "" : "s"}`;
    if (!selected.length) selected = undefined;
  } else if (s.tests?.length) {
    selected = [];
    for (const id of s.tests) {
      const n = typeof id === "string" ? (nodes.get(id) ?? runTimeNode(id, mine)) : undefined;
      // a test of an e2e file of this folder (R2): say why it can't run, not "refresh"
      if (!n) return fail(400, typeof id === "string" && e2eWhy && e2eFile(id.slice(0, id.indexOf("::"))) ? e2eWhy : "Not a known test of this project: refresh the tests");
      selected.push(n);
    }
    files = [...new Set(selected.map((n) => n.file.file))];
    label = selected.length === 1 ? selected[0]!.node.title : `${selected.length} tests`;
  } else if (s.files?.length) {
    files = [];
    for (const f of s.files) {
      if (!relPathOk(root, f)) return fail(400, appSent("files", "relative paths inside the project"));
      if (!mine.has(f)) return fail(400, e2eFile(f) && e2eWhy ? e2eWhy : NOT_TEST);
      if (!files.includes(f)) files.push(f);
    }
    label = files.length === 1 ? base(files[0]!) : `${files.length} test files`;
  } else {
    files = [...mine.keys()];
    all = true;
    if (!files.length) return fail(400, "No tests found in this package");
    label = `All tests in ${pkg.name ?? (pkg.dir || "the project")}`;
  }

  const guard: ScopeGuard = { files: new Set(files), ...(selected ? { nodes: selected.map((n) => ({ id: n.node.id, kind: n.node.kind, path: n.path })) } : {}) };
  let pattern: string | undefined;
  let note: string | undefined;
  if (selected && pkg.runner !== "fake") {
    // (a fake playing node / playwright gets the real pattern too, and runs the plan below)
    // A whole-file failure among them: no name filter (its file runs whole; the guard keeps the rest out)
    const wholeFile = files.some((f) => !selected!.some((n) => n.file.file === f));
    const sel = selected.map((n) => ({ path: n.path, suite: n.node.kind === "suite" }));
    pattern = wholeFile ? undefined : pkg.runner === "node" ? nodeNamePattern(sel) : pkg.runner === "playwright" ? playwrightGrep(sel) : namePattern(sel);
    if (!pattern && !wholeFile) note = "Too many tests selected: their whole files run";
  }
  const run: PlannedRun = { pkg, files, guard, label, ...(pattern ? { pattern } : {}), ...(note ? { note } : {}), ...(all ? { all: true } : {}) };
  if (pkg.runner === "playwright") {
    if (s.projects?.length) run.projects = s.projects;
    if (selected?.length === 1 && selected[0]!.node.kind === "test") run.one = true;
  }
  if (pkg.runner === "node") {
    run.titlesByFile = new Map(files.map((f) => [f, [...walk(mine.get(f)!.nodes).values()].filter((w) => w.node.kind === "test").map((w) => w.node.titles)]));
    if (mode === "debug") run.note = [run.note, "Debug runs the tests in one process (--test-isolation=none)"].filter(Boolean).join(" · ");
  }
  if (pkg.runner === "fake" || pkg.fakeAs) {
    const tests: FakePlanTest[] = [];
    for (const file of files) {
      for (const w of walk(mine.get(file)!.nodes).values()) {
        if (w.node.kind !== "test") continue;
        const t = { file: join(root, file), titles: w.node.titles, ...(w.node.line ? { line: w.node.line } : {}), ...((w.node.mode ?? w.mode) ? { mode: w.node.mode ?? w.mode } : {}) } as FakePlanTest;
        if (guard.nodes && !inGuard(guard, file, w.path)) continue;
        tests.push(t);
      }
    }
    const cfg = fakeConfig(pkg.abs, env);
    // the debug entry must be inside its package (N11)
    const entry = cfg?.debugEntry ? join(pkg.abs, cfg.debugEntry) : undefined;
    run.plan = { tests, ...(entry && isInside(pkg.abs, entry) ? { debugEntry: entry } : {}) };
    if (mode === "coverage") {
      const c = cfg?.coverage;
      const src = c && c !== "missing" && c !== "lcov" ? join(pkg.abs, c) : c === "lcov" ? join(pkg.abs, "coverage.fake.lcov") : undefined;
      if (src && !isInside(pkg.abs, src)) return fail(400, "The fake coverage file is outside its package. Put it inside the package folder and run again.");
      run.plan.coverage = c === "missing" ? { kind: "missing", pkgDir: pkg.abs } : c === "lcov" ? { kind: "lcov", source: src, pkgDir: pkg.abs } : src ? { kind: "json", source: src, pkgDir: pkg.abs } : { kind: "missing", pkgDir: pkg.abs };
    }
  }
  return run;
}
/**
 * A test id only a run knows (an `.each` / `describe.each` case, code review S4): the static test its
 * titles expand (template-aware at every level), selected as exactly those titles (no placeholders),
 * so the pattern and the guard pick that case alone.
 */
function runTimeNode(id: string, mine: ReadonlyMap<string, TestFile>): (Walked & { file: TestFile }) | undefined {
  const at = id.indexOf("::");
  const file = at > 0 ? mine.get(id.slice(0, at)) : undefined;
  if (!file) return undefined;
  const titles = id.slice(at + 2).split("\u0000");
  if (!titles.length || titles.some((t) => !t)) return undefined;
  for (const w of walk(file.nodes).values()) {
    if (w.node.kind !== "test" || !pathMatches(w.path, titles)) continue;
    return { node: { ...w.node, id, title: titles.at(-1)!, titles, found: "run" }, path: titles.map((title) => ({ title })), ...(w.mode ? { mode: w.mode } : {}), file };
  }
  return undefined;
}

// the fake plan's own filter over static tests (titles as written): a selected node, a test under a
// selected suite (template-aware either way: a selected case of a template keeps its template), or a file none is in
function inGuard(g: ScopeGuard, file: string, path: Walked["path"]): boolean {
  const mine = g.nodes!.filter((n) => n.id.startsWith(`${file}::`));
  if (!mine.length) return true;
  const titles = path.map((p) => p.title);
  return mine.some((n) => {
    if (n.path.length > path.length) return false;
    const head = path.slice(0, n.path.length);
    return n.path.every((t, i) => t.title === titles[i]) || pathMatches(head, n.path.map((t) => t.title));
  });
}

/** The project root a request names, when it is one the app has open. */
function rootOf(p: unknown, ctx: TestsContext): string | Answer {
  if (typeof p !== "string" || !p) return fail(400, "path is required");
  const root = resolve(p);
  return ctx.knownRoot(root) ? root : fail(403, NOT_OPEN);
}

const GET_ROUTES = new Set(["", "/", "/state", "/coverage", "/coverage/snapshots", "/coverage/summary"]);
const POST_ROUTES = new Set(["/run", "/run-changed", "/stop", "/dismiss", "/clear", "/coverage/files", "/coverage/pin", "/coverage/delete", "/coverage/clear-all"]);
/**
 * The gates before the body (A15 order: 404 · 405 · 415, then the server's 413): both servers call
 * this before they read a POST body (code review S11), and testsRequest starts with it too.
 */
export function testsGate(sub: string, method: string | undefined, contentType: string): Answer | undefined {
  if (GET_ROUTES.has(sub)) return method !== "GET" ? fail(405, "GET only") : undefined;
  if (!POST_ROUTES.has(sub)) return fail(404, "not found");
  if (method !== "POST") return fail(405, "POST only");
  if (!contentType.startsWith("application/json")) return fail(415, NOT_JSON);
  return undefined;
}

/** /api/tests and its sub-routes but /events. `sub` is the part after /api/tests; `body` parsed JSON (undefined: didn't parse). */
export async function testsRequest(sub: string, method: string | undefined, params: URLSearchParams, contentType: string, body: unknown, ctx: TestsContext): Promise<Answer> {
  const env = ctx.env ?? process.env;
  const gate = testsGate(sub, method, contentType);
  if (gate) return gate;
  if (GET_ROUTES.has(sub)) {
    const root = rootOf(params.get("path"), ctx);
    if (typeof root !== "string") return root;
    if (sub === "/state") {
      const coverage = newestPerPackage(ctx.dataDir, root).flatMap((x) => coverageSummary(ctx.dataDir, root, x.id) ?? []);
      return { status: 200, body: { ...stateOf(root), coverage } satisfies TestsState };
    }
    if (sub.startsWith("/coverage")) return coverageGet(sub, root, params, ctx);
    const k = params.get("refresh") !== "1" && known.get(root);
    return { status: 200, body: (k || (await testsInfo(root, env))).info };
  }
  if (!isObj(body)) return fail(400, "Invalid JSON body");
  // Clear user data (F11): every project's coverage, whether or not one is open (S6)
  if (sub === "/coverage/clear-all") {
    clearAllCoverage(ctx.dataDir);
    return { status: 200, body: { ok: true } };
  }
  const root = rootOf(body.path, ctx);
  if (typeof root !== "string") return root;
  if (sub.startsWith("/coverage")) return coveragePost(sub, root, body, ctx);
  if (sub === "/run" || sub === "/run-changed") {
    const mode = body.mode ?? "run";
    if (mode !== "run" && mode !== "debug" && mode !== "coverage") return fail(400, appSent("mode", "run, debug or coverage"));
    // watch mode (spec test-watch F4): only "watch", only on run-changed, never a debug run
    const trigger = body.trigger;
    if (trigger !== undefined && (trigger !== "watch" || sub !== "/run-changed" || mode === "debug")) return fail(400, 'trigger: "watch" on run-changed (run or coverage) only');
    const busy = runningIn(root);
    if (busy) return fail(409, "A run is in progress: stop it first", { running: busy });
    // S1: the root is taken now, before the first await, so a second start meanwhile gets 409
    const release = reserveRoot(root);
    if (!release) return fail(409, "A run is in progress: stop it first");
    try {
      const k = await testsInfo(root, env);
      // run-changed (F17): the changed files' linked tests become the scope, then the same gates as /run
      const changed = sub === "/run-changed" ? planChanged(root, k, body.files) : undefined;
      if (changed && "status" in changed) return changed;
      const scope = changed ? changed.scope : body.scope;
      const plan = planRun(root, k, scope, mode, env);
      if ("status" in plan) return plan;
      const keepCoverage = mode === "coverage" ? coverageKeeper(root, plan, ctx, scope) : undefined;
      const r = await startTestRun({ root, pkg: { dir: plan.pkg.dir, abs: plan.pkg.abs, runner: plan.pkg.runner, manager: plan.pkg.manager, ...(plan.pkg.entry ? { entry: plan.pkg.entry } : {}), ...(plan.pkg.config ? { config: plan.pkg.config } : {}), ...(plan.pkg.scriptArgs ? { scriptArgs: plan.pkg.scriptArgs } : {}), ...(plan.pkg.fakeAs ? { fakeAs: plan.pkg.fakeAs } : {}) }, ...(plan.projects ? { projects: plan.projects } : {}), ...(plan.one ? { one: true } : {}), ...(plan.titlesByFile ? { titlesByFile: plan.titlesByFile } : {}), mode, label: trigger ? `Watch · ${plan.label}` : changed ? `Tests for my changes (${plan.label})` : plan.label, ...(trigger ? { trigger: "watch" as const } : {}), files: plan.files, guard: plan.guard, ...(plan.pattern ? { pattern: plan.pattern } : {}), ...(plan.all ? { all: true } : {}), ...(plan.plan ? { plan: plan.plan } : {}), ...(plan.note ? { note: plan.note } : {}), ...(keepCoverage ? { keepCoverage } : {}) }, true);
      if ("error" in r) return fail(runningIn(root) ? 409 : 400, r.error);
      return { status: 200, body: changed ? ({ ...r, more: changed.more, unlinked: changed.unlinked } satisfies ChangedRunAnswer) : r };
    } finally {
      release();
    }
  }
  if (sub === "/clear") {
    if (runningIn(root)) return fail(409, "A run is in progress: stop it first");
    clearResults(root);
    return { status: 200, body: { ok: true } };
  }
  const id = typeof body.id === "string" ? body.id : sub === "/stop" ? runningIn(root)?.id : undefined;
  if (!id) return sub === "/stop" ? { status: 200, body: { ok: true } } : fail(400, "id is required");
  const run = getRun(id);
  if (run && run.root !== root) return fail(400, "That run isn't in this project");
  const r = sub === "/stop" ? stopTestRun(id) : dismissTestRun(id);
  return "error" in r ? fail(sub === "/dismiss" ? 409 : 400, r.error) : { status: 200, body: r };
}

// ── coverage (F8, F11) ──────────────────────────────────────────────────────────────────────────

/** What a coverage run's scope is called ("all tests in shop", "from price.test.ts") and its key ("all", or a hash of what it ran). */
export function coverageScope(plan: Pick<PlannedRun, "all" | "label" | "files" | "guard" | "pkg">, asked?: unknown): CoverageSnapshotInfo["scope"] {
  if (plan.all) return { label: `all tests in ${plan.pkg.name ?? (plan.pkg.dir || "the project")}`, key: "all" };
  const what = [...plan.files].sort().join("\n") + "\n" + (plan.guard.nodes ?? []).map((n) => n.id).sort().join("\n");
  // what was asked for, as planRun checked it (S7: Run again runs the same files and tests)
  const a = isObj(asked) ? asked : {};
  const strs = (v: unknown) => (Array.isArray(v) && v.length && v.every((x) => typeof x === "string") ? { list: v as string[] } : undefined);
  const files = strs(a.files)?.list;
  const tests = strs(a.tests)?.list;
  return { label: `from ${plan.label}`, key: createHash("sha1").update(what).digest("hex").slice(0, 16), ...(files ? { files } : {}), ...(tests ? { tests } : {}) };
}

/** Where the checkout is: branch, short sha, uncommitted changes (best effort, a few seconds at most). */
async function gitFacts(root: string): Promise<{ branch?: string; sha?: string; dirty: boolean } | undefined> {
  try {
    const [branch, sha, status] = await Promise.all([git(root, ["rev-parse", "--abbrev-ref", "HEAD"], undefined, 3000), git(root, ["rev-parse", "--short", "HEAD"], undefined, 3000), git(root, ["status", "--porcelain", "--untracked-files=no"], undefined, 3000)]);
    return { ...(branch.trim() && branch.trim() !== "HEAD" ? { branch: branch.trim() } : {}), ...(sha.trim() ? { sha: sha.trim() } : {}), dirty: !!status.trim() };
  } catch {
    return undefined;
  }
}

function coverageKeeper(root: string, plan: PlannedRun, ctx: TestsContext, asked: unknown): NonNullable<StartInput["keepCoverage"]> {
  return async (dir, summary) => {
    const r = readCoverageDir(dir, root, plan.pkg.abs, summary.startedAt);
    if (!("files" in r)) return { note: r.note };
    const facts = await gitFacts(root);
    const provider = r.files[0]?.provider ?? (plan.pkg.runner === "bun" ? "lcov" : "v8");
    const snapshot = saveCoverage(ctx.dataDir, root, { run: summary.id, root, package: plan.pkg.dir, at: Date.now(), scope: coverageScope(plan, asked), runner: plan.pkg.runner, provider, ...(facts ? { git: facts } : {}) }, r.files, r.texts);
    return { snapshot };
  };
}

/** A snapshot id the page sent: the right shape AND one of this root's (A15 rule 7: never joined into a path from the request). */
function snapshotOk(root: string, v: unknown, ctx: TestsContext): v is string {
  return typeof v === "string" && SNAPSHOT_ID.test(v) && listCoverage(ctx.dataDir, root).some((x) => x.id === v);
}
const BAD_SNAPSHOT = "Not a coverage run of this project";

function coverageGet(sub: string, root: string, params: URLSearchParams, ctx: TestsContext): Answer {
  const snap = params.get("snapshot");
  if (snap !== null && !snapshotOk(root, snap, ctx)) return fail(400, BAD_SNAPSHOT);
  if (sub === "/coverage/snapshots") return { status: 200, body: listCoverage(ctx.dataDir, root) };
  if (sub === "/coverage/summary") {
    if (snap === null) return fail(400, "snapshot is required");
    return { status: 200, body: coverageSummary(ctx.dataDir, root, snap) };
  }
  const file = params.get("file");
  if (!relPathOk(root, file)) return fail(400, appSent("file", "a relative path inside the project"));
  const fc = fileCoverage(ctx.dataDir, root, file, snap ?? undefined);
  return fc ? { status: 200, body: fc } : fail(404, "No coverage for this file in that run");
}

function coveragePost(sub: string, root: string, body: Record<string, unknown>, ctx: TestsContext): Answer {
  if (sub === "/coverage/files") {
    const files = body.files;
    if (!Array.isArray(files) || files.length > MAX_SCOPE) return fail(400, appSent(`files`, `a list of at most ${MAX_SCOPE}`));
    if (!files.every((f) => relPathOk(root, f))) return fail(400, appSent("files", "relative paths inside the project"));
    if (body.snapshot !== undefined && !snapshotOk(root, body.snapshot, ctx)) return fail(400, BAD_SNAPSHOT);
    if (body.raw !== undefined && typeof body.raw !== "boolean") return fail(400, appSent("raw", "true or false"));
    const out = (files as string[]).flatMap((f) => fileCoverage(ctx.dataDir, root, f, body.snapshot as string | undefined, body.raw === true) ?? []);
    return { status: 200, body: out };
  }
  if (sub === "/coverage/pin") {
    if (!snapshotOk(root, body.snapshot, ctx)) return fail(400, BAD_SNAPSHOT);
    const name = body.name;
    // oxlint-disable-next-line no-control-regex -- refusing control characters
    if (name !== null && (typeof name !== "string" || !name.trim() || name.length > 40 || /[\x00-\x1f\x7f]/.test(name))) return fail(400, youGave("The name", "1 to 40 characters, no control characters, or null"));
    const r = pinCoverage(ctx.dataDir, root, body.snapshot, name === null ? null : (name as string).trim());
    return "error" in r ? fail(400, r.error) : { status: 200, body: r };
  }
  // /coverage/delete
  if (body.snapshot !== "all" && !snapshotOk(root, body.snapshot, ctx)) return fail(400, BAD_SNAPSHOT);
  deleteCoverage(ctx.dataDir, root, body.snapshot as string);
  return { status: 200, body: { ok: true } };
}

/** /api/tests/events: the run to follow, or the answer to send instead (an unknown run: `{type:"missing"}` as NDJSON). */
export function testsEvents(params: URLSearchParams, ctx: TestsContext): { id: string; from: number } | { missing: true } {
  const id = params.get("id") ?? "";
  const run = getRun(id);
  if (!run || !ctx.knownRoot(run.root)) return { missing: true };
  return { id, from: Math.max(0, Number(params.get("from") ?? 0) || 0) };
}

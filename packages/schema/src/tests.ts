import type { CoverageSnapshotInfo, CoverageSummary } from "./coverage.ts";
import type { PackageManager } from "./index.ts";

/*
 * Tests: running a project's tests from the app (the Tests workspace, the test bar in Code, the run
 * markers). Shared by the scanner (detection, discovery, runs: packages/scanner/src/tests*.ts), both
 * servers (the /api/tests routes) and the viewer (lib/tests.ts). Paths are project-relative with `/`.
 * Coverage (stage 2) adds its own types in `./coverage`; the fields here that name it are optional.
 */

export type TestRunnerId = "vitest" | "jest" | "bun" | "node" | "playwright" | "cypress" | "fake";
/** End-to-end runners: listed (an entry of their own beside a package's unit runner, same `dir`), not run. */
export const isE2eRunner = (r: TestRunnerId) => r === "playwright" || r === "cypress";

/** A package that has tests: its folder (relative to the project, "" = the root) and how they run. */
export interface TestPackage {
  dir: string;
  name?: string;
  runner: TestRunnerId;
  version?: string;
  /** Why we think so, shown in the Setup popover: "vitest.config.ts", "devDependencies.vitest", "scripts.test: vitest run". */
  evidence: string[];
  /** Relative path (to the package) carried to --config. */
  config?: string;
  /** Script arguments we saw and do not use (the Setup popover lists them). */
  notCarried?: string[];
  state: "ready" | "notInstalled" | "unsupported";
  /** One sentence for notInstalled / unsupported. */
  why?: string;
  can: {
    run: boolean;
    debug: boolean;
    coverage: boolean;
    branches: boolean;
    live: boolean;
    /** Playwright: its projects (the Browsers picker) and whether each one's browser is installed. */
    browsers?: { name: string; installed: boolean }[];
    /** Which inspector protocol Debug speaks: Node's CDP (default) or bun's WebKit dialect (experimental). */
    debugKind?: "cdp" | "webkit";
  };
  /** Why Debug is off / experimental, and the command to debug it elsewhere (Copy command). */
  debugNote?: { why: string; command?: string };
  /** Playwright: browsers to install before it can run (never installed by the app). */
  installHint?: InstallHint;
  /** vitest only: the coverage provider package (stage 2 uses it); `install` = the exact command to copy. */
  coverageProvider?: { name: string; installed: boolean; install?: string };
  manager: PackageManager;
}

/** A describe or a test, from the static parse and / or a run. */
export interface TestNode {
  /** `${file}::${titles.join("\u0000")}` (+ `\u0000#2` for a repeated title). Never built from " > ": a title may hold it (A26). */
  id: string;
  kind: "suite" | "test";
  title: string;
  titles: string[];
  line?: number;
  /** The last line of its call (the callback's closing line): the caret inside it means this test (F6 keys). */
  endLine?: number;
  /** As written. */
  mode?: "skip" | "todo" | "only";
  /** it.each / a title built at run time. */
  template?: true;
  /** "run": only a run reported it. */
  found: "static" | "run";
  children?: TestNode[];
}

export interface TestFile {
  file: string;
  /** Its package's dir. */
  package: string;
  /** It belongs to the package's end-to-end entry (Playwright / Cypress), not its unit runner. */
  e2e?: true;
  /** Tests in it (a template counts once). */
  tests: number;
  nodes: TestNode[];
  parseError?: string;
  /** Project files it imports with a relative specifier (F2): what import links come from. */
  sources: string[];
  /** When it was last written (D13: results older than this are "Edited since this run"). */
  mtimeMs?: number;
}

export type TestStatus = "passed" | "failed" | "skipped" | "todo";
/** One stack frame; `own`: inside the project, not node_modules. */
export interface TestFrame {
  file: string;
  line: number;
  col?: number;
  fn?: string;
  own: boolean;
}
export interface TestError {
  message: string;
  expected?: string;
  actual?: string;
  diff?: string;
  frames: TestFrame[];
  stack?: string;
}
export interface TestResult {
  id: string;
  file: string;
  titles: string[];
  status: TestStatus;
  durationMs?: number;
  line?: number;
  errors?: TestError[];
  /** Playwright: failed, then passed on a retry. */
  flaky?: true;
  attachments?: TestAttachment[];
  run: string;
  at: number;
}
/** A command the user may run themselves (copied, or prefilled in the terminal; never run by the app). */
export interface InstallHint {
  command: string;
  why: string;
}
/** A file a test left behind (Playwright: screenshot, trace, video), absolute or project-relative. */
export interface TestAttachment {
  kind: "image" | "trace" | "video" | "file";
  path: string;
  name: string;
}
export interface TestFileResult {
  file: string;
  status: "passed" | "failed" | "skipped";
  durationMs?: number;
  errors?: TestError[];
  run: string;
  at: number;
}
/** What a run covers: a package, some of its files, some tests (TestNode ids), or its failed ones. */
export interface TestScope {
  package: string;
  files?: string[];
  tests?: string[];
  failed?: true;
  /** The folder's end-to-end entry (Playwright) instead of its unit runner. */
  e2e?: true;
  /** Playwright: the projects (browsers) to run; none = the entry's default. */
  projects?: string[];
}
export type TestRunMode = "run" | "debug" | "coverage";
/** POST /api/tests/run-changed's answer (F17): the run, the other packages the changes touch, the changed source files no test is linked to. */
export interface ChangedRunAnswer extends TestRunSummary {
  more?: string[];
  unlinked?: string[];
}
export interface TestCounts {
  passed: number;
  failed: number;
  skipped: number;
  todo: number;
  total: number;
}
export interface TestRunSummary {
  id: string;
  root: string;
  package: string;
  runner: TestRunnerId;
  mode: TestRunMode;
  /** "price.test.ts", "All tests in shop", "3 failed tests". */
  label: string;
  status: "running" | "passed" | "failed" | "stopped" | "crashed";
  counts: TestCounts;
  /** Test files in the scope (what "Running… 3 of 7" and the bar's running state read). */
  files: string[];
  startedAt: number;
  endedAt: number | null;
  exitCode: number | null;
  signal?: string;
  /** The argv as one display line, read-only. */
  command: string;
  inspectors?: string[];
  /** Playwright said its browser is missing: the command to install it (shown, never run). */
  installHint?: InstallHint;
  /** "No test matched: refresh the tests", "fake runner: out of memory", "Breakpoints may be missed on this Node version". */
  note?: string;
  /** The coverage snapshot this run produced (stage 2). */
  coverage?: string;
  /** Started by watch mode (a save), not by the user (spec test-watch F4). */
  trigger?: "watch";
  /** Older results this run made stale (a file it ran whole no longer reports them): dropped from the results. */
  pruned?: string[];
}
/** GET /api/tests/watch's NDJSON lines (watch mode, spec test-watch F1). */
export type TestsWatchEvent = { type: "watching"; path: string } | { type: "changed"; files: string[] } | { type: "ping" } | { type: "error"; message: string };
export type TestRunEvent =
  | { type: "out"; seq: number; text: string; stream: "stdout" | "stderr" }
  | { type: "file"; seq: number; file: string; state: "running" | "done"; result?: TestFileResult }
  | { type: "test"; seq: number; result: TestResult }
  | { type: "coverage"; seq: number; snapshot: CoverageSnapshotInfo }
  | { type: "exit"; seq: number; run: TestRunSummary };

export interface TestLink {
  test: string;
  by: "name" | "import";
}
export interface TestsInfo {
  root: string;
  packages: TestPackage[];
  files: TestFile[];
  /** Source file → its test files, by-name first. */
  links: Record<string, TestLink[]>;
  truncated?: true;
  /** PERVIDERE_FAKE_TESTS=1: the Tests workspace shows a "Test runner: fake" banner. */
  fake?: true;
}
export interface TestsState {
  runs: TestRunSummary[];
  results: TestResult[];
  fileResults: TestFileResult[];
  /** The newest coverage snapshot of each package (stage 2), with its per-file rows. */
  coverage?: CoverageSummary[];
}

/** A test file by name: `*.test.*`, `*.spec.*`, or a script inside a `__tests__` folder. */
export const TEST_FILE = /(?:^|\/)(?:[^/]+\.(?:test|spec)\.[cm]?[jt]sx?|__tests__\/(?:.+\/)?[^/]+\.[cm]?[jt]sx?)$/;
export const isTestFile = (path: string) => TEST_FILE.test(path);

/** A TestNode id from its file and titles (A26: joined by \u0000, never " > "). */
export const testId = (file: string, titles: readonly string[]) => `${file}::${titles.join("\u0000")}`;

/** A template title as a regex (placeholders `%s %d %i %f %j %o %# %%`, `$name` and `${expr}` → `.*`). */
export function templateRe(title: string): string {
  return title
    .split(/(%[sdifjo#%]|\$\{[^}]*\}|\$[\w.]+)/)
    .map((part, i) => (i % 2 ? ".*" : part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
    .join("");
}

/** One title of a node's path: a template's placeholders match any text (`templateRe`), a plain title only itself. */
export interface PathTitle {
  title: string;
  template?: boolean;
}
const reCache = new Map<string, RegExp>();
/** `t` matches a title a runner reported (a template matches each of its expanded names). */
export function titleMatches(t: PathTitle, actual: string): boolean {
  if (t.title === actual) return true;
  if (!t.template) return false;
  let re = reCache.get(t.title);
  if (!re) {
    if (reCache.size > 2000) reCache.clear();
    re = new RegExp(`^${templateRe(t.title)}$`, "s");
    reCache.set(t.title, re);
  }
  return re.test(actual);
}
/**
 * A node's whole path against a result's titles (B2: `describe.each` puts the template in any
 * level): a test matches the same number of titles, a suite every test below it (a strict prefix).
 */
export function pathMatches(path: readonly PathTitle[], titles: readonly string[], suite = false): boolean {
  if (suite ? titles.length <= path.length : titles.length !== path.length) return false;
  return path.every((t, i) => titleMatches(t, titles[i]!));
}

/**
 * Results merged into the static tree (F2): a result matching a static node updates it; one matching
 * a template becomes its child (`found: "run"`): an `it.each` case under its template test, a
 * `describe.each` case's test under the static test it expands (titled from the first expanded
 * level: "case 1 › works"); anything else is added under its suite. Returns a new tree.
 */
export function mergeResults(file: string, nodes: readonly TestNode[], results: readonly Pick<TestResult, "titles" | "id">[]): TestNode[] {
  const clone = (n: TestNode): TestNode => ({ ...n, ...(n.children ? { children: n.children.map(clone) } : {}) });
  const tree = nodes.map(clone);
  const byId = new Map<string, TestNode>();
  const walk = (list: TestNode[]) => list.forEach((n) => (byId.set(n.id, n), n.children && walk(n.children)));
  walk(tree);
  const statics = (list: readonly TestNode[]) => list.filter((n) => n.found === "static");
  // the static node at the end of `titles` (template-aware at every level), exact titles first
  const find = (list: readonly TestNode[], titles: readonly string[], depth = 0): TestNode | undefined => {
    const here = statics(list).filter((n) => titleMatches(n, titles[depth]!)).sort((a, b) => Number(b.title === titles[depth]) - Number(a.title === titles[depth]));
    for (const n of here) {
      if (depth === titles.length - 1) return n;
      const deeper = n.children && find(n.children, titles, depth + 1);
      if (deeper) return deeper;
    }
    return undefined;
  };
  for (const r of results) {
    if (byId.has(testId(file, r.titles)) || byId.has(r.id)) continue;
    const node: TestNode = { id: testId(file, r.titles), kind: "test", title: r.titles.at(-1)!, titles: [...r.titles], found: "run" };
    const whole = find(tree, r.titles);
    if (whole && whole.kind === "test") {
      // its titles from the first level that differs from the static ones
      const first = whole.titles.findIndex((t, i) => t !== r.titles[i]);
      node.title = r.titles.slice(Math.max(0, first)).join(" › ");
      (whole.children ??= []).push(node);
    } else {
      const parentTitles = r.titles.slice(0, -1);
      const parent = parentTitles.length ? find(tree, parentTitles) : undefined;
      (parent ? (parent.children ??= []) : tree).push(node);
    }
    byId.set(node.id, node);
  }
  return tree;
}

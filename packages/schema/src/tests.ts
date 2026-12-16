import type { PackageManager } from "./index.ts";

/*
 * Tests: running a project's tests from the app (the Tests workspace, the test bar in Code, the run
 * markers). Shared by the scanner (detection, discovery, runs: packages/scanner/src/tests*.ts), both
 * servers (the /api/tests routes) and the viewer (lib/tests.ts). Paths are project-relative with `/`.
 * Coverage (stage 2) adds its own types in `./coverage`; the fields here that name it are optional.
 */

export type TestRunnerId = "vitest" | "jest" | "bun" | "node" | "playwright" | "cypress" | "fake";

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
  can: { run: boolean; debug: boolean; coverage: boolean; branches: boolean; live: boolean };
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
  /** Tests in it (a template counts once). */
  tests: number;
  nodes: TestNode[];
  parseError?: string;
  /** Project files it imports with a relative specifier (F2): what import links come from. */
  sources: string[];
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
  run: string;
  at: number;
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
}
export type TestRunMode = "run" | "debug" | "coverage";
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
  /** "No test matched: refresh the tests", "fake runner: out of memory", "Breakpoints may be missed on this Node version". */
  note?: string;
  /** The coverage snapshot this run produced (stage 2). */
  coverage?: string;
}
export type TestRunEvent =
  | { type: "out"; seq: number; text: string; stream: "stdout" | "stderr" }
  | { type: "file"; seq: number; file: string; state: "running" | "done"; result?: TestFileResult }
  | { type: "test"; seq: number; result: TestResult }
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
  /** RAE_FAKE_TESTS=1: the Tests workspace shows a "Test runner: fake" banner. */
  fake?: true;
}
export interface TestsState {
  runs: TestRunSummary[];
  results: TestResult[];
  fileResults: TestFileResult[];
}

/** A test file by name: `*.test.*`, `*.spec.*`, or a script inside a `__tests__` folder. */
export const TEST_FILE = /(?:^|\/)(?:[^/]+\.(?:test|spec)\.[cm]?[jt]sx?|__tests__\/(?:.+\/)?[^/]+\.[cm]?[jt]sx?)$/;
export const isTestFile = (path: string) => TEST_FILE.test(path);

/** A TestNode id from its file and titles (A26: joined by \u0000, never " > "). */
export const testId = (file: string, titles: readonly string[]) => `${file}::${titles.join("\u0000")}`;

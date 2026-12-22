import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/*
 * The fake test runner (F0): behind PERVIDERE_FAKE_TESTS=1 (exactly "1", the fakeAgent.ts rule), a package
 * holding a `pv-fake.json` is runner `fake`. It is a real child process (`node pv-fake-runner.mjs
 * --plan=<run>/plan.json`) started through the same spawn, stop, output, inspector and progress-file
 * code as vitest; it runs no project test code. It walks the plan (the in-scope tests discovery found)
 * and appends one line per test to PERVIDERE_TESTS_PROGRESS in the vitest reporter's format
 * (testsReporters.ts), driven by markers in each test's title:
 *   (none) passed 2 ms · [fail] failed with an expected / actual · [slow:N] N ms · [stderr] a stderr line
 *   [crash] "fake runner: out of memory" + exit 7 at once · [dynamic:N] N cases named as vitest names
 *   `.each` cases (%i %d %s → 1…N), in a test's title or a suite's (describe.each: every test under it
 *   runs once per case, a case's tests before the next case's) · [cov:NAME] coverage fragment NAME when it runs · it.skip / it.todo
 *   skipped / todo · a `*.broken.test.*` file: a file-level SyntaxError.
 * Debug: under NODE_OPTIONS=--inspect-wait Node prints the real inspector lines and waits; at the end
 * the real "Waiting for the debugger to disconnect..." (A1 is exercised for real). `debugEntry` names
 * a plain .mjs of the package the fake imports and calls once per test (a breakpoint there pauses).
 */

export const fakeTestsOn = (env: Record<string, string | undefined> = process.env) => env.PERVIDERE_FAKE_TESTS === "1";

/** A package's `pv-fake.json`, when the flag is on and it parses. */
export interface FakeConfig {
  coverage?: string;
  debugEntry?: string;
  /** F0: play that runner's shape (Node's junit, Playwright's reporter events, bun's inspector banner + WebKit dialect). */
  runner?: "node" | "playwright" | "bun";
}
export function fakeConfig(pkgDir: string, env: Record<string, string | undefined> = process.env): FakeConfig | undefined {
  if (!fakeTestsOn(env)) return undefined;
  const file = join(pkgDir, "pv-fake.json");
  if (!existsSync(file)) return undefined;
  try {
    const v = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    const runner = v.runner === "node" || v.runner === "playwright" || v.runner === "bun" ? v.runner : undefined;
    return { ...(typeof v.coverage === "string" ? { coverage: v.coverage } : {}), ...(typeof v.debugEntry === "string" ? { debugEntry: v.debugEntry } : {}), ...(runner ? { runner } : {}) };
  } catch {
    return {};
  }
}

/** One test of the plan (a leaf: a test or a template), in tree order. */
export interface FakePlanTest {
  file: string;
  titles: string[];
  line?: number;
  mode?: "skip" | "todo" | "only";
}
export interface FakePlan {
  /** Test files in scope, absolute, in order. */
  files: string[];
  tests: FakePlanTest[];
  /** Absolute: a plain JS file the fake imports and calls per test (debug pauses there). */
  debugEntry?: string;
  /** A coverage run: what the package's pv-fake.json says, resolved. */
  coverage?: { kind: "json" | "missing" | "lcov"; source?: string; pkgDir: string; dir?: string };
  /** Unit tests only (F0 AC 7): the env's keys on stdout. */
  printEnv?: true;
}

/** The fake runner's source (written into the run folder as pv-fake-runner.mjs). Node only, no imports from the project. */
export const FAKE_RUNNER_SOURCE = String.raw`
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { relative } from "node:path";
const planArg = process.argv.find((a) => a.startsWith("--plan="));
const plan = JSON.parse(readFileSync(planArg.slice(7), "utf8"));
const out = process.env.PERVIDERE_TESTS_PROGRESS;
// F0: playing a runner (--as=node | playwright | bun), with that runner's real argv after "--"
const as = (process.argv.find((a) => a.startsWith("--as=")) ?? "").slice(5);
const real = process.argv.includes("--") ? process.argv.slice(process.argv.indexOf("--") + 1) : [];
const realOpt = (name) => real.filter((a) => a.startsWith(name + "=")).map((a) => a.slice(name.length + 1));
if (as) console.log("fake " + as + ": " + real.filter((a) => /^--(test-name-pattern|grep|project|workers|inspect-wait|test-isolation|experimental-test-isolation)/.test(a)).join(" "));
const junit = [];
const w = (o) => {
  if (as === "node" || as === "bun") { if (o.t === "case") junit.push(o); return; }
  if (as === "playwright" && o.t === "case") {
    const name = o.titles[o.titles.length - 1];
    if (name.includes("[flaky]")) { o.state = "passed"; o.flaky = true; o.retry = 1; }
    if (name.includes("[skip]")) { o.state = "skipped"; o.errors = []; }
    if (o.state === "failed") o.errors = o.errors.map((e) => ({ ...e, message: "Error: expect(locator).toHaveText(expected) failed", snippet: "> 12 |   await expect(page.getByRole('heading')).toHaveText('Shop');\n     |                                           ^" }));
  }
  if (out) appendFileSync(out, JSON.stringify(o) + "\n");
};
const xml = (v) => String(v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;").replace(/\n/g, "&#10;");
// Node's junit, its exact shape (spec F0.1): no file / line, classname="test", a testsuite per describe
function writeJunit(dest) {
  const root = { suites: new Map(), cases: [] };
  for (const c of junit) {
    let at = root;
    for (const t of c.titles.slice(0, -1)) { if (!at.suites.has(t)) at.suites.set(t, { suites: new Map(), cases: [] }); at = at.suites.get(t); }
    at.cases.push(c);
  }
  const lines = ['<?xml version="1.0" encoding="utf-8"?>', "<testsuites>"];
  const emit = (node, depth) => {
    const pad = "\t".repeat(depth);
    for (const c of node.cases) {
      const name = xml(c.titles[c.titles.length - 1]);
      if (c.state === "failed") {
        const msg = xml(c.errors[0]?.message ?? "failed");
        lines.push(pad + '<testcase name="' + name + '" time="0.002" classname="test" failure="' + msg + '">');
        lines.push(pad + '\t<failure type="testCodeFailure" message="' + msg + '">');
        lines.push("Error [ERR_TEST_FAILURE]: " + xml(c.errors[0]?.message ?? "failed"));
        lines.push("    at TestContext.&lt;anonymous> (file://" + xml(c.file) + ":" + ((c.line ?? 1) + 1) + ":5)");
        lines.push("    at Test.runInAsyncScope (node:async_hooks:214:14)");
        lines.push(pad + "\t</failure>");
        lines.push(pad + "</testcase>");
      } else if (c.state === "skipped" || c.state === "todo") {
        lines.push(pad + '<testcase name="' + name + '" time="0.000" classname="test">');
        lines.push(pad + '\t<skipped type="' + (c.state === "todo" ? "todo" : "skipped") + '" message="true"/>');
        lines.push(pad + "</testcase>");
      } else lines.push(pad + '<testcase name="' + name + '" time="0.002" classname="test"/>');
    }
    for (const [title, child] of node.suites) {
      lines.push(pad + '<testsuite name="' + xml(title) + '" time="0.004" disabled="0" errors="0" tests="' + child.cases.length + '" failures="0" skipped="0" hostname="fake">');
      emit(child, depth + 1);
      lines.push(pad + "</testsuite>");
    }
  };
  emit(root, 1);
  lines.push("\t<!-- tests " + junit.length + " -->", "</testsuites>");
  writeFileSync(dest, lines.join("\n") + "\n");
}
if (as === "playwright" && plan.tests.some((t) => t.titles.some((x) => x.includes("[nobrowser]")))) {
  process.stderr.write("Error: browserType.launch: Executable doesn't exist at /home/u/.cache/ms-playwright/chromium_headless_shell-1243/chrome-linux/headless_shell\n" +
    "╔═════════════════════════════════════════════════════════════════════════╗\n" +
    "║ Looks like Playwright Test or Playwright was just installed or updated. ║\n" +
    "║ Please run the following command to download new browsers:              ║\n" +
    "║                                                                         ║\n" +
    "║     npx playwright install chromium                                     ║\n" +
    "╚═════════════════════════════════════════════════════════════════════════╝\n");
  process.exit(1);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
if (plan.printEnv) console.log("ENV " + Object.keys(process.env).sort().join(","));
const touch = plan.debugEntry ? (await import(pathToFileURL(plan.debugEntry).href)).default : undefined;
let passed = 0, failed = 0, skipped = 0, todo = 0;
const ran = [];
function writeCoverage() {
  if (!plan.coverage) return;
  const c = plan.coverage;
  const dirArg = process.argv.find((a) => a.startsWith("--coverage-dir="));
  if (dirArg) c.dir = dirArg.slice("--coverage-dir=".length);
  if (c.kind === "missing") {
    console.log(" MISSING DEPENDENCY  Cannot find dependency '@vitest/coverage-v8'");
    process.exit(1);
  }
  mkdirSync(c.dir, { recursive: true });
  if (c.kind === "lcov") {
    writeFileSync(c.dir + "/lcov.info", readFileSync(c.source, "utf8"));
  } else {
    const src = JSON.parse(readFileSync(c.source, "utf8"));
    const wanted = new Set();
    for (const f of plan.files) for (const p of src.by?.[relative(c.pkgDir, f)] ?? []) wanted.add(p);
    const outJson = {};
    for (const p of wanted) {
      const o = JSON.parse(JSON.stringify(src.files[p]));
      for (const name of ran) {
        const fr = src.fragments?.[name]?.[p];
        if (!fr) continue;
        for (const [k, n] of Object.entries(fr.s ?? {})) o.s[k] += n;
        for (const [k, n] of Object.entries(fr.f ?? {})) o.f[k] += n;
        for (const [k, arr] of Object.entries(fr.b ?? {})) arr.forEach((n, i) => (o.b[k][i] += n));
      }
      o.path = c.pkgDir + "/" + p;
      // vitest's v8 provider marks its objects with meta (the fixture's were dropped): the parser reads it as v8
      if (!o.meta && src.provider !== "istanbul") o.meta = {};
      outJson[o.path] = o;
    }
    writeFileSync(c.dir + "/coverage-final.json", JSON.stringify(outJson));
  }
}

for (const file of plan.files) {
  w({ t: "module-start", file });
  if (/\.broken\.(test|spec)\.[cm]?[jt]sx?$/.test(file)) {
    w({ t: "module-end", file, state: "failed", cases: 0, failedCases: 0, errors: [{ message: "SyntaxError: Unexpected token (3:7)", stacks: [{ file, line: 3, column: 7 }] }] });
    console.log("FAIL " + file + " SyntaxError: Unexpected token (3:7)");
    failed++;
    continue;
  }
  let fileFailed = false;
  // [dynamic:N] at any level (it.each, describe.each) expands to N names (%i %d %s → 1…N), in vitest's
  // order: a suite case runs all its tests before the next case (order vector per level: where the
  // static prefix first appears in the plan, then the case number)
  const mine = plan.tests.filter((x) => x.file === file);
  const firstAt = new Map();
  mine.forEach((t, p) => t.titles.forEach((_, i) => { const k = t.titles.slice(0, i + 1).join("\u0000"); if (!firstAt.has(k)) firstAt.set(k, p); }));
  const entries = [];
  for (const t of mine) {
    let combos = [{ titles: [], order: [] }];
    t.titles.forEach((title, i) => {
      const dyn = /\[dynamic:(\d+)\]/.exec(title);
      const names = dyn ? Array.from({ length: Number(dyn[1]) }, (_, n) => title.replace(/%[ids]/g, String(n + 1))) : [title];
      const at = firstAt.get(t.titles.slice(0, i + 1).join("\u0000"));
      combos = combos.flatMap((c) => names.map((name, n) => ({ titles: [...c.titles, name], order: [...c.order, at, n] })));
    });
    for (const c of combos) entries.push({ t, titles: c.titles, order: c.order });
  }
  const cmp = (a, b) => { for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i] - b[i]; return a.length - b.length; };
  entries.sort((a, b) => cmp(a.order, b.order));
  for (const { t, titles } of entries) {
    const name = titles[titles.length - 1];
    const full = titles.join(" > ");
    const base = { t: "case", file, titles, fullName: full, line: t.line, col: 3 };
    if (t.mode === "skip" || t.mode === "todo") {
      w({ ...base, state: t.mode === "todo" ? "todo" : "skipped", ms: 0, errors: [] });
      if (t.mode === "todo") todo++; else skipped++;
      console.log("↓ " + full + (t.mode === "todo" ? " [todo]" : " [skipped]"));
      continue;
    }
    if (name.includes("[crash]")) {
      process.stderr.write("fake runner: out of memory\n");
      // as vitest with reportOnFailure: what ran so far is still reported
      if (plan.coverage?.kind !== "missing") writeCoverage();
      process.exit(7);
    }
    const slow = /\[slow:(\d+)\]/.exec(name);
    const ms = slow ? Number(slow[1]) : 2;
    if (touch) touch(name);
    await sleep(ms);
    if (name.includes("[stderr]")) process.stderr.write("warn: from " + name + "\n");
    const cov = /\[cov:([\w-]+)\]/.exec(name);
    if (cov) ran.push(cov[1]);
    if (name.includes("[fail]")) {
      failed++;
      fileFailed = true;
      w({ ...base, state: "failed", ms, errors: [{ message: "expected { a: 25 } to deeply equal { a: 99 }", expected: '{\n  "a": 99,\n}', actual: '{\n  "a": 25,\n}', stacks: [{ file, line: (t.line ?? 1) + 1, column: 5, method: name }, { file: process.cwd() + "/node_modules/fake/run.js", line: 10, column: 3 }] }] });
      console.log("✗ " + full + " " + ms + "ms");
    } else {
      passed++;
      w({ ...base, state: "passed", ms, errors: [] });
      console.log("✓ " + full + " " + ms + "ms");
    }
  }
  w({ t: "module-end", file, state: fileFailed ? "failed" : "passed", cases: 1, failedCases: fileFailed ? 1 : 0, errors: [] });
}
if (as === "node") {
  writeJunit(realOpt("--test-reporter-destination")[0]);
  const lcov = realOpt("--test-reporter-destination")[1];
  if (lcov && plan.coverage?.kind === "lcov") { mkdirSync(lcov.replace(/\/[^/]*$/, ""), { recursive: true }); writeFileSync(lcov, readFileSync(plan.coverage.source, "utf8")); }
} else writeCoverage();
console.log("Tests " + passed + " passed | " + failed + " failed" + (skipped ? " | " + skipped + " skipped" : "") + (todo ? " | " + todo + " todo" : ""));
process.exitCode = failed ? 1 : 0;
`;

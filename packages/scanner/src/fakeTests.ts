import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/*
 * The fake test runner (F0): behind RAE_FAKE_TESTS=1 (exactly "1", the fakeAgent.ts rule), a package
 * holding a `rae-fake.json` is runner `fake`. It is a real child process (`node rae-fake-runner.mjs
 * --plan=<run>/plan.json`) started through the same spawn, stop, output, inspector and progress-file
 * code as vitest; it runs no project test code. It walks the plan (the in-scope tests discovery found)
 * and appends one line per test to RAE_TESTS_PROGRESS in the vitest reporter's format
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

export const fakeTestsOn = (env: Record<string, string | undefined> = process.env) => env.RAE_FAKE_TESTS === "1";

/** A package's `rae-fake.json`, when the flag is on and it parses. */
export interface FakeConfig {
  coverage?: string;
  debugEntry?: string;
}
export function fakeConfig(pkgDir: string, env: Record<string, string | undefined> = process.env): FakeConfig | undefined {
  if (!fakeTestsOn(env)) return undefined;
  const file = join(pkgDir, "rae-fake.json");
  if (!existsSync(file)) return undefined;
  try {
    const v = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    return { ...(typeof v.coverage === "string" ? { coverage: v.coverage } : {}), ...(typeof v.debugEntry === "string" ? { debugEntry: v.debugEntry } : {}) };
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
  /** A coverage run: what the package's rae-fake.json says, resolved. */
  coverage?: { kind: "json" | "missing" | "lcov"; source?: string; pkgDir: string; dir?: string };
  /** Unit tests only (F0 AC 7): the env's keys on stdout. */
  printEnv?: true;
}

/** The fake runner's source (written into the run folder as rae-fake-runner.mjs). Node only, no imports from the project. */
export const FAKE_RUNNER_SOURCE = String.raw`
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { relative } from "node:path";
const planArg = process.argv.find((a) => a.startsWith("--plan="));
const plan = JSON.parse(readFileSync(planArg.slice(7), "utf8"));
const out = process.env.RAE_TESTS_PROGRESS;
const w = (o) => out && appendFileSync(out, JSON.stringify(o) + "\n");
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
writeCoverage();
console.log("Tests " + passed + " passed | " + failed + " failed" + (skipped ? " | " + skipped + " skipped" : "") + (todo ? " | " + todo + " todo" : ""));
process.exitCode = failed ? 1 : 0;
`;

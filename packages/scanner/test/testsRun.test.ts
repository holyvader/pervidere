import { afterAll, describe, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { testId } from "@pervidere/schema/tests";
import { buildArgv, childEnv, crashLine, debugEnv, endingOf, type EndingInput, inScope, missingBrowsers, MISSING_PROVIDER, namePattern, nodeNamePattern, nodeScriptArgs, PATTERN_MAX, playwrightGrep, staleResults, stderrLine, sweepOld, tailer, titlePattern } from "../src/testsRun.ts";
import { bunFileErrors, nodeFileErrors, parseJest, parseJunit, parseNodeJunit, parseReporterLine, placeNodeCases } from "../src/testsReporters.ts";
import { inspectorScan, INSPECTOR_ENDING } from "../src/scripts.ts";

/* F3 / F7: the run engine's pure parts and the result parsers (recorded real runner output). */
const tmp = mkdtempSync(join(tmpdir(), "pv-testsrun-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe("name filters (AC3)", () => {
  test("anchored, joined so vitest's ' > ' and jest / bun's space both match; a suite matches what starts with it", () => {
    const p = new RegExp(titlePattern([{ title: "price" }, { title: "vip (nested)" }, { title: "fails [x]" }]));
    expect(p.test("price > vip (nested) > fails [x]")).toBe(true);
    expect(p.test("price vip (nested) fails [x]")).toBe(true);
    expect(p.test("price > vip (nested) > fails [x] 2")).toBe(false);
    const s = new RegExp(titlePattern([{ title: "price" }], true));
    expect(s.test("price > multiplies")).toBe(true);
    expect(s.test("prices > x")).toBe(false);
  });
  test("a template's placeholders match its cases; a plain title's $ and % stay literal", () => {
    const t = new RegExp(titlePattern([{ title: "each %i -> %i", template: true }]));
    expect(t.test("each 1 -> 10")).toBe(true);
    expect(new RegExp(titlePattern([{ title: "top level $weird (chars)" }])).test("top level $weird (chars)")).toBe(true);
  });
  test("several join with |; over the cap there is none (whole files run)", () => {
    expect(namePattern([{ path: [{ title: "a" }] }, { path: [{ title: "b" }] }])).toBe("^a$|^b$");
    expect(namePattern(Array.from({ length: 2000 }, (_, i) => ({ path: [{ title: `test number ${i}` }] })))).toBeUndefined();
    expect(PATTERN_MAX).toBe(8000);
  });
});

describe("argv (no shell, --name=value)", () => {
  const base = { mode: "run" as const, runDir: "/r", files: ["/p/a.test.ts"], cwd: "/p" };
  test("vitest: our reporter beside default, locations, positionals; debug adds one fork, no timeout", () => {
    expect(buildArgv({ ...base, runner: "vitest", entry: "/p/node_modules/vitest/vitest.mjs", pattern: "^a$", config: "/p/v.config.ts" })).toEqual({ exe: "node", args: ["/p/node_modules/vitest/vitest.mjs", "run", "--reporter=default", "--reporter=/r/pv-vitest-reporter.mjs", "--includeTaskLocation", "--config=/p/v.config.ts", "--testNamePattern=^a$", "/p/a.test.ts"] });
    expect(buildArgv({ ...base, runner: "vitest", entry: "v", mode: "debug", all: true }).args.slice(-3)).toEqual(["--no-file-parallelism", "--pool=forks", "--testTimeout=0"]);
  });
  test("jest: JSON to the run folder, by path; debug in band", () => {
    expect(buildArgv({ ...base, runner: "jest", entry: "j" }).args).toEqual(["j", "--json", "--outputFile=/r/result.json", "--testLocationInResults", "--runTestsByPath", "/p/a.test.ts"]);
    expect(buildArgv({ ...base, runner: "jest", entry: "j", mode: "debug", all: true }).args).toContain("--runInBand");
  });
  test("bun: junit to the run folder, ./relative files", () => {
    expect(buildArgv({ ...base, runner: "bun", pattern: "^x$" })).toEqual({ exe: "bun", args: ["test", "--reporter=junit", "--reporter-outfile=/r/result.xml", "--test-name-pattern=^x$", "./a.test.ts"] });
  });
  test("fake: the runner and its plan", () => {
    expect(buildArgv({ ...base, runner: "fake" }).args).toEqual(["/r/pv-fake-runner.mjs", "--plan=/r/plan.json"]);
  });
  test("cypress can't be run", () => {
    expect(() => buildArgv({ ...base, runner: "cypress" })).toThrow();
  });
  test("node --test: junit to the run folder, name pattern, the script's --import, lcov as a second reporter, debug in one process (F1)", () => {
    expect(buildArgv({ ...base, runner: "node", pattern: "^suite A bad two$", scriptArgs: ["--import", "tsx", "test/"] })).toEqual({ exe: "node", args: ["--import=tsx", "--test", "--test-reporter=junit", "--test-reporter-destination=/r/result.xml", "--test-name-pattern=^suite A bad two$", "/p/a.test.ts"] });
    expect(buildArgv({ ...base, runner: "node", all: true, scriptArgs: ["test/"] }).args.at(-1)).toBe("test/");
    expect(buildArgv({ ...base, runner: "node", mode: "coverage" }).args).toContain("--test-reporter-destination=/r/coverage/lcov.info");
    expect(buildArgv({ ...base, runner: "node", mode: "debug", nodeVersion: "22.23.5" }).args.slice(0, 3)).toEqual(["--inspect-wait=127.0.0.1:0", "--experimental-test-isolation=none", "--test"]);
    expect(buildArgv({ ...base, runner: "node", mode: "debug", nodeVersion: "24.1.0" }).args[1]).toBe("--test-isolation=none");
  });
  test("playwright: our reporter, projects, grep, one worker for one test (F2)", () => {
    expect(buildArgv({ ...base, runner: "playwright", entry: "/p/node_modules/playwright/cli.js", projects: ["chromium", "firefox"], pattern: "(?:^| )cart adds$", one: true })).toEqual({ exe: "node", args: ["/p/node_modules/playwright/cli.js", "test", "--reporter=/r/pv-playwright-reporter.cjs", "--project=chromium", "--project=firefox", "--grep=(?:^| )cart adds$", "--workers=1", "/p/a.test.ts"] });
  });
  test("bun debug (F3, experimental): its inspector waits, no orphans, no timeout", () => {
    expect(buildArgv({ ...base, runner: "bun", mode: "debug" }).args.slice(0, 4)).toEqual(["--inspect-wait=127.0.0.1:0", "--no-orphans", "test", "--timeout=0"]);
  });
  test("a fake playing a runner gets that runner's real argv after -- (F0, AC0.1)", () => {
    const a = buildArgv({ ...base, runner: "node", fakeAs: "node", pattern: "^x$" });
    expect(a.args.slice(0, 4)).toEqual(["/r/pv-fake-runner.mjs", "--plan=/r/plan.json", "--as=node", "--"]);
    expect(a.args).toContain("--test-name-pattern=^x$");
  });
  test("name patterns: node joins with a space, playwright greps the tail; specials escaped (AC1.3, AC2.3)", () => {
    expect(nodeNamePattern([{ path: [{ title: "suite A" }, { title: "bad two" }] }])).toBe("^suite A bad two$");
    expect(nodeNamePattern([{ path: [{ title: "suite A" }] , suite: true }])).toBe("^suite A ");
    const g = playwrightGrep([{ path: [{ title: "cart" }, { title: "total (EUR) [x] a.b*c+d?e|f$g^h" }] }])!;
    expect(g).toBe("(?:^| )cart total \\(EUR\\) \\[x\\] a\\.b\\*c\\+d\\?e\\|f\\$g\\^h$");
    expect(new RegExp(g).test("chromium e2e/cart.spec.ts cart total (EUR) [x] a.b*c+d?e|f$g^h")).toBe(true);
    expect(new RegExp(g).test("chromium e2e/cart.spec.ts cart total (EUR) [x] a.b*c+d?e|f$g^h more")).toBe(false);
  });
  test("missing browsers: Playwright's words, the browsers named (AC2.7)", () => {
    expect(missingBrowsers("Error: browserType.launch: Executable doesn't exist at /h/.cache/ms-playwright/firefox-1490/firefox\n║     npx playwright install firefox     ║")).toEqual(["firefox"]);
    expect(missingBrowsers("Looks like Playwright Test or Playwright was just installed or updated.")).toEqual([]);
    expect(missingBrowsers("1 passed")).toBeUndefined();
    // Playwright 1.66.1's real words (a test's error through our reporter, recorded here)
    expect(missingBrowsers("Error: browserType.launch: Executable doesn't exist at /opt/pw-browsers/chromium_headless_shell-1260/chrome-headless-shell-linux64/chrome-headless-shell\n╔════╗\n║ Looks like Playwright Test or Playwright was just installed or updated. ║\n║     npx playwright install     ║")).toEqual(["chromium"]);
  });
});

describe("debug env (F7, A3)", () => {
  test("the user's inspector flags go, ours is added; old Node gets --inspect and a note (AC1)", () => {
    expect(debugEnv("--max-old-space-size=4096 --inspect-brk=9229 --inspect", "22.3.0")).toEqual({ value: "--max-old-space-size=4096 --inspect-wait=127.0.0.1:0" });
    expect(debugEnv(undefined, "20.15.0").value).toBe("--inspect-wait=127.0.0.1:0");
    expect(debugEnv("", "20.10.0")).toEqual({ value: "--inspect=127.0.0.1:0", note: "Breakpoints may be missed on this Node version" });
  });
  test("the child env drops PERVIDERE_*, adds no-colour", () => {
    expect(childEnv({ PERVIDERE_SNAPSHOTS: "x", HOME: "/h", PATH: "/old" }, "/new", { A: "1" })).toEqual({ HOME: "/h", PATH: "/new", NO_COLOR: "1", FORCE_COLOR: "0", CI: "", A: "1" });
  });
});

describe("how a run ends (A11, AC13)", () => {
  const e = (o: Partial<EndingInput>): EndingInput => ({ stopped: false, exitCode: 0, runner: "vitest", results: 3, filesWithoutResult: 0, resultFileMissing: false, bunMatchedNone: false, anyFailed: false, ...o });
  test("in order: stopped, missing provider, nothing matched, crashed, failed, passed", () => {
    expect(endingOf(e({ stopped: true, anyFailed: true }))).toEqual({ status: "stopped" });
    expect(endingOf(e({ provider: "@vitest/coverage-v8", exitCode: 1 }))).toEqual({ status: "failed", note: "@vitest/coverage-v8 isn't installed" });
    expect(endingOf(e({ results: 0 }))).toEqual({ status: "passed", note: "No test matched: refresh the tests" });
    expect(endingOf(e({ results: 0, runner: "bun", exitCode: 1, bunMatchedNone: true }))).toEqual({ status: "passed", note: "No test matched: refresh the tests" });
    expect(endingOf(e({ exitCode: 7, filesWithoutResult: 1, lastStderr: "out of memory" }))).toEqual({ status: "crashed", note: "out of memory" });
    expect(endingOf(e({ exitCode: 1, runner: "jest", resultFileMissing: true }))).toEqual({ status: "crashed" });
    expect(endingOf(e({ exitCode: 1, anyFailed: true }))).toEqual({ status: "failed" });
    expect(endingOf(e({}))).toEqual({ status: "passed" });
  });
  test("a missing browser ends as failed with the install hint only, never crashed (tester issue 1)", () => {
    expect(endingOf(e({ runner: "playwright", exitCode: 1, results: 0, filesWithoutResult: 2, browserMissing: true, lastStderr: "╚═════╝" }))).toEqual({ status: "failed" });
    expect(endingOf(e({ runner: "playwright", exitCode: 1, anyFailed: true, browserMissing: true }))).toEqual({ status: "failed" });
  });
  test("a crash note never holds box-drawing banner text", () => {
    expect(stderrLine("║     npx playwright install chromium     ║\n╚══════════╝\n")).toBe("npx playwright install chromium");
    expect(stderrLine("out of memory\n")).toBe("out of memory");
    expect(stderrLine("╔══╗\n")).toBeUndefined();
  });
  test("a crash note is the last error said, not the lines printed after it", () => {
    expect(crashLine("node:internal/modules/cjs/loader:1386\n  throw err;\n\nError: Cannot find module 'vite'\n    at Module._load (node:internal:1:2)\n\nNode.js v22.1.0\n")).toBe("Error: Cannot find module 'vite'");
    expect(crashLine("fake runner: out of memory\n")).toBe("fake runner: out of memory");
    expect(crashLine("\n")).toBeUndefined();
  });
  test("bun: a file that didn't load fails with its error (its junit leaves it out)", () => {
    const dash = "-------------------------------";
    const text = `\nsrc/a.test.ts:\n\n# Unhandled error between tests\n${dash}\nerror: Cannot find package 'react' from '/p/app/src/a.test.ts'\n${dash}\n\n\nsrc/b.test.ts:\n(pass) fine [0.1ms]\n\nsrc/c.test.ts:\n\n# Unhandled error between tests\n${dash}\n1 | throw new TypeError("no: way");\n          ^\nTypeError: no: way\n      at /p/app/src/c.test.ts:1:7\n${dash}\n\n 1 pass\n 2 fail\nRan 3 tests across 3 files. [9.00ms]\n`;
    const files = bunFileErrors(text, "/p", "/p/app");
    expect(files.map((f) => [f.file, f.status, f.errors.map((e) => e.message)])).toEqual([
      ["/p/app/src/a.test.ts", "failed", ["error: Cannot find package 'react' from '/p/app/src/a.test.ts'"]],
      ["/p/app/src/c.test.ts", "failed", ["TypeError: no: way"]],
    ]);
    expect(files[1]!.errors[0]!.frames).toMatchObject([{ file: "app/src/c.test.ts", line: 1, own: true }]);
    expect(bunFileErrors("src/a.test.ts:\n(fail) x\n", "/p", "/p")).toEqual([]);
  });
  test("node --test: a file that didn't load isn't taken for a test", () => {
    const c = (title: string) => ({ file: "", titles: [title], status: "failed" as const, errors: [] });
    const r = nodeFileErrors([c("src/a.test.mjs"), c("a real test")], ["app/src/a.test.mjs"], "/p", "/p/app");
    expect(r.cases.map((x) => x.titles)).toEqual([["a real test"]]);
    expect(r.files.map((x) => [x.file, x.status])).toEqual([["/p/app/src/a.test.mjs", "failed"]]);
  });
  test("stale results: older ones of a file this run ran whole and reported on (tester issue 5)", () => {
    const r = (file: string, t: string, run: string) => ({ id: `${file}::${t}`, file, titles: [t], status: "passed" as const, run, at: 0 });
    const old = [r("a.test.mjs", "test", "old"), r("a.test.mjs", "ok", "new"), r("b.test.mjs", "x", "old"), r("c.test.mjs", "y", "old")];
    // a ran whole and reported; b ran whole but reported nothing (file-level failure); c only by one test
    expect(staleResults(old, "new", { files: new Set(["a.test.mjs", "b.test.mjs", "c.test.mjs"]), nodes: [{ id: "c.test.mjs::z", kind: "test", path: [{ title: "z" }] }] }, new Set(["a.test.mjs", "c.test.mjs"]))).toEqual(["a.test.mjs::test"]);
  });
  test("vitest's missing-provider line", () => {
    expect(MISSING_PROVIDER.exec(" MISSING DEPENDENCY  Cannot find dependency '@vitest/coverage-v8'")?.[1]).toBe("@vitest/coverage-v8");
  });
});

describe("the progress file tail (A14)", () => {
  test("whole lines only; a partial line waits; past the cap it says so", () => {
    const f = join(tmp, "p.ndjson");
    writeFileSync(f, "");
    const lines: string[] = [];
    const t = tailer(f, (l) => lines.push(l), 100);
    appendFileSync(f, '{"a":1}\n{"b":');
    expect(t.read()).toBe(true);
    expect(lines).toEqual(['{"a":1}']);
    appendFileSync(f, "2}\n");
    t.read();
    expect(lines).toEqual(['{"a":1}', '{"b":2}']);
    appendFileSync(f, "x".repeat(200));
    expect(t.read()).toBe(false);
  });
  test("a missing file is not an error yet", () => {
    expect(tailer(join(tmp, "none"), () => {}).read()).toBe(true);
  });
});

describe("old run folders (A12)", () => {
  test("only pv-tests-* folders older than a day go", () => {
    const d = join(tmp, "sweep");
    mkdirSync(join(d, "pv-tests-old"), { recursive: true });
    mkdirSync(join(d, "pv-tests-new"));
    mkdirSync(join(d, "other-old"));
    const old = new Date(Date.now() - 2 * 86400_000);
    utimesSync(join(d, "pv-tests-old"), old, old);
    utimesSync(join(d, "other-old"), old, old);
    expect(sweepOld(d)).toEqual([join(d, "pv-tests-old")]);
  });
});

describe("the scope guard", () => {
  const f = "a.test.ts";
  test("files; a test; a suite's tests; a template's cases; a file without a selected node runs whole", () => {
    const g = { files: new Set([f, "b.test.ts"]), nodes: [{ id: testId(f, ["s", "x"]), kind: "test" as const, path: [{ title: "s" }, { title: "x" }] }, { id: testId(f, ["t"]), kind: "suite" as const, path: [{ title: "t" }] }, { id: testId(f, ["n %i"]), kind: "test" as const, path: [{ title: "n %i", template: true }] }] };
    expect(inScope(g, f, ["s", "x"])).toBe(true);
    expect(inScope(g, f, ["s", "y"])).toBe(false);
    expect(inScope(g, f, ["t", "deep", "z"])).toBe(true);
    expect(inScope(g, f, ["n 3"])).toBe(true);
    expect(inScope(g, "b.test.ts", ["anything"])).toBe(true);
    expect(inScope(g, "c.test.ts", ["anything"])).toBe(false);
  });
  test("the second of two tests with one title (id …#2) stores its results (code review N3)", () => {
    const g = { files: new Set([f]), nodes: [{ id: `${testId(f, ["dup"])}\u0000#2`, kind: "test" as const, path: [{ title: "dup" }] }] };
    expect(inScope(g, f, ["dup"])).toBe(true);
  });
  test("describe.each: a test or a suite under a template suite matches the expanded names (code review B2)", () => {
    const path = [{ title: "case %i", template: true }, { title: "works" }];
    const test1 = { files: new Set([f]), nodes: [{ id: testId(f, ["case %i", "works"]), kind: "test" as const, path }] };
    expect(inScope(test1, f, ["case 1", "works"])).toBe(true);
    expect(inScope(test1, f, ["case 2", "works"])).toBe(true);
    expect(inScope(test1, f, ["case 1", "other"])).toBe(false);
    expect(inScope(test1, f, ["cases", "works"])).toBe(false);
    const suite = { files: new Set([f]), nodes: [{ id: testId(f, ["case %i"]), kind: "suite" as const, path: path.slice(0, 1) }] };
    expect(inScope(suite, f, ["case 1", "works"])).toBe(true);
    expect(inScope(suite, f, ["case 1"])).toBe(false);
    expect(inScope(suite, f, ["other", "works"])).toBe(false);
  });
});

describe("results from real runners (recorded)", () => {
  const fx = join(import.meta.dir, "fixtures/tests");
  test("jest --json: statuses, the failure's message, expected / received and own frames", () => {
    const json = JSON.parse(readFileSync(join(fx, "jest-result.json"), "utf8"));
    const root = "/tmp/reviewer-scratch/jt";
    const { cases, files } = parseJest(json, root);
    expect(cases.map((c) => `${c.status} ${c.titles.join(" > ")}`)).toEqual(["passed price > multiplies", "failed price > fails on purpose", "skipped price > skipped", "todo price > todo one"]);
    const err = cases[1]!.errors[0]!;
    expect(err.message).toContain("toEqual");
    expect(err.frames[0]).toMatchObject({ file: "src/price.test.js", own: true });
    expect(files).toEqual([]);
  });
  test("bun junit: nested suites become titles, TODO is todo, the failure text decoded", () => {
    const { cases } = parseJunit(readFileSync(join(fx, "bun-junit.xml"), "utf8"), "/p", "/p");
    expect(cases.map((c) => `${c.status} ${c.titles.join(" > ")} @${c.line}`)).toEqual(["passed price > multiplies @4", "failed price > fails on purpose @5", "skipped price > skipped @6", "todo price > todo one @7"]);
    expect(cases[0]!.file).toBe("/p/price.test.ts");
    expect(cases[1]!.errors[0]!.message).toContain('"a": 99');
    expect(cases[1]!.errors[0]!.frames[0]).toMatchObject({ file: "price.test.ts", line: 5, own: true });
  });
  test("reporter lines: a case; a file-level failure (errors with no cases); junk is ignored", () => {
    expect(parseReporterLine('{"t":"case","file":"/p/a.test.ts","titles":["s","x"],"state":"todo","ms":0,"errors":[]}', "/p")).toEqual({ kind: "case", c: { file: "/p/a.test.ts", titles: ["s", "x"], status: "todo", durationMs: 0, errors: [] } });
    const end = parseReporterLine('{"t":"module-end","file":"/p/b.test.ts","state":"failed","cases":0,"failedCases":0,"errors":[{"message":"SyntaxError: x","stack":"at /p/b.test.ts:3:7"}]}', "/p");
    expect(end).toMatchObject({ kind: "end", failed: { status: "failed", errors: [{ message: "SyntaxError: x" }] } });
    expect(parseReporterLine('{"t":"module-end","file":"/p/c.test.ts","state":"failed","cases":2,"failedCases":1,"errors":[]}', "/p")).toEqual({ kind: "end", file: "/p/c.test.ts" });
    expect(parseReporterLine("not json", "/p")).toBeNull();
    expect(parseReporterLine('{"t":"case","file":"/p/a","titles":[1],"state":"passed"}', "/p")).toBeNull();
  });
});

describe("inspector lines (A1)", () => {
  test("urls once each; the ending line calls back; the noise is taken out of the output", () => {
    const urls: string[] = [];
    let ended = 0;
    const scan = inspectorScan((u) => urls.push(u), () => ended++);
    const out = scan("Debugger listening on ws://127.0.0.1:4000/abc\nFor help, see: https://nodejs.org/en/docs/inspector\nhello\n");
    expect(urls).toEqual(["ws://127.0.0.1:4000/abc"]);
    expect(out).toBe("hello\n");
    scan("Debugger attached.\nWaiting for the debugger to disconnect...\n");
    expect(ended).toBe(1);
    expect(INSPECTOR_ENDING.test("Waiting for the debugger to disconnect...")).toBe(true);
  });
});

describe("node --test results (F1): Node's real junit (recorded with Node 22.23.5)", () => {
  const all = readFileSync(join(import.meta.dir, "fixtures/node-junit/all.xml"), "utf8");
  test("describe path as titles, failure message + stack frames, skipped; no file (AC1.2, AC1.4)", () => {
    const cases = parseNodeJunit(all, "/tmp/nodet", "/tmp/nodet");
    expect(cases.map((c) => `${c.titles.join(" > ")}:${c.status}`)).toEqual(["suite A > ok one:passed", "suite A > bad two:failed", "suite A > skipped three:skipped", "suite A > inner > deep:passed", "top level:passed"]);
    const bad = cases[1]!;
    expect(bad.errors[0]!.message).toBe("Expected values to be strictly equal:2 !== 3");
    expect(bad.errors[0]!.frames[0]).toEqual({ file: "test/a.test.mjs", line: 5, col: 32, fn: "TestContext.<anonymous>", own: true });
    expect(bad.file).toBe("");
  });
  test("a filtered run reports only that case (AC1.3)", () => {
    const one = parseNodeJunit(readFileSync(join(import.meta.dir, "fixtures/node-junit/one.xml"), "utf8"), "/tmp/nodet", "/tmp/nodet");
    expect(one.map((c) => c.titles)).toEqual([["suite A", "bad two"]]);
  });
  test("placing cases: the stack's file first, then discovered titles, one file takes the rest, else unmatched", () => {
    const cases = parseNodeJunit(all, "/tmp/nodet", "/tmp/nodet");
    const titles = new Map([["test/a.test.mjs", [["suite A", "ok one"]]], ["test/b.test.mjs", [["top level"]]]]);
    const placed = placeNodeCases(cases, ["test/a.test.mjs", "test/b.test.mjs"], titles);
    expect(placed.byFile.get("test/a.test.mjs")!.map((c) => c.titles.at(-1))).toEqual(["ok one", "bad two"]);
    expect(placed.byFile.get("test/b.test.mjs")!.map((c) => c.titles.at(-1))).toEqual(["top level"]);
    expect(placed.unmatched).toBe(2);
    expect(placeNodeCases(cases, ["test/a.test.mjs"], new Map()).byFile.get("test/a.test.mjs")!.length).toBe(5);
  });
  test("the script's flags carried, its files kept", () => {
    expect(nodeScriptArgs(["--import", "tsx", "-r", "x.cjs", "--require=y", "--watch", "test/", "src/**/*.test.mjs"])).toEqual({ flags: ["--import=tsx", "--require=x.cjs", "--require=y"], files: ["test/", "src/**/*.test.mjs"] });
  });
});

describe("Playwright reporter lines (F2)", () => {
  test("flaky, attachments (project-relative when inside), the code frame kept (AC2.4, AC2.5, AC2.10)", () => {
    const line = JSON.stringify({ t: "case", file: "/p/e2e/cart.spec.ts", titles: ["cart", "checkout"], line: 9, state: "passed", flaky: true, errors: [], attachments: [{ kind: "image", path: "/p/test-results/x/shot.png", name: "screenshot" }, { kind: "trace", path: "/elsewhere/trace.zip", name: "trace" }, { name: "no path" }] });
    const e = parseReporterLine(line, "/p");
    expect(e).toMatchObject({ kind: "case", c: { titles: ["cart", "checkout"], status: "passed", flaky: true, attachments: [{ kind: "image", path: "test-results/x/shot.png", name: "screenshot" }, { kind: "trace", path: "/elsewhere/trace.zip", name: "trace" }] } });
    const failed = parseReporterLine(JSON.stringify({ t: "case", file: "/p/e2e/cart.spec.ts", titles: ["t"], state: "failed", errors: [{ message: "Error: expect failed", snippet: "> 12 | await x;", stacks: [{ file: "/p/e2e/cart.spec.ts", line: 12, column: 5 }] }] }), "/p");
    expect(failed).toMatchObject({ c: { errors: [{ message: "Error: expect failed\n\n> 12 | await x;", frames: [{ file: "e2e/cart.spec.ts", line: 12, col: 5 }] }] } });
  });
});

describe("bun's inspector banner (F3.1)", () => {
  test("the ws:// line under Listening: goes to onUrl; the banner leaves the output", () => {
    const urls: string[] = [];
    const scan = inspectorScan((u) => urls.push(u), () => {}, { bun: true });
    const out = scan("--------------------- Bun Inspector ---------------------\nListening:\n  ws://127.0.0.1:39855/bea37c29-a496-495c-9034-f807d4bfa27b\nInspect in browser:\n  https://debug.bun.sh/#127.0.0.1:39855/bea37c29\n--------------------- Bun Inspector ---------------------\nbun test v1.4.4\n");
    expect(urls).toEqual(["ws://127.0.0.1:39855/bea37c29-a496-495c-9034-f807d4bfa27b"]);
    expect(out).toBe("bun test v1.4.4\n");
    const plain: string[] = [];
    inspectorScan((u) => plain.push(u), () => {})("  ws://127.0.0.1:1/abc\n");
    expect(plain).toEqual([]);
  });
});

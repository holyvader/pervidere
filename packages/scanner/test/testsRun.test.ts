import { afterAll, describe, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { testId } from "@rae/schema/tests";
import { buildArgv, childEnv, debugEnv, endingOf, type EndingInput, inScope, MISSING_PROVIDER, namePattern, PATTERN_MAX, sweepOld, tailer, titlePattern } from "../src/testsRun.ts";
import { parseJest, parseJunit, parseReporterLine } from "../src/testsReporters.ts";
import { inspectorScan, INSPECTOR_ENDING } from "../src/scripts.ts";

/* F3 / F7: the run engine's pure parts and the result parsers (recorded real runner output). */
const tmp = mkdtempSync(join(tmpdir(), "rae-testsrun-"));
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
    expect(buildArgv({ ...base, runner: "vitest", entry: "/p/node_modules/vitest/vitest.mjs", pattern: "^a$", config: "/p/v.config.ts" })).toEqual({ exe: "node", args: ["/p/node_modules/vitest/vitest.mjs", "run", "--reporter=default", "--reporter=/r/rae-vitest-reporter.mjs", "--includeTaskLocation", "--config=/p/v.config.ts", "--testNamePattern=^a$", "/p/a.test.ts"] });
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
    expect(buildArgv({ ...base, runner: "fake" }).args).toEqual(["/r/rae-fake-runner.mjs", "--plan=/r/plan.json"]);
  });
  test("playwright can't be run", () => {
    expect(() => buildArgv({ ...base, runner: "playwright" })).toThrow();
  });
});

describe("debug env (F7, A3)", () => {
  test("the user's inspector flags go, ours is added; old Node gets --inspect and a note (AC1)", () => {
    expect(debugEnv("--max-old-space-size=4096 --inspect-brk=9229 --inspect", "22.3.0")).toEqual({ value: "--max-old-space-size=4096 --inspect-wait=127.0.0.1:0" });
    expect(debugEnv(undefined, "20.15.0").value).toBe("--inspect-wait=127.0.0.1:0");
    expect(debugEnv("", "20.10.0")).toEqual({ value: "--inspect=127.0.0.1:0", note: "Breakpoints may be missed on this Node version" });
  });
  test("the child env drops RAE_*, adds no-colour", () => {
    expect(childEnv({ RAE_SNAPSHOTS: "x", HOME: "/h", PATH: "/old" }, "/new", { A: "1" })).toEqual({ HOME: "/h", PATH: "/new", NO_COLOR: "1", FORCE_COLOR: "0", CI: "", A: "1" });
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
  test("only rae-tests-* folders older than a day go", () => {
    const d = join(tmp, "sweep");
    mkdirSync(join(d, "rae-tests-old"), { recursive: true });
    mkdirSync(join(d, "rae-tests-new"));
    mkdirSync(join(d, "other-old"));
    const old = new Date(Date.now() - 2 * 86400_000);
    utimesSync(join(d, "rae-tests-old"), old, old);
    utimesSync(join(d, "other-old"), old, old);
    expect(sweepOld(d)).toEqual([join(d, "rae-tests-old")]);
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

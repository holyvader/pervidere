import { beforeEach, describe, expect, test } from "bun:test";
import type { MenuEntry } from "@pervidere/design-system";
import type { Snapshot } from "@pervidere/schema";
import { type TestFile, type TestResult, type TestRunSummary, type TestsInfo, testId } from "@pervidere/schema/tests";
import { INSTALL_SCRIPT } from "@pervidere/schema";
import { useScripts } from "../src/lib/scripts.ts";
import { usePanel } from "../src/lib/panel.ts";
import { barMenu, chipMenu, detailTabsMenu, panelBarMenu, tableRowMenu, detailMenu, elementTestsGroup, expectedMenu, failureMenu, fileMenu, frameMenu, gutterMenu, nodeMenu, packageMenu, popoverRowMenu, runnerMenu, evidenceMenu, debugRunMenu, tabMenu, treeAreaMenu } from "../src/components/tests/testsMenu.tsx";
import { applyEvents, loadTests, runInContext, startTests, setTestsFilter, storedFilter, toggleRow, canRunPackage, defaultPackage, loadTestState, parsePkgKey, pkgRowKey, useTests } from "../src/lib/tests.ts";
import { ago, barCounts, barMatch, codeScope, debugRunLine, emptyCopy, packageShown, testAtLine, testCount, barStatus, countLeaves, dur, fileShown, fileView, filesOf, filterNodes, packageOfFile, rovingKey, isStale, linkPieces, nodeStatus, type RunCtx, rollup, sideBySide, snippet, summaryLine, testKeyOf } from "../src/lib/testsView.ts";
import { isSpaceView, useExplorer } from "../src/store.ts";
import { EditorState } from "@codemirror/state";
import { saveBuffer, useCodeEditor } from "../src/lib/codeEditor.ts";
import { readSetting, writeSetting } from "../src/lib/settings.ts";
import { field as gutterField, setMarks, testGutter, testMarksFor } from "../src/lib/testGutter.ts";
import { pickSideView } from "../src/lib/sideViews.ts";
import { RECOVERY } from "../src/components/errors/recovery.ts";
import { testsCommands } from "../src/lib/commands.ts";

/* Tests (stage 1): the workspace's pure parts, the batching, the shell (A5) and every new menu's entries (CLAUDE.md). */

const F = "src/price.test.ts";
const node = (titles: string[], kind: "suite" | "test" = "test", extra: object = {}) => ({ id: testId(F, titles), kind, title: titles.at(-1)!, titles, line: 3, found: "static" as const, ...extra });
const file: TestFile = {
  file: F,
  package: "",
  tests: 3,
  sources: ["src/tax.ts"],
  mtimeMs: 1000,
  nodes: [{ ...node(["price"], "suite"), children: [node(["price", "a"]), node(["price", "b"]), node(["price", "n %i"], "test", { template: true })] }],
};
const pkg = { dir: "", runner: "fake" as const, evidence: ["pv-fake.json"], state: "ready" as const, can: { run: true, debug: true, coverage: true, branches: true, live: true }, manager: "bun" as const };
const info: TestsInfo = { root: "/p", packages: [pkg, { ...pkg, dir: "vt", runner: "vitest", state: "notInstalled", why: "vitest isn't installed here. Run install.", can: { ...pkg.can, run: false } }], files: [file], links: { "src/price.ts": [{ test: F, by: "name" }], "src/tax.ts": [{ test: F, by: "import" }] }, fake: true };
const res = (titles: string[], status: TestResult["status"], extra: Partial<TestResult> = {}): TestResult => ({ id: testId(F, titles), file: F, titles, status, run: "r1", at: 2000, durationMs: 2, ...extra });
const run = (o: Partial<TestRunSummary> = {}): TestRunSummary => ({ id: "r1", root: "/p", package: "", runner: "fake", mode: "run", label: "price.test.ts", status: "failed", counts: { passed: 2, failed: 1, skipped: 0, todo: 0, total: 3 }, files: [F], startedAt: 0, endedAt: 1600, exitCode: 1, command: "node x", ...o });
const ctx = (results: TestResult[], o: Partial<RunCtx> = {}): RunCtx => ({ results: Object.fromEntries(results.map((r) => [r.id, r])), fileResults: {}, done: {}, ...o });
const labels = (es: MenuEntry[]) => es.map((e) => (e.type === "separator" ? "|" : e.type === "label" ? `#${String(e.label)}` : String(e.label)));

describe("statuses", () => {
  test("rollup: failed wins, then error, running, passed; all skipped / todo; else not run", () => {
    expect(rollup(["passed", "failed"])).toBe("failed");
    expect(rollup(["passed", "running"])).toBe("running");
    expect(rollup(["skipped", "todo"])).toBe("skipped");
    expect(rollup(["todo"])).toBe("todo");
    expect(rollup(["passed", "notrun"])).toBe("passed");
    expect(rollup([])).toBe("notrun");
  });
  test("a template's cases and a suite roll up; a running file's earlier results read running", () => {
    const c = ctx([res(["price", "a"], "passed"), res(["price", "b"], "failed"), res(["price", "n 1"], "passed")]);
    const fv = fileView(file, c);
    expect(fv.status).toBe("failed");
    const tpl = fv.nodes[0]!.children![2]!;
    expect(tpl.children!.map((k) => k.title)).toEqual(["n 1"]);
    expect(nodeStatus(tpl, F, c)).toBe("passed");
    const running = ctx([res(["price", "a"], "passed", { run: "old" })], { run: run({ status: "running", id: "r2" }) });
    expect(nodeStatus(file.nodes[0]!.children![0]!, F, running)).toBe("running");
  });
  test("a file failed as a whole is an error", () => {
    const c = ctx([], { fileResults: { [F]: { file: F, status: "failed", errors: [{ message: "SyntaxError", frames: [] }], run: "r1", at: 1 } } });
    expect(fileView(file, c).status).toBe("error");
  });
  test("counts: leaves, template cases once run", () => {
    expect(countLeaves([file], ctx([res(["price", "a"], "passed"), res(["price", "n 1"], "passed"), res(["price", "n 2"], "failed")]))).toEqual({ passed: 2, failed: 1, skipped: 0, todo: 0, notrun: 1 });
  });
  test("the test bar's count: a template once before a run, its cases after (tester m5, F5.5: 6 then 7)", () => {
    expect(testCount(file, ctx([]))).toBe(3);
    expect(testCount(file, ctx([res(["price", "a"], "passed"), res(["price", "n 1"], "passed"), res(["price", "n 2"], "failed")]))).toBe(4);
  });
  test("D13 stale: the file was written after its results", () => {
    expect(isStale(file, ctx([res(["price", "a"], "passed", { at: 500 })]))).toBe(true);
    expect(isStale(file, ctx([res(["price", "a"], "passed", { at: 2000 })]))).toBe(false);
    expect(isStale(file, ctx([]))).toBe(false);
  });
});

describe("words (design copy)", () => {
  test("the summary line: not run, running n of m, paused, crashed, stopped, finished", () => {
    const c = ctx([]);
    expect(summaryLine(undefined, c)).toBe("Not run yet");
    expect(summaryLine(run({ status: "running", files: [F, "b"] }), { ...c, done: { [F]: true } })).toBe("Running… 1 of 2");
    expect(summaryLine(run({ status: "running" }), c, 0, "debug-me.mjs:2")).toBe("Paused at debug-me.mjs:2");
    expect(summaryLine(run({ status: "crashed", note: "fake runner: out of memory" }), c)).toBe("Run crashed: fake runner: out of memory");
    expect(summaryLine(run({ status: "stopped" }), c)).toBe("Stopped · showing the previous result");
    expect(summaryLine(run({ counts: { passed: 4, failed: 1, skipped: 1, todo: 1, total: 7 } }), c, 1600 + 120_000)).toBe("4 passed · 1 failed · 1 skipped · 1 todo · 1.6 s · 2 min ago");
  });
  test("the bar's status: not run, running k of n tests, the file's results", () => {
    expect(barStatus([file], ctx([]))).toBe("Not run yet");
    expect(barStatus([file], ctx([res(["price", "a"], "passed", { run: "r2" })], { run: run({ status: "running", id: "r2" }) }))).toBe("Running… 1 of 3");
    expect(barStatus([file], ctx([res(["price", "a"], "passed"), res(["price", "b"], "failed")]), 2000)).toBe("1 passed · 1 failed · 4 ms · just now");
    expect(barStatus([file], ctx([res(["price", "a"], "passed")], { run: run({ status: "stopped" }) }))).toBe("Stopped · showing the previous result: 1 passed");
  });
  test("the bar's counts: passed, failed and what did not run; words while it runs or never ran", () => {
    const c = ctx([res(["price", "a"], "passed"), res(["price", "n 1"], "failed")]);
    expect(barCounts([file], c)).toEqual({ passed: 1, failed: 1, notrun: 1 });
    expect(barCounts([file], ctx([]))).toBeUndefined();
    for (const status of ["running", "stopped", "crashed"] as const) expect(barCounts([file], { ...c, run: run({ status }) })).toBeUndefined();
  });
  test("durations and ages", () => {
    expect(dur(4)).toBe("4 ms");
    expect(dur(1600)).toBe("1.6 s");
    expect(dur(2000)).toBe("2 s");
    expect(ago(0, 10_000)).toBe("just now");
    expect(ago(0, 3 * 3600_000)).toBe("3 h ago");
  });
});

describe("matching a file in Code (F6)", () => {
  test("a test file, a source by name, a source by import only, nothing", () => {
    expect(barMatch(info, F)).toMatchObject({ kind: "test", sources: ["src/price.ts"] });
    expect(barMatch(info, "src/price.ts")).toMatchObject({ kind: "source", byImport: false });
    expect(barMatch(info, "src/tax.ts")).toMatchObject({ kind: "source", byImport: true });
    expect(barMatch(info, "src/lonely.ts")).toBeUndefined();
    expect(barMatch(undefined, F)).toBeUndefined();
  });
});

describe("the run keys in Code: the test around the caret (tester M1)", () => {
  // price.test.ts as in the fixture: describe 3-17 { it 4-6, describe 7-13 { it 8-10, skip 11, todo 12 }, each 14-16 }, test 18-20
  const n = (titles: string[], line: number, endLine: number, kind: "suite" | "test" = "test", children?: TestFile["nodes"]) => ({ ...node(titles, kind), line, endLine, ...(children ? { children } : {}) });
  const nodes = [
    n(["price"], 3, 17, "suite", [n(["price", "multiplies"], 4, 6), n(["price", "vip"], 7, 13, "suite", [n(["price", "vip", "fails"], 8, 10), n(["price", "vip", "skipped"], 11, 11), n(["price", "vip", "todo"], 12, 12)]), n(["price", "each %i"], 14, 16, "test", [{ ...node(["price", "each 1"]), found: "run" as const }])]),
    n(["top"], 18, 20),
  ];
  const inf: TestsInfo = { ...info, files: [{ ...file, nodes }] };
  test("the innermost test, else the suite, else the whole file", () => {
    expect(testAtLine(nodes, 9)?.title).toBe("fails");
    expect(testAtLine(nodes, 8)?.title).toBe("fails");
    expect(testAtLine(nodes, 13)?.title).toBe("vip");
    expect(testAtLine(nodes, 15)?.title).toBe("each %i");
    expect(testAtLine(nodes, 17)?.title).toBe("price");
    expect(testAtLine(nodes, 1)).toBeUndefined();
    expect(codeScope(inf, F, 9)).toEqual({ tests: [testId(F, ["price", "vip", "fails"])] });
    expect(codeScope(inf, F, 2)).toEqual({ files: [F] });
    expect(codeScope(inf, F, undefined)).toEqual({ files: [F] });
  });
  test("a source file runs its linked test files; a file with none, nothing", () => {
    expect(codeScope(inf, "src/price.ts", 3)).toEqual({ files: [F] });
    expect(codeScope(inf, "src/lonely.ts", 3)).toBeUndefined();
  });
});

describe("the filter", () => {
  test("by status and by text; a suite's title keeps its tests", () => {
    const c = ctx([res(["price", "a"], "passed"), res(["price", "b"], "failed")]);
    const fv = fileView(file, c);
    expect(filterNodes(fv.nodes, F, c, { text: "", status: "failed" })[0]!.children!.map((n) => n.title)).toEqual(["b"]);
    expect(filterNodes(fv.nodes, F, c, { text: "price" })[0]!.children!.length).toBe(3);
    expect(filterNodes(fv.nodes, F, c, { text: "zzz" })).toEqual([]);
    expect(fileShown(fv, F, c, { text: "", status: "skipped" })).toBe(false);
  });
});

describe("the filter and the package rows (tester m3)", () => {
  test("a package that can't run here hides under a status chip and under text that doesn't name it", () => {
    const vt = { dir: "packages/vt", runner: "vitest" as const, state: "notInstalled" as const };
    const shop = { dir: "packages/shop", runner: "fake" as const, state: "ready" as const };
    expect(packageShown(vt, 0, { text: "" })).toBe(true);
    expect(packageShown(vt, 0, { text: "", status: "failed" })).toBe(false);
    expect(packageShown(vt, 0, { text: "cart" })).toBe(false);
    expect(packageShown(vt, 0, { text: "vitest" })).toBe(true);
    expect(packageShown(vt, 0, { text: "vt" })).toBe(true);
    expect(packageShown(shop, 1, { text: "cart" })).toBe(true);
    expect(packageShown(shop, 0, { text: "cart" })).toBe(false);
  });
});

describe("bits", () => {
  test("snippet ±4 lines with the line marked; expected / received rows; path:line links (A19)", () => {
    const text = Array.from({ length: 20 }, (_, i) => `l${i + 1}`).join("\n");
    const s = snippet(text, 9);
    expect(s.map((l) => l.n)).toEqual([5, 6, 7, 8, 9, 10, 11, 12, 13]);
    expect(s.find((l) => l.at)?.text).toBe("l9");
    expect(sideBySide('{\n  "a": 99,\n}', '{\n  "a": 25,\n}')).toEqual([{ e: "{", a: "{", eOnly: false, aOnly: false }, { e: '  "a": 99,', a: '  "a": 25,', eOnly: true, aOnly: true }, { e: "}", a: "}", eOnly: false, aOnly: false }]);
    expect(linkPieces("at src/a.test.ts:9:5 here")).toEqual([{ text: "at " }, { text: "src/a.test.ts:9:5", file: "src/a.test.ts", line: 9, col: 5 }, { text: " here" }]);
  });
  test("the keys: ⌃⇧R / ⌃⇧D on the Mac, Ctrl+Shift+F10 / F9 elsewhere; nothing with ⌘ or ⌥", () => {
    const k = (o: object) => ({ key: "", code: "", ctrlKey: true, shiftKey: true, metaKey: false, altKey: false, ...o });
    expect(testKeyOf(k({ code: "KeyR" }), true)).toBe("run");
    expect(testKeyOf(k({ code: "KeyD" }), true)).toBe("debug");
    expect(testKeyOf(k({ key: "F10" }), false)).toBe("run");
    expect(testKeyOf(k({ key: "F9" }), false)).toBe("debug");
    expect(testKeyOf(k({ key: "F10", metaKey: true }), false)).toBeUndefined();
    expect(testKeyOf(k({ key: "F10", ctrlKey: false }), false)).toBeUndefined();
  });
});

describe("batching (D9)", () => {
  beforeEach(() => useTests.setState({ results: {}, fileResults: {}, done: {}, output: "", run: run({ status: "running" }), runs: [] }));
  test("a batch of events is one state change: results, files done, output, the end", () => {
    let changes = 0;
    const un = useTests.subscribe(() => changes++);
    applyEvents([
      { type: "out", seq: 1, text: "a\n", stream: "stdout" },
      { type: "test", seq: 2, result: res(["price", "a"], "passed") },
      { type: "file", seq: 3, file: F, state: "done", result: { file: F, status: "passed", run: "r1", at: 1 } },
      { type: "exit", seq: 4, run: run({ status: "passed" }) },
    ]);
    un();
    expect(changes).toBe(1);
    const s = useTests.getState();
    expect(Object.keys(s.results)).toEqual([testId(F, ["price", "a"])]);
    expect(s.done[F]).toBe(true);
    expect(s.output).toBe("a\n");
    expect(s.run?.status).toBe("passed");
  });
  test("a run's pruned ids leave the results (tester issue 5: a stale file-level ✗ row)", () => {
    useTests.setState({ results: { [testId(F, ["test"])]: res(["test"], "failed"), [testId(F, ["price", "a"])]: res(["price", "a"], "failed") } });
    applyEvents([
      { type: "test", seq: 1, result: res(["price", "a"], "passed") },
      { type: "exit", seq: 2, run: run({ status: "passed", pruned: [testId(F, ["test"])] }) },
    ]);
    expect(Object.keys(useTests.getState().results)).toEqual([testId(F, ["price", "a"])]);
  });
});

describe("the Tests workspace in the shell (A5)", () => {
  test("tests is a space view; the rail enters it, again leaves it; a built-in view leaves it", () => {
    (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame ??= () => 0;
    expect(isSpaceView("tests")).toBe(true);
    expect(isSpaceView("plugin:x/y")).toBe(true);
    expect(isSpaceView("project")).toBe(false);
    const ex = () => useExplorer.getState();
    ex().setTreeView("project");
    pickSideView("tests", true);
    expect(ex().pluginSpace?.view).toBe("tests");
    expect(ex().treeView).toBe("tests");
    pickSideView("tests", true);
    expect(ex().pluginSpace).toBe(null);
    expect(ex().treeView).toBe("project");
    pickSideView("tests", true);
    ex().setViewMode("code");
    expect(ex().pluginSpace).toBe(null);
    expect(ex().treeView).toBe("project");
  });
});

describe("menus (CLAUDE.md: every surface)", () => {
  beforeEach(() => {
    useExplorer.getState().setSnapshot({ schemaVersion: 3, createdAt: "", rootDir: "/p", framework: "react", stats: { files: 0, durationMs: 0, phases: {}, cacheHits: 0, types: false }, nodes: {}, edges: [] } as unknown as Snapshot, "s.json");
    useTests.setState({ info, results: { [testId(F, ["price", "b"])]: res(["price", "b"], "failed", { errors: [{ message: "boom", expected: "1", actual: "2", frames: [] }] }) }, fileResults: {}, done: {}, run: run(), filter: { text: "" } });
  });
  const leaf = file.nodes[0]!.children![1]!;
  const failed = () => useTests.getState().results[testId(F, ["price", "b"])]!;
  test("test row: navigate · run │ copy · show in │ Ask Claude (failed)", () => {
    expect(labels(nodeMenu(file, leaf, failed()))).toEqual(["Open test", "Open source file", "|", "Run", "Debug", "Run with coverage", "|", "Copy", "Show in", "|", "Ask Claude to fix"]);
    expect(labels(nodeMenu(file, file.nodes[0]!.children![0]!))).not.toContain("Ask Claude to fix");
  });
  test("file, package, not installed, area, chip, runner, tabs", () => {
    expect(labels(fileMenu(file))).toEqual(["Open test", "Open source file", "|", "Run", "Debug", "Run with coverage", "Run failed here", "|", "Copy", "Show in", "|", "Ask Claude to fix"]);
    expect(labels(packageMenu(pkg))).toEqual(["Run", "Debug", "Run with coverage", "Run failed here", "|", "Show setup", "|", "Copy"]);
    expect(labels(packageMenu(info.packages[1]!))).toEqual(["Show setup", "|", "Install", "|", "Copy why", "Open package.json"]);
    // test-more F2: a Playwright entry: Run (no Run failed), Debug off, Browsers ▸, the install command; F3.4 bun: Copy debug command
    const pw = { ...pkg, dir: "e2e", runner: "playwright" as const, can: { ...pkg.can, debug: false, coverage: false, browsers: [{ name: "chromium", installed: true }, { name: "firefox", installed: false }] }, installHint: { command: "bunx playwright install firefox", why: "x" } };
    const pwMenu = packageMenu(pw);
    expect(labels(pwMenu)).toEqual(["Run", "Debug", "|", "Show setup", "Browsers", "Copy install command", "|", "Copy"]);
    const browsers = pwMenu.find((e) => e.type === "submenu" && e.value === "browsers") as { entries: MenuEntry[] };
    expect(labels(browsers.entries)).toEqual(["✓ chromium", "firefox (not installed)"]);
    expect(labels(packageMenu({ ...pkg, runner: "bun", can: { ...pkg.can, debug: false }, debugNote: { why: "w", command: "bun test --inspect-wait" } }))).toContain("Copy debug command");
    // tester issue 2: a disabled Debug says why in the menu item itself
    const dbg = (es: MenuEntry[]) => es.find((e) => e.type === "item" && e.value === "debug") as Extract<MenuEntry, { type: "item" }>;
    expect(dbg(packageMenu({ ...pw, debugNote: { why: "Not available for end-to-end tests" } }))).toMatchObject({ disabled: true, note: "Not available for end-to-end tests" });
    expect(dbg(packageMenu({ ...pkg, runner: "bun", can: { ...pkg.can, debug: false }, debugNote: { why: "Bun's inspector differs", command: "bun test --inspect-wait" } }))).toMatchObject({ disabled: true, note: "Bun's inspector differs" });
    expect(dbg(packageMenu({ ...pkg, runner: "jest", can: { ...pkg.can, debug: false } })).note).toBe("jest can't be debugged from here");
    expect(dbg(packageMenu(pkg)).note).toBeUndefined();
    // destructive last (code review S6)
    expect(labels(treeAreaMenu())).toEqual(["Run all", "Run failed", "Run all with coverage", "Stop", "Watch", "Watch with coverage", "|", "Refresh", "Collapse all", "|", "Show setup", "|", "Clear results"]);
    expect(labels(chipMenu("failed"))).toEqual(["Only this", "Clear filter"]);
    expect(labels(runnerMenu(info.packages[1]!))).toEqual(["Show setup", "Open package.json", "|", "Install", "|", "Copy runner and version"]);
    // inside the setup popover (tester m6): no Show setup; an evidence line adds its copy; Install when not installed
    expect(labels(evidenceMenu(info.packages[1]!))).toEqual(["Open package.json", "|", "Install", "|", "Copy runner and version"]);
    expect(labels(evidenceMenu(info.packages[1]!, "package.json \"jest\""))).toEqual(["Open package.json", "|", "Install", "|", "Copy evidence line", "Copy runner and version"]);
    expect(labels(evidenceMenu(info.packages[0]!, "pv-fake.json"))).toEqual(["Open package.json", "|", "Copy evidence line", "Copy runner and version"]);
    expect(labels(tabMenu("output"))).toEqual(["Show"]);
  });
  test("detail: frame, expected / received, header", () => {
    expect(labels(frameMenu({ file: F, line: 9, own: true }, false, () => {}))).toEqual(["Open at line", "Show snippet", "|", "Copy path:line"]);
    expect(labels(expectedMenu({ message: "m", expected: "1", actual: "2", frames: [] }, ""))).toEqual(["Copy expected", "Copy received", "Copy diff"]);
    expect(labels(detailMenu({ file, node: leaf, result: failed() }, "node x"))).toEqual(["Open test", "|", "Run", "Debug", "|", "Copy command line", "|", "Ask Claude to fix"]);
  });
  test("Code: the bar, its popover rows, a gutter marker, the failure widget, the element menu's Tests group", () => {
    expect(labels(barMenu("src/price.ts", [file], ["src/price.ts"], [failed()]))).toEqual(["Open test file", "|", "Run", "Debug", "Run with coverage", "Stop", "Watch", "Watch with coverage", "|", "Coverage lens", "Show what's missing", "|", "Copy", "Show in Tests", "|", "Ask Claude to fix the failing tests", "Ask Claude to write tests for this file"]);
    expect(labels(popoverRowMenu(file))).toEqual(["Open test", "|", "Run", "Debug", "Show in Tests", "|", "Copy"]);
    expect(labels(gutterMenu(file, leaf))).toEqual(["Run b", "Debug b", "Run with coverage", "|", "Show in Tests", "|", "Copy test name"]);
    expect(labels(failureMenu(file, failed()))).toEqual(["Show in Tests", "Debug", "|", "Copy message", "|", "Ask Claude to fix"]);
    expect(labels(elementTestsGroup("src/price.ts"))).toEqual(["Run tests", "Debug tests", "Show in Tests"]);
    expect(elementTestsGroup("src/lonely.ts")).toEqual([]);
  });
  test("the run keys show as hints; a running run disables Run and enables Stop", () => {
    useTests.setState({ run: run({ status: "running" }) });
    const m = barMenu("src/price.ts", [file], ["src/price.ts"], []);
    const runItem = m.find((e) => e.type === "item" && e.value === "run") as Extract<MenuEntry, { type: "item" }>;
    const stop = m.find((e) => e.type === "item" && e.value === "stop") as Extract<MenuEntry, { type: "item" }>;
    expect(runItem.disabled).toBe(true);
    expect(stop.disabled).toBe(false);
    expect(runItem.hint).toBeTruthy();
  });
});

describe("a package with an e2e runner beside its unit runner (code review B1)", () => {
  const e2eFile: TestFile = { file: "e2e/home.spec.ts", package: "", e2e: true, tests: 1, sources: [], nodes: [] };
  const mixed: TestsInfo = { ...info, packages: [{ ...pkg, runner: "playwright", state: "unsupported", why: "End-to-end tests (Playwright) are listed, not run from here yet", can: { ...pkg.can, run: false, debug: false } }, pkg], files: [file, e2eFile] };
  test("each entry has its own row key; files and the package of a file follow the entry", () => {
    expect(mixed.packages.map(pkgRowKey)).toEqual(["pkg:#playwright", "pkg:"]);
    expect(parsePkgKey("pkg:#playwright")).toEqual({ dir: "", e2e: true });
    expect(parsePkgKey("pkg:packages/shop")).toEqual({ dir: "packages/shop", e2e: false });
    expect(filesOf(mixed, mixed.packages[1]!).map((f) => f.file)).toEqual([F]);
    expect(filesOf(mixed, mixed.packages[0]!).map((f) => f.file)).toEqual(["e2e/home.spec.ts"]);
    expect(packageOfFile(mixed, file)?.runner).toBe("fake");
    expect(packageOfFile(mixed, e2eFile)?.runner).toBe("playwright");
  });
  test("Run all / the default package means the unit runner", () => {
    useTests.setState({ info: mixed, picked: "pkg:#playwright" });
    expect(defaultPackage()).toBe("");
    expect(canRunPackage("")).toBe(true);
    useTests.setState({ info: undefined, picked: undefined });
  });
});

describe("the events stream ends without an exit (code review S5)", () => {
  test("the run on screen is read again from the server instead of staying Running…", async () => {
    const realFetch = globalThis.fetch;
    const was = useExplorer.getState().snapshot;
    let stateCalls = 0;
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.startsWith("/api/tests/state")) {
        stateCalls++;
        const r = run({ status: stateCalls === 1 ? "running" : "stopped", id: "rS5" });
        return new Response(JSON.stringify({ runs: [r], results: [], fileResults: [] }), { headers: { "Content-Type": "application/json" } });
      }
      if (url.startsWith("/api/tests/events")) {
        const line = `${JSON.stringify({ type: "out", seq: 1, text: "hi\n", stream: "stdout" })}\n`;
        return new Response(new ReadableStream({ start: (c) => (c.enqueue(new TextEncoder().encode(line)), c.close()) }));
      }
      return new Response("{}");
    }) as typeof fetch;
    try {
      useExplorer.setState({ snapshot: { rootDir: "/p" } as unknown as Snapshot });
      useTests.setState({ root: "/p" });
      await loadTestState();
      for (let i = 0; i < 50 && useTests.getState().run?.status === "running"; i++) await new Promise((ok) => setTimeout(ok, 20));
      expect(useTests.getState().run?.status).toBe("stopped");
      expect(stateCalls).toBe(2);
    } finally {
      globalThis.fetch = realFetch;
      useExplorer.setState({ snapshot: was });
      useTests.setState({ run: undefined, runs: [], output: "", root: undefined });
    }
  });
});

describe("code review S7–S9: result table rows, the tree's keyboard entry, Install", () => {
  test("a result table row has its own row's menu: a file row the file's, a test row the test's", () => {
    useTests.setState({ info, results: {}, fileResults: {} });
    expect(labels(tableRowMenu(`file:${F}`))).toEqual(labels(fileMenu(file)));
    const leafId = file.nodes[0]!.children![0]!.id;
    expect(labels(tableRowMenu(leafId))).toEqual(labels(nodeMenu(file, file.nodes[0]!.children![0]!)));
    expect(tableRowMenu("file:nope")).toEqual([]);
    useTests.setState({ info: undefined });
  });
  test("the tree's tab stop: the picked row when it's shown, else the first row", () => {
    expect(rovingKey(["a", "b", "c"], "b")).toBe("b");
    expect(rovingKey(["a", "b", "c"], "gone")).toBe("a");
    expect(rovingKey(["a", "b"], undefined)).toBe("a");
    expect(rovingKey([], "x")).toBeUndefined();
  });
  test("Install runs the (install) script in the Scripts console (spec F1)", () => {
    const ran: string[] = [];
    const before = useScripts.getState().run;
    useScripts.setState({ run: async (name: string) => !!ran.push(name) });
    try {
      const install = runnerMenu(info.packages[1]!).find((e) => e.type === "item" && e.value === "install") as Extract<MenuEntry, { type: "item" }>;
      install.onSelect!();
      expect(ran).toEqual([INSTALL_SCRIPT]);
      const vtFile: TestFile = { file: "vt/a.test.ts", package: "vt", tests: 1, sources: [], nodes: [] };
      useTests.setState({ info: { ...info, files: [file, vtFile] } });
      expect(labels(barMenu("vt/a.test.ts", [vtFile], [], []))).toContain("Install");
      useTests.setState({ info: undefined });
      expect(usePanel.getState()).toMatchObject({ open: true, tab: "scripts" });
    } finally {
      useScripts.setState({ run: before });
    }
  });
});

describe("the failure widget under a failing line (tester M2)", () => {
  const failed = res(["price", "a"], "failed", { errors: [{ message: "expected 1 to be 2", frames: [{ file: F, line: 4, own: true }] }] });
  const docText = Array.from({ length: 8 }, (_, i) => `line ${i + 1}`).join("\n");
  const widgets = (st: EditorState) => st.field(gutterField).widgets.size;
  test("shown after a run; typing anywhere in the file hides it; the next run's failure shows again", () => {
    let st = EditorState.create({ doc: docText, extensions: testGutter(F) });
    st = st.update({ effects: setMarks.of({ marks: [], failures: [{ line: 4, result: failed }] }) }).state;
    expect(widgets(st)).toBe(1);
    st = st.update({ changes: { from: st.doc.line(8).to, insert: " //x" } }).state;
    expect(widgets(st)).toBe(0);
    // the store answers again with the same result (another render): still hidden
    st = st.update({ effects: setMarks.of({ marks: [], failures: [{ line: 4, result: failed }] }) }).state;
    expect(widgets(st)).toBe(0);
    // a new run of it (another `at`): back
    st = st.update({ effects: setMarks.of({ marks: [], failures: [{ line: 4, result: { ...failed, at: 3000 } }] }) }).state;
    expect(widgets(st)).toBe(1);
  });
  test("D13: a failure older than the file's last save is not drawn", () => {
    useTests.setState({ info: { ...info, files: [{ ...file, mtimeMs: 1000 }] }, results: { [failed.id]: failed }, fileResults: {}, done: {}, run: undefined });
    expect(testMarksFor(F).failures.length).toBe(1);
    useTests.setState({ info: { ...info, files: [{ ...file, mtimeMs: 5000 }] } });
    expect(testMarksFor(F).failures.length).toBe(0);
  });
});

describe("a save reads the tests again (tester m2: D13 never showed after edit + save)", () => {
  test("⌘S on a test file: /api/tests?refresh=1 follows, so the new mtime dims the old results", async () => {
    const realFetch = globalThis.fetch;
    const was = useExplorer.getState().snapshot;
    const urls: string[] = [];
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      urls.push(url);
      if (url.startsWith("/api/code/save")) return new Response(JSON.stringify({ saved: true }), { headers: { "Content-Type": "application/json" } });
      if (url.startsWith("/api/tests/state")) return new Response(JSON.stringify({ runs: [], results: [], fileResults: [] }), { headers: { "Content-Type": "application/json" } });
      if (url.startsWith("/api/tests")) return new Response(JSON.stringify(info), { headers: { "Content-Type": "application/json" } });
      return new Response("{}");
    }) as typeof fetch;
    try {
      useExplorer.setState({ snapshot: { rootDir: "/p" } as unknown as Snapshot, watchFiles: true });
      useCodeEditor.setState({ root: "/p" });
      startTests();
      await new Promise((ok) => setTimeout(ok, 50));
      urls.length = 0;
      expect(await saveBuffer(F, "x", "y")).toBe(true);
      await new Promise((ok) => setTimeout(ok, 600));
      expect(urls.some((u) => u.startsWith("/api/tests?") && u.includes("refresh=1"))).toBe(true);
    } finally {
      globalThis.fetch = realFetch;
      useExplorer.setState({ snapshot: was });
      useCodeEditor.setState({ root: undefined });
      useTests.setState({ root: undefined, info: undefined });
    }
  });
});

describe("a reload enters Tests again (tester m1, spec F4.13: pervidere.testsSpace)", () => {
  test("entering and leaving Tests is kept per project; the next session's first answer enters it again", async () => {
    const realFetch = globalThis.fetch;
    const was = useExplorer.getState().snapshot;
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.startsWith("/api/tests/state")) return new Response(JSON.stringify({ runs: [], results: [], fileResults: [] }), { headers: { "Content-Type": "application/json" } });
      if (url.startsWith("/api/tests")) return new Response(JSON.stringify({ ...info, root: "/q" }), { headers: { "Content-Type": "application/json" } });
      return new Response("{}");
    }) as typeof fetch;
    const g = globalThis as { localStorage?: unknown };
    const hadStorage = g.localStorage;
    const kept = new Map<string, string>();
    g.localStorage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) };
    try {
      startTests();
      useExplorer.setState({ snapshot: { rootDir: "/q" } as unknown as Snapshot, pluginSpace: null });
      await new Promise((ok) => setTimeout(ok, 50));
      useExplorer.getState().enterPluginSpace("tests");
      expect(readSetting("pervidere.testsSpace:/q", false)).toBe(true);
      useExplorer.getState().leavePluginSpace();
      expect(readSetting("pervidere.testsSpace:/q", false)).toBe(false);
      // a reload: the flag is there, nothing on screen yet; the project's tests answer
      writeSetting("pervidere.testsSpace:/r", true);
      useExplorer.setState({ snapshot: { rootDir: "/r" } as unknown as Snapshot });
      await loadTests();
      expect(useExplorer.getState().pluginSpace?.view).toBe("tests");
    } finally {
      globalThis.fetch = realFetch;
      g.localStorage = hadStorage;
      useExplorer.getState().leavePluginSpace(false);
      useExplorer.setState({ snapshot: was });
      useTests.setState({ root: undefined, info: undefined });
    }
  });
});

describe("the Debug tab when a debug test run ends (tester m7, spec F7 / design §2.5)", () => {
  test("\"The test run ended\" with its result, only for a debug run that's over; its menu", () => {
    expect(debugRunLine(run({ mode: "debug" }))).toBe("The test run ended: price.test.ts · 2 passed · 1 failed");
    expect(debugRunLine(run({ mode: "debug", status: "stopped" }))).toBe("The test run ended: price.test.ts · stopped");
    expect(debugRunLine(run({ mode: "debug", status: "running" }))).toBeUndefined();
    expect(debugRunLine(run({ mode: "run" }))).toBeUndefined();
    expect(debugRunLine(undefined)).toBeUndefined();
    expect(labels(debugRunMenu(run({ mode: "debug" })))).toEqual(["Show in Tests", "|", "Copy"]);
  });
});

describe("the workspace's empty state (tester m8)", () => {
  test("no test files: \"No test files yet\" and no Run; else not run (Run) / pick a test", () => {
    expect(emptyCopy({ ...info, files: [] }, undefined)).toEqual({ title: "No test files yet", description: "Looked for *.test.* / *.spec.* / __tests__/", run: false });
    expect(emptyCopy(info, undefined)).toMatchObject({ title: "Not run yet", run: true });
    expect(emptyCopy(info, run())).toMatchObject({ title: "Pick a test", run: false });
  });
});

describe("settings that were cleared read as unset after a reload (found by the m1 reload step)", () => {
  test("a cleared filter and folds: no null kept; an old stored null reads as the default", async () => {
    const g = globalThis as { localStorage?: unknown };
    const had = g.localStorage;
    const kept = new Map<string, string>();
    g.localStorage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) };
    const realFetch = globalThis.fetch;
    const was = useExplorer.getState().snapshot;
    globalThis.fetch = (async () => new Response(JSON.stringify({ error: "no" }), { status: 500 })) as unknown as typeof fetch;
    try {
      setTestsFilter({ text: "cart" });
      setTestsFilter({ text: "" });
      expect(kept.has("pervidere.testsFilter")).toBe(false);
      kept.set("pervidere.testsFilter", "null");
      expect(storedFilter()).toEqual({ text: "" });
      useTests.setState({ root: "/f", folded: {} });
      toggleRow("a");
      toggleRow("a");
      expect(kept.has("pervidere.testsOpen:/f")).toBe(false);
      kept.set("pervidere.testsOpen:/g", "null");
      kept.set("pervidere.testsPicked:/g", "null");
      useExplorer.setState({ snapshot: { rootDir: "/g" } as unknown as Snapshot });
      await loadTests();
      expect(useTests.getState().folded).toEqual({});
      expect(useTests.getState().picked).toBeUndefined();
    } finally {
      g.localStorage = had;
      globalThis.fetch = realFetch;
      useExplorer.setState({ snapshot: was });
      useTests.setState({ root: undefined, info: undefined, error: undefined, folded: {} });
    }
  });
});

describe("fix round 2 (implementation review R1, R2, R4, R5, N1, N2, N9, N12)", () => {
  const snap = { schemaVersion: 3, createdAt: "", rootDir: "/p", framework: "react", stats: { files: 0, durationMs: 0, phases: {}, cacheHits: 0, types: false }, edges: [], nodes: { "src/price.ts#price": { id: "src/price.ts#price", kind: "function", name: "price", filePath: "src/price.ts" }, "src/lonely.ts#x": { id: "src/lonely.ts#x", kind: "function", name: "x", filePath: "src/lonely.ts" } } } as unknown as Snapshot;
  /** The scopes POSTed to /api/tests/run while `fn` runs (each answered 400, so nothing follows). */
  async function posted(fn: () => void): Promise<{ path?: string; scope: unknown; mode: string }[]> {
    const realFetch = globalThis.fetch;
    const bodies: { path?: string; scope: unknown; mode: string }[] = [];
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).startsWith("/api/tests/run")) bodies.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ error: "no" }), { status: 400, headers: { "Content-Type": "application/json" } });
    }) as typeof fetch;
    try {
      fn();
      for (let i = 0; i < 10; i++) await new Promise((ok) => setTimeout(ok, 5));
    } finally {
      globalThis.fetch = realFetch;
    }
    return bodies;
  }
  beforeEach(() => {
    useExplorer.getState().setSnapshot(snap, "s.json");
    useTests.setState({ info, results: {}, fileResults: {}, done: {}, run: undefined, picked: undefined, starting: undefined, root: "/p", filter: { text: "" } });
  });

  test("R1: ⌃⇧R / ⌃⇧D on the diagram, render tree and call tree run the selected element's tests (F10)", async () => {
    for (const view of ["diagram", "tree", "calls"] as const) {
      // (the diagram: its panel worked in; a tree: the editor's view)
      useExplorer.setState({ ...(view === "diagram" ? { panels: { diagram: true, preview: false }, area: "diagram" as const } : { viewMode: view, area: "editor" as const }), pluginSpace: null, selectedId: "src/price.ts#price", inspectedId: undefined });
      expect(await posted(() => runInContext("run"))).toEqual([{ path: "/p", scope: { package: "", files: [F] }, mode: "run" }]);
      expect(await posted(() => runInContext("debug"))).toEqual([{ path: "/p", scope: { package: "", files: [F] }, mode: "debug" }]);
    }
    // an element whose file has no tests: nothing runs
    useExplorer.setState({ panels: { diagram: true, preview: false }, area: "diagram", selectedId: "src/lonely.ts#x" });
    expect(await posted(() => runInContext("run"))).toEqual([]);
    useExplorer.setState({ selectedId: undefined });
  });
  test("N9: in Tests with nothing picked the Code file under the workspace doesn't run", async () => {
    useCodeEditor.setState({ active: F, caret: {} });
    useExplorer.setState({ viewMode: "code", area: "editor", pluginSpace: { view: "tests" } as never, selectedId: undefined });
    expect(await posted(() => runInContext("run"))).toEqual([]);
    useExplorer.setState({ pluginSpace: null });
    expect(await posted(() => runInContext("run"))).toEqual([{ path: "/p", scope: { package: "", files: [F] }, mode: "run" }]);
    useCodeEditor.setState({ active: undefined });
    useExplorer.setState({ viewMode: "code", area: "editor" });
  });
  test("R2: no run markers on a file that can't run here (not installed, e2e); its failures still show", () => {
    const vt: TestFile = { ...file, file: "vt/a.test.ts", package: "vt" };
    const e2e: TestFile = { ...file, file: "e2e/home.spec.ts", e2e: true };
    useTests.setState({ info: { ...info, packages: [...info.packages, { ...pkg, runner: "playwright", state: "unsupported", why: "listed", can: { ...pkg.can, run: false } }], files: [file, vt, e2e] } });
    expect(testMarksFor(F).marks.length).toBeGreaterThan(0);
    expect(testMarksFor("vt/a.test.ts").marks).toEqual([]);
    expect(testMarksFor("e2e/home.spec.ts").marks).toEqual([]);
  });
  test("R4: Reset Tests clears pervidere.testsSpace:<root> too (F4)", () => {
    const keys = RECOVERY.tests.reset!.keys;
    expect(keys("pervidere.testsSpace:/p")).toBe(true);
    expect(RECOVERY.tests.reset!.what).toContain("open");
  });
  test("R5: \"Tests: Run failed\" is in the palette only when something failed (F10 AC 3)", () => {
    const ids = () => testsCommands().map((c) => c.id);
    expect(ids()).toContain("tests.runAll");
    expect(ids()).not.toContain("tests.runFailed");
    useTests.setState({ results: { [testId(F, ["price", "b"])]: res(["price", "b"], "failed") } });
    expect(ids()).toContain("tests.runFailed");
    useTests.setState({ results: {}, fileResults: { [F]: { file: F, status: "failed", errors: [{ message: "SyntaxError", frames: [] }], run: "r1", at: 1 } } });
    expect(ids()).toContain("tests.runFailed");
  });
  test("R3: the panel bar's menu (the tree area's + Hide the side panel); the Result / Output strip's", () => {
    expect(labels(panelBarMenu())).toEqual(["Run all", "Run failed", "Run all with coverage", "Stop", "Watch", "Watch with coverage", "|", "Refresh", "Collapse all", "|", "Show setup", "|", "Hide the side panel", "|", "Clear results"]);
    expect(labels(detailTabsMenu("result", "node x"))).toEqual(["Show Result", "Show Output", "Show Coverage", "|", "Copy command line"]);
    expect(labels(detailTabsMenu("output", undefined))).toEqual(["Show Result", "Show Output", "Show Coverage"]);
    const shown = detailTabsMenu("output", undefined).find((e) => e.type === "item" && e.value === "tab-output") as Extract<MenuEntry, { type: "item" }>;
    expect(shown.disabled).toBe(true);
  });
  test("N1 / N2 / N12: no ⌃⇧R hint on Run all; navigate first; Run off for a package that can't run", () => {
    const runAllItem = treeAreaMenu().find((e) => e.type === "item" && e.value === "run-all") as Extract<MenuEntry, { type: "item" }>;
    expect(runAllItem.hint).toBeUndefined();
    const leaf = file.nodes[0]!.children![1]!;
    expect(labels(detailMenu({ file, node: leaf }, "node x"))).toEqual(["Open test", "|", "Run", "Debug", "|", "Copy command line"]);
    expect(labels(runnerMenu(info.packages[1]!))).toEqual(["Show setup", "Open package.json", "|", "Install", "|", "Copy runner and version"]);
    expect(labels(evidenceMenu(info.packages[1]!, "x"))).toEqual(["Open package.json", "|", "Install", "|", "Copy evidence line", "Copy runner and version"]);
    const vt: TestFile = { ...file, file: "vt/a.test.ts", package: "vt" };
    const runOf = (es: MenuEntry[], v: string) => es.find((e) => e.type === "item" && e.value === v) as Extract<MenuEntry, { type: "item" }>;
    expect(runOf(popoverRowMenu(vt), "run").disabled).toBe(true);
    expect(runOf(popoverRowMenu(file), "run").disabled).toBe(false);
    useTests.setState({ info: { ...info, files: [file, vt], links: { "src/v.ts": [{ test: "vt/a.test.ts", by: "name" }] } } });
    expect(runOf(elementTestsGroup("src/v.ts"), "tests-run").disabled).toBe(true);
  });
});

import { beforeEach, describe, expect, test } from "bun:test";
import type { MenuEntry } from "@rae/design-system";
import type { Snapshot } from "@rae/schema";
import { type TestFile, type TestResult, type TestRunSummary, type TestsInfo, testId } from "@rae/schema/tests";
import { INSTALL_SCRIPT } from "@rae/schema";
import { useScripts } from "../src/lib/scripts.ts";
import { usePanel } from "../src/lib/panel.ts";
import { barMenu, chipMenu, tableRowMenu, detailMenu, elementTestsGroup, expectedMenu, failureMenu, fileMenu, frameMenu, gutterMenu, nodeMenu, packageMenu, popoverRowMenu, runnerMenu, tabMenu, treeAreaMenu } from "../src/components/tests/testsMenu.tsx";
import { applyEvents, canRunPackage, defaultPackage, loadTestState, parsePkgKey, pkgRowKey, useTests } from "../src/lib/tests.ts";
import { ago, barMatch, barStatus, countLeaves, dur, fileShown, fileView, filesOf, filterNodes, packageOfFile, rovingKey, isStale, linkPieces, nodeStatus, type RunCtx, rollup, sideBySide, snippet, summaryLine, testKeyOf } from "../src/lib/testsView.ts";
import { isSpaceView, useExplorer } from "../src/store.ts";
import { pickSideView } from "../src/lib/sideViews.ts";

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
const pkg = { dir: "", runner: "fake" as const, evidence: ["rae-fake.json"], state: "ready" as const, can: { run: true, debug: true, coverage: true, branches: true, live: true }, manager: "bun" as const };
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

describe("bits", () => {
  test("snippet ±4 lines with the line marked; expected / received rows; path:line links (A19)", () => {
    const text = Array.from({ length: 20 }, (_, i) => `l${i + 1}`).join("\n");
    const s = snippet(text, 9);
    expect(s.map((l) => l.n)).toEqual([5, 6, 7, 8, 9, 10, 11, 12, 13]);
    expect(s.find((l) => l.at)?.text).toBe("l9");
    expect(sideBySide('{\n  "a": 99,\n}', '{\n  "a": 25,\n}')).toEqual([{ e: "{", a: "{", eOnly: false, aOnly: false }, { e: '  "a": 99,', a: '  "a": 25,', eOnly: true, aOnly: true }, { e: "}", a: "}", eOnly: false, aOnly: false }]);
    expect(linkPieces("at src/a.test.ts:9:5 here")).toEqual([{ text: "at " }, { text: "src/a.test.ts:9:5", file: "src/a.test.ts", line: 9 }, { text: " here" }]);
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
    expect(labels(nodeMenu(file, leaf, failed()))).toEqual(["Open test", "Open source file", "|", "Run", "Debug", "|", "Copy", "Show in", "|", "Ask Claude to fix"]);
    expect(labels(nodeMenu(file, file.nodes[0]!.children![0]!))).not.toContain("Ask Claude to fix");
  });
  test("file, package, not installed, area, chip, runner, tabs", () => {
    expect(labels(fileMenu(file))).toEqual(["Open test", "Open source file", "|", "Run", "Debug", "Run failed here", "|", "Copy", "Show in", "|", "Ask Claude to fix"]);
    expect(labels(packageMenu(pkg))).toEqual(["Run", "Debug", "Run failed here", "|", "Show setup", "|", "Copy"]);
    expect(labels(packageMenu(info.packages[1]!))).toEqual(["Show setup", "|", "Install", "|", "Copy why", "Open package.json"]);
    // destructive last (code review S6)
    expect(labels(treeAreaMenu())).toEqual(["Run all", "Run failed", "Stop", "|", "Refresh", "Collapse all", "|", "Show setup", "|", "Clear results"]);
    expect(labels(chipMenu("failed"))).toEqual(["Only this", "Clear filter"]);
    expect(labels(runnerMenu(info.packages[1]!))).toEqual(["Show setup", "|", "Copy runner and version", "|", "Install", "Open package.json"]);
    expect(labels(tabMenu("output"))).toEqual(["Show"]);
  });
  test("detail: frame, expected / received, header", () => {
    expect(labels(frameMenu({ file: F, line: 9, own: true }, false, () => {}))).toEqual(["Open at line", "Show snippet", "|", "Copy path:line"]);
    expect(labels(expectedMenu({ message: "m", expected: "1", actual: "2", frames: [] }, ""))).toEqual(["Copy expected", "Copy received", "Copy diff"]);
    expect(labels(detailMenu({ file, node: leaf, result: failed() }, "node x"))).toEqual(["Run", "Debug", "Open test", "|", "Copy command line", "|", "Ask Claude to fix"]);
  });
  test("Code: the bar, its popover rows, a gutter marker, the failure widget, the element menu's Tests group", () => {
    expect(labels(barMenu("src/price.ts", [file], ["src/price.ts"], [failed()]))).toEqual(["Open test file", "|", "Run", "Debug", "Stop", "|", "Copy", "Show in Tests", "|", "Ask Claude to fix the failing tests", "Ask Claude to write tests for this file"]);
    expect(labels(popoverRowMenu(file))).toEqual(["Open test", "|", "Run", "Debug", "Show in Tests", "|", "Copy"]);
    expect(labels(gutterMenu(file, leaf))).toEqual(["Run b", "Debug b", "|", "Show in Tests", "|", "Copy test name"]);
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
    useScripts.setState({ run: async (name: string) => void ran.push(name) });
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

import { foldContainer, whereIs } from "../../lib/viewContainers.ts";
import type { MenuEntry } from "@pervidere/design-system";
import { IconAgent, IconCheck, IconCopy, IconCoverage, IconDebug, IconFile, IconOpen, IconPlay, IconRescan, IconStop, IconTests, IconWatch } from "@pervidere/design-system/icons";
import type { TestError, TestFile, TestFrame, TestNode, TestPackage, TestResult, TestRunSummary } from "@pervidere/schema/tests";
import { codeGroupBeside, inCodeBeside, openCode } from "../../lib/codeEditor.ts";
import { keyHint } from "../../lib/keymap.ts";
import {
  canDebugPackage,
  canRunPackage,
  clearTestResults,
  fileKey,
  installRunner,
  loadTests,
  resumeWatch,
  retryWatch,
  pkgRowKey,
  runAll,
  runFailed,
  runFiles,
  runNodes,
  setFolded,
  setTestsFilter,
  setTestsTab,
  showTests,
  stopTests,
  type TestsTab,
  toggleWatch,
  toggleWatchCoverage,
  useTests,
  projectsFor,
  toggleProject,
} from "../../lib/tests.ts";
import { watchLine } from "../../lib/testsWatch.ts";
import { debugRunLine, fileView, findNode, packageOfFile, type StatusFilter } from "../../lib/testsView.ts";
import { showCode, showEditor, useExplorer } from "../../store.ts";
import { rowFor, useCoverage } from "../../lib/coverage.ts";
import { lensToggleItem } from "../coverage/coverageMenus.tsx";
import { pathCopySubmenu, revealEntries } from "../menus/fileMenu.tsx";
import { copyText, groups, I } from "../menus/menuParts.ts";
import { askClaudeAbout, selectionGroup } from "../menus/textMenu.tsx";

/*
 * The Tests surfaces' right-click menus (design §4), in the group order of CLAUDE.md: navigate · own
 * actions · copy / reveal · Ask Claude · destructive. Test files aren't elements (A20): openMenu, not
 * the element menu. Every builder is pure over the store so test/testsMenu.test.ts can list entries.
 */

const running = () => useTests.getState().run?.status === "running";
const item = (value: string, label: string, onSelect: () => void, extra: Partial<Extract<MenuEntry, { type: "item" }>> = {}): MenuEntry => ({ type: "item", value, label, onSelect, ...extra });

/** Opens a project file in Code (the app is the IDE), leaving the Tests workspace. */
export function openInCode(file: string, line?: number) {
  // the Code group beside a tree (the editor split) when there's one, else the focused group in Code
  if (codeGroupBeside()) {
    showEditor();
    return void inCodeBeside(() => openCode({ file, line: line ?? 1 }));
  }
  showCode();
  openCode({ file, line: line ?? 1 });
}

/** The words Claude gets for a failed test: where, the message, expected / received. */
export function failureText(r: Pick<TestResult, "file" | "titles" | "line" | "errors">): string {
  const e = r.errors?.[0];
  return [`The test "${r.titles.join(" > ")}" in ${r.file}${r.line ? `:${r.line}` : ""} fails. Please fix it.`, e?.message, e?.expected !== undefined ? `Expected:\n${e.expected}` : "", e?.actual !== undefined ? `Received:\n${e.actual}` : ""].filter(Boolean).join("\n\n");
}
const askFix = (r: Pick<TestResult, "file" | "titles" | "line" | "errors">): MenuEntry => item("ask-fix", "Ask Claude to fix", () => askClaudeAbout(failureText(r)), { icon: <IconAgent size={I} /> });

/** The package can run with coverage (vitest without its provider still offers it: the callout says what to install). */
export const canCoverPackage = (dir: string) => !!useTests.getState().info?.packages.some((p) => p.dir === dir && p.state === "ready" && p.can.coverage);

/** Why a package can't be debugged (spec F2.9 / F3.4), shown on its disabled Debug; undefined when it can. */
export function debugWhy(p: Pick<TestPackage, "runner" | "can" | "state" | "debugNote"> | undefined): string | undefined {
  if (!p || (p.state === "ready" && p.can.debug)) return undefined;
  return p.debugNote?.why ?? `${p.runner} can't be debugged from here`;
}
const debugWhyOf = (file: TestFile) => debugWhy(packageOfFile(useTests.getState().info, file));
const whyNote = (file: TestFile | undefined): { note?: string } => {
  const why = file && debugWhyOf(file);
  return why ? { note: why } : {};
};

function runGroup(run: () => void, debug: (() => void) | undefined, failedHere?: () => void, coverage?: () => void, why?: string): MenuEntry[] {
  const busy = running();
  return [
    item("run", "Run", run, { icon: <IconPlay size={I} />, hint: keyHint("testRun"), disabled: busy }),
    item("debug", "Debug", debug ?? (() => {}), { icon: <IconDebug size={I} />, hint: keyHint("testDebug"), disabled: busy || !debug, ...(!debug && why ? { note: why } : {}) }),
    ...(coverage ? [item("coverage", "Run with coverage", coverage, { icon: <IconCoverage size={I} />, disabled: busy })] : []),
    ...(failedHere ? [item("run-failed", "Run failed here", failedHere, { disabled: busy })] : []),
  ];
}

/**
 * Watch mode's two entries (spec test-watch F3), in a place's own-actions group after Run · Debug ·
 * Coverage: "Watch" and "Watch with coverage", ✓ when on; off with the reason when nothing can run.
 */
export function watchItems(): MenuEntry[] {
  const w = useTests.getState().watch;
  const disabled = !w.ready;
  const check = (on: boolean) => (on ? <IconCheck size={I} /> : <IconWatch size={I} />);
  return [
    item("watch", "Watch", () => toggleWatch(), { icon: check(w.on), hint: w.on ? "On" : disabled ? "Install the runner first" : undefined, disabled }),
    item("watch-coverage", "Watch with coverage", () => (w.on && w.coverage ? toggleWatchCoverage(false) : (toggleWatchCoverage(true), w.on || toggleWatch(true))), { icon: check(w.on && w.coverage), hint: w.on && w.coverage ? "On" : undefined, disabled }),
  ];
}

/** The toolbar's Watch chip and its ▾ (F3): Toggle watch · With coverage · Retry / Resume · Stop watching │ Copy ▸ last changed files. */
export function watchChipMenu(): MenuEntry[] {
  const w = useTests.getState().watch;
  const last = w.last ?? [];
  return groups(
    [item("show-tests", "Show in Tests", () => showTests(), { icon: <IconTests size={I} /> })],
    [
      item("toggle-watch", w.on ? "Turn watch off" : "Turn watch on", () => toggleWatch(), { icon: <IconWatch size={I} />, disabled: !w.ready && !w.on }),
      item("watch-coverage", "With coverage", () => toggleWatchCoverage(), { icon: w.coverage ? <IconCheck size={I} /> : <IconCoverage size={I} />, hint: w.coverage ? "On" : undefined, disabled: !w.ready }),
      ...(w.on && w.state === "error" ? [item("retry-watch", "Retry", () => retryWatch(), { icon: <IconRescan size={I} /> })] : []),
      ...(w.on && w.paused === "loop" ? [item("resume-watch", "Resume watching", () => resumeWatch())] : []),
      item("stop-watch", "Stop watching", () => toggleWatch(false), { icon: <IconStop size={I} />, disabled: !w.on }),
    ],
    [
      {
        type: "submenu",
        value: "copy",
        label: "Copy",
        icon: <IconCopy size={I} />,
        disabled: !last.length && !w.on,
        entries: [
          item("copy-last", "Last changed files", () => copyText(last.join("\n"), "the changed files"), { disabled: !last.length }),
          item("copy-state", "Watch state", () => copyText(watchLine(w), "the watch state"), { disabled: !w.on }),
        ],
      },
    ],
  );
}

/** The status bar's Tests item (F3): Show in Tests │ Run all · Stop · Watch · Watch with coverage │ Copy. */
export function statusItemMenu(): MenuEntry[] {
  const st = useTests.getState();
  const busy = running();
  const run = st.run;
  const line = [run ? (run.status === "running" ? `Tests running: ${run.label}` : `${run.counts.passed} passed, ${run.counts.failed} failed`) : "", watchLine(st.watch)].filter(Boolean).join(" · ");
  return groups(
    [item("show-tests", "Show in Tests", () => showTests(), { icon: <IconTests size={I} /> })],
    [
      item("run-all", "Run all", () => void runAll(), { icon: <IconPlay size={I} />, disabled: busy || !st.info?.packages.some((p) => p.state === "ready" && p.can.run) }),
      item("stop", "Stop", () => void stopTests(), { icon: <IconStop size={I} />, disabled: !busy }),
      ...watchItems(),
      ...(st.watch.on && st.watch.state === "error" ? [item("retry-watch", "Retry watch", () => retryWatch(), { icon: <IconRescan size={I} /> })] : []),
    ],
    [item("copy", "Copy status", () => copyText(line, "the status"), { icon: <IconCopy size={I} />, disabled: !line })],
  );
}

/** A test / suite row (or a gutter marker's node). */
export function nodeMenu(file: TestFile, node: TestNode, result?: TestResult): MenuEntry[] {
  const sources = Object.entries(useTests.getState().info?.links ?? {}).filter(([, ls]) => ls.some((l) => l.test === file.file)).map(([s]) => s);
  const full = node.titles.join(" > ");
  return groups(
    [
      item("open", "Open test", () => openInCode(file.file, node.line), { icon: <IconOpen size={I} /> }),
      ...(sources.length ? [{ type: "submenu" as const, value: "open-source", label: "Open source file", icon: <IconFile size={I} />, entries: sources.map((s) => item(`src:${s}`, s, () => openInCode(s))) }] : []),
    ],
    runGroup(() => void runNodes([node.id]), canDebugPackage(file.package) ? () => void runNodes([node.id], "debug") : undefined, undefined, canCoverPackage(file.package) ? () => void runNodes([node.id], "coverage") : undefined, debugWhyOf(file)),
    [
      {
        type: "submenu",
        value: "copy",
        label: "Copy",
        icon: <IconCopy size={I} />,
        entries: [
          item("copy:name", "Name", () => copyText(node.title, "the test name")),
          item("copy:full", "Full name", () => copyText(full, "the full name")),
          item("copy:rel", "Relative path", () => copyText(file.file, "relative path")),
          ...(node.line ? [item("copy:line", "Path:line", () => copyText(`${file.file}:${node.line}`, "path and line"))] : []),
        ],
      },
      { type: "submenu", value: "show-in", label: "Show in", entries: [item("show-in:code", "Code", () => openInCode(file.file, node.line))] },
      ...revealEntries(file.file),
    ],
    result?.status === "failed" ? [askFix(result)] : [],
  );
}

/** A file row. */
export function fileMenu(file: TestFile): MenuEntry[] {
  const st = useTests.getState();
  const sources = Object.entries(st.info?.links ?? {}).filter(([, ls]) => ls.some((l) => l.test === file.file)).map(([s]) => s);
  const failed = Object.values(st.results).filter((r) => r.file === file.file && r.status === "failed");
  return groups(
    [
      item("open", "Open test", () => openInCode(file.file), { icon: <IconOpen size={I} /> }),
      ...(sources.length ? [{ type: "submenu" as const, value: "open-source", label: "Open source file", icon: <IconFile size={I} />, entries: sources.map((s) => item(`src:${s}`, s, () => openInCode(s))) }] : []),
    ],
    runGroup(() => void runFiles([file.file]), canDebugPackage(file.package) ? () => void runFiles([file.file], "debug") : undefined, failed.length ? () => void runNodes(failed.map((r) => r.id)) : undefined, canCoverPackage(file.package) ? () => void runFiles([file.file], "coverage") : undefined, debugWhyOf(file)),
    [pathCopySubmenu(file.file), { type: "submenu", value: "show-in", label: "Show in", entries: [item("show-in:code", "Code", () => openInCode(file.file))] }, ...revealEntries(file.file)],
    failed[0] ? [askFix(failed[0])] : [],
  );
}

/** A package row; an unsupported / not installed one has its own. */
export function packageMenu(p: TestPackage): MenuEntry[] {
  const json = p.dir ? `${p.dir}/package.json` : "package.json";
  if (p.state !== "ready")
    return groups(
      [item("setup", "Show setup", () => showSetup(p))],
      p.state === "notInstalled" ? [item("install", "Install", () => installRunner())] : [],
      [item("copy-why", "Copy why", () => copyText(p.why ?? "", "why")), item("open-pkg", "Open package.json", () => openInCode(json))],
    );
  const e2e = p.runner === "playwright";
  const browsers = p.can.browsers ?? [];
  const on = e2e ? (projectsFor(p) ?? []) : [];
  return groups(
    runGroup(() => void runAll("run", p.dir, e2e), p.can.debug ? () => void runAll("debug", p.dir) : undefined, e2e ? undefined : () => void runFailed(p.dir), p.can.coverage ? () => void runAll("coverage", p.dir) : undefined, debugWhy(p)),
    [
      item("setup", "Show setup", () => showSetup(p)),
      // the Browsers picker (F2, AC2.6): Playwright's projects, the choice kept per package
      ...(e2e && browsers.length ? [{ type: "submenu" as const, value: "browsers", label: "Browsers", entries: browsers.map((b) => item(`browser:${b.name}`, `${on.includes(b.name) ? "✓ " : ""}${b.name}${b.installed ? "" : " (not installed)"}`, () => toggleProject(p, b.name))) }] : []),
      ...(p.installHint ? [item("copy-install", "Copy install command", () => copyText(p.installHint!.command, "the command"))] : []),
      ...(p.debugNote?.command ? [item("copy-debug", "Copy debug command", () => copyText(p.debugNote!.command!, "the command"))] : []),
    ],
    [{ type: "submenu", value: "copy", label: "Copy", icon: <IconCopy size={I} />, entries: [item("copy:name", "Name", () => copyText(p.name ?? (p.dir || "project"), "name")), item("copy:rel", "Relative path", () => copyText(p.dir || ".", "relative path"))] }],
  );
}

/** The setup popover's target (TestsSidePanel listens). */
export function showSetup(p: TestPackage) {
  useTests.setState({ setupFor: pkgRowKey(p) });
}

/** The tree's empty area and the summary line (`place`: the right-clicked place's own group, before the destructive one). */
export function treeAreaMenu(place: MenuEntry[] = []): MenuEntry[] {
  const busy = running();
  const st = useTests.getState();
  const anyFailed = Object.values(st.results).some((r) => r.status === "failed");
  const firstPkg = st.info?.packages.find((p) => p.state === "ready");
  return groups(
    [
      item("run-all", "Run all", () => void runAll(), { icon: <IconPlay size={I} />, disabled: busy }),
      item("run-failed", "Run failed", () => void runFailed(), { disabled: busy || !anyFailed }),
      item("run-coverage", "Run all with coverage", () => void runAll("coverage"), { icon: <IconCoverage size={I} />, disabled: busy || !coverDefault() }),
      item("stop", "Stop", () => void stopTests(), { icon: <IconStop size={I} />, disabled: !busy }),
      ...watchItems(),
    ],
    [item("refresh", "Refresh", () => void loadTests(true)), item("collapse", "Collapse all", collapseAll)],
    firstPkg ? [item("setup", "Show setup", () => showSetup(firstPkg))] : [],
    place,
    // destructive last (CLAUDE.md group order)
    [item("clear", "Clear results", () => void clearTestResults(), { disabled: busy })],
  );
}

/** The package "Run all with coverage" means can run with coverage. */
function coverDefault(): boolean {
  const st = useTests.getState();
  const ready = st.info?.packages.filter((p) => p.state === "ready" && p.can.coverage) ?? [];
  return ready.length > 0;
}

export function collapseAll() {
  const info = useTests.getState().info;
  if (!info) return;
  const folded: Record<string, true> = {};
  for (const p of info.packages) folded[pkgRowKey(p)] = true;
  for (const f of info.files) folded[fileKey(f.file)] = true;
  setFolded(folded);
}

/** A filter chip. */
export function chipMenu(status: StatusFilter): MenuEntry[] {
  const f = useTests.getState().filter;
  return [item("only", "Only this", () => setTestsFilter({ ...f, status })), item("clear-filter", "Clear filter", () => setTestsFilter({ text: "" }), { disabled: !f.status && !f.text })];
}

/** A runner chip / the setup popover. */
export function runnerMenu(p: TestPackage): MenuEntry[] {
  const json = p.dir ? `${p.dir}/package.json` : "package.json";
  const what = `${p.runner}${p.version ? ` ${p.version}` : ""}`;
  // navigate · own · copy (CLAUDE.md group order, impl review N2)
  return groups(
    [item("setup", "Show setup", () => showSetup(p)), item("open-pkg", "Open package.json", () => openInCode(json))],
    p.state === "notInstalled" ? [item("install", "Install", () => installRunner())] : [],
    [item("copy-runner", "Copy runner and version", () => copyText(what, "the runner"))],
  );
}
/**
 * Inside the setup popover (spec F1, tester m6): an evidence line, or the popover's other space (no
 * line: no "Copy evidence line"; never "Show setup": it's open).
 */
export function evidenceMenu(p: TestPackage, line?: string): MenuEntry[] {
  return groups(
    [item("open-pkg", "Open package.json", () => openInCode(p.dir ? `${p.dir}/package.json` : "package.json"))],
    p.state === "notInstalled" ? [item("install", "Install", () => installRunner())] : [],
    [...(line ? [item("copy-evidence", "Copy evidence line", () => copyText(line, "the line"))] : []), item("copy-runner", "Copy runner and version", () => copyText(`${p.runner}${p.version ? ` ${p.version}` : ""}`, "the runner"))],
  );
}

/** A run's results in Tests: its file picked when it ran one. */
export const showRunInTests = (run: TestRunSummary) => showTests(run.files.length === 1 ? fileKey(run.files[0]!) : undefined);
/** The Debug tab's "The test run ended" line (spec F7). */
export function debugRunMenu(run: TestRunSummary): MenuEntry[] {
  return groups([item("show-tests", "Show in Tests", () => showRunInTests(run))], [item("copy", "Copy", () => copyText(debugRunLine(run) ?? run.label, "the line"))]);
}

/** The fake runner banner. */
export function bannerMenu(): MenuEntry[] {
  const p = useTests.getState().info?.packages.find((x) => x.runner === "fake");
  return groups([item("copy", "Copy", () => copyText("Test runner: fake (PERVIDERE_FAKE_TESTS=1)", "the banner"))], p ? [item("setup", "Show setup", () => showSetup(p))] : []);
}

/** "Also changed: lcov · Run" (F17, A42): Run · Copy package path. */
export function alsoChangedMenu(pkg: string): MenuEntry[] {
  const busy = useTests.getState().run?.status === "running" || !!useTests.getState().starting;
  return groups([item("run", "Run", () => void runAll("run", pkg), { icon: <IconPlay size={I} />, disabled: busy })], [item("copy", "Copy package path", () => copyText(pkg, "the package path"), { icon: <IconCopy size={I} /> })]);
}

/** "1 changed file has no linked test: fees.ts" (F17, A42): Open <file> in Code · Ask Claude to write tests for <file> · Copy. */
export function unlinkedMenu(files: readonly string[]): MenuEntry[] {
  const base = (f: string) => f.split("/").pop() ?? f;
  return groups(
    files.map((f) => item(`open:${f}`, `Open ${base(f)} in Code`, () => openInCode(f), { icon: <IconOpen size={I} /> })),
    files.map((f) => item(`ask:${f}`, `Ask Claude to write tests for ${base(f)}`, () => askClaudeAbout(`${f} changed and no test is linked to it. Please write tests for it.`), { icon: <IconAgent size={I} /> })),
    [item("copy", "Copy", () => copyText(`${files.length} changed ${files.length === 1 ? "file has" : "files have"} no linked test: ${files.join(", ")}`, "the note"), { icon: <IconCopy size={I} /> })],
  );
}

/** A stack frame row of the detail. */
export function frameMenu(f: TestFrame, open: boolean, toggle: () => void): MenuEntry[] {
  return groups([item("open-at", "Open at line", () => openInCode(f.file, f.line), { icon: <IconOpen size={I} />, disabled: !f.own }), item("snippet", open ? "Hide snippet" : "Show snippet", toggle, { disabled: !f.own })], [item("copy-line", "Copy path:line", () => copyText(`${f.file}:${f.line}`, "path and line"), { icon: <IconCopy size={I} /> })]);
}

/** Expected / received. */
export function expectedMenu(e: TestError, selection: string): MenuEntry[] {
  return groups(
    selectionGroup(selection),
    [
      item("copy-expected", "Copy expected", () => copyText(e.expected ?? "", "expected"), { disabled: e.expected === undefined }),
      item("copy-received", "Copy received", () => copyText(e.actual ?? "", "received"), { disabled: e.actual === undefined }),
      item("copy-diff", "Copy diff", () => copyText(`- Expected\n+ Received\n\n${(e.expected ?? "").split("\n").map((l) => `- ${l}`).join("\n")}\n${(e.actual ?? "").split("\n").map((l) => `+ ${l}`).join("\n")}`, "the diff")),
    ],
  );
}

/** The detail's header and empty area: the picked test / file. */
export function detailMenu(target: { file: TestFile; node?: TestNode; result?: TestResult } | undefined, command?: string): MenuEntry[] {
  if (!target) return groups(treeAreaMenu());
  const { file, node, result } = target;
  const run = () => void (node ? runNodes([node.id]) : runFiles([file.file]));
  const debug = canDebugPackage(file.package) ? () => void (node ? runNodes([node.id], "debug") : runFiles([file.file], "debug")) : undefined;
  return groups(
    [item("open", "Open test", () => openInCode(file.file, node?.line), { icon: <IconOpen size={I} /> })],
    runGroup(run, debug, undefined, undefined, debugWhyOf(file)).slice(0, 2),
    command ? [item("copy-command", "Copy command line", () => copyText(command, "the command line"), { icon: <IconCopy size={I} /> })] : [],
    result?.status === "failed" ? [askFix(result)] : [],
  );
}

/** A row of the detail's result table (a package's files, a suite's children, a file's tests): that row's own menu (S7). */
export function tableRowMenu(key: string): MenuEntry[] {
  const st = useTests.getState();
  if (key.startsWith("file:")) {
    const f = st.info?.files.find((x) => x.file === key.slice(5));
    return f ? fileMenu(f) : [];
  }
  const f = st.info?.files.find((x) => key.startsWith(`${x.file}::`));
  if (!f) return [];
  const node = findNode(fileView(f, { results: st.results, fileResults: st.fileResults, done: st.done, ...(st.run ? { run: st.run } : {}) }).nodes, key);
  return node ? nodeMenu(f, node, st.results[key]) : [];
}

/** The Result / Output tabs. */
export function tabMenu(tab: TestsTab): MenuEntry[] {
  return [item("show", "Show", () => setTestsTab(tab))];
}

/** The side panel's "TESTS" bar and its Hide button (impl review R3): the tree area's menu + Hide the side panel. */
export function panelBarMenu(): MenuEntry[] {
  return treeAreaMenu([item("hide-side", "Hide the side panel", () => foldContainer(whereIs("tests") ?? "left"))]);
}

/** The Result / Output / Coverage strip's gaps and its Copy button (impl review R3): the tabs │ Copy command line. */
export function detailTabsMenu(tab: TestsTab, command: string | undefined): MenuEntry[] {
  return groups(
    [
      item("tab-result", "Show Result", () => setTestsTab("result"), { disabled: tab === "result" }),
      item("tab-output", "Show Output", () => setTestsTab("output"), { disabled: tab === "output" }),
      item("tab-coverage", "Show Coverage", () => setTestsTab("coverage"), { disabled: tab === "coverage" }),
    ],
    command ? [item("copy-command", "Copy command line", () => copyText(command, "the command line"), { icon: <IconCopy size={I} /> })] : [],
  );
}

/** The test bar (F6) for `file` in Code: its tests and its sources. */
export function barMenu(file: string, tests: readonly TestFile[], sources: readonly string[], failed: readonly TestResult[]): MenuEntry[] {
  const busy = running();
  const pkg = tests[0]?.package;
  const files = tests.map((t) => t.file);
  const isTest = tests.length === 1 && tests[0]!.file === file;
  return groups(
    [
      ...(isTest
        ? sources.map((s) => item(`open-src:${s}`, `Open source file ${s.split("/").pop()}`, () => openInCode(s), { icon: <IconFile size={I} /> }))
        : [{ type: "submenu" as const, value: "open-test", label: "Open test file", icon: <IconOpen size={I} />, entries: files.map((f) => item(`open:${f}`, f, () => openInCode(f))) }]),
    ],
    [
      item("run", "Run", () => void runFiles(files), { icon: <IconPlay size={I} />, hint: keyHint("testRun"), disabled: busy || pkg === undefined || !canRunPackage(pkg) }),
      item("debug", "Debug", () => void runFiles(files, "debug"), { icon: <IconDebug size={I} />, hint: keyHint("testDebug"), disabled: busy || pkg === undefined || !canDebugPackage(pkg), ...whyNote(tests[0]) }),
      item("coverage", "Run with coverage", () => void runFiles(files, "coverage"), { icon: <IconCoverage size={I} />, disabled: busy || pkg === undefined || !canCoverPackage(pkg) }),
      item("stop", "Stop", () => void stopTests(), { icon: <IconStop size={I} />, disabled: !busy }),
      ...watchItems(),
      ...(tests[0] && packageOfFile(useTests.getState().info, tests[0])?.state === "notInstalled" ? [item("install", "Install", () => installRunner(), { disabled: busy })] : []),
    ],
    [
      lensToggleItem(),
      item("missing", "Show what's missing", () => useCoverage.setState({ missingFor: { file: isTest ? (sources[0] ?? file) : file, x: Math.round(window.innerWidth / 2), y: 120 } }), { disabled: !rowFor(isTest ? (sources[0] ?? file) : file) }),
    ],
    [
      { type: "submenu", value: "copy", label: "Copy", icon: <IconCopy size={I} />, entries: [...files.map((f) => item(`copy-test:${f}`, `Test path ${f.split("/").pop()}`, () => copyText(f, "the test path"))), ...(isTest ? sources : [file]).map((s) => item(`copy-src:${s}`, `Source path ${s.split("/").pop()}`, () => copyText(s, "the source path")))] },
      item("show-in-tests", "Show in Tests", () => showTests(fileKey(files[0]!)), { icon: <IconTests size={I} /> }),
    ],
    [
      ...(failed[0] ? [item("ask-fix", "Ask Claude to fix the failing tests", () => askClaudeAbout(failed.map(failureText).join("\n\n---\n\n")), { icon: <IconAgent size={I} /> })] : []),
      item("ask-write", "Ask Claude to write tests for this file", () => askClaudeAbout(`Please write tests for ${isTest ? (sources[0] ?? file) : file}${files.length ? ` (existing tests: ${files.join(", ")})` : ""}.`), { icon: <IconAgent size={I} /> }),
    ],
  );
}

/** A row of the "N test files" popover. */
export function popoverRowMenu(f: TestFile): MenuEntry[] {
  const busy = running();
  return groups(
    [item("open", "Open test", () => openInCode(f.file), { icon: <IconOpen size={I} /> })],
    [item("run", "Run", () => void runFiles([f.file]), { disabled: busy || !canRunPackage(f.package) }), item("debug", "Debug", () => void runFiles([f.file], "debug"), { disabled: busy || !canDebugPackage(f.package), ...whyNote(f) }), item("show-in-tests", "Show in Tests", () => showTests(fileKey(f.file)))],
    [pathCopySubmenu(f.file)],
  );
}

/** A gutter run marker (D: Run · Debug │ Show in Tests │ Copy test name). */
export function gutterMenu(file: TestFile, node: TestNode): MenuEntry[] {
  const busy = running();
  return groups(
    [
      item("run", `Run ${node.title}`, () => void runNodes([node.id]), { icon: <IconPlay size={I} />, hint: keyHint("testRun"), disabled: busy }),
      item("debug", `Debug ${node.title}`, () => void runNodes([node.id], "debug"), { icon: <IconDebug size={I} />, hint: keyHint("testDebug"), disabled: busy || !canDebugPackage(file.package), ...whyNote(file) }),
      item("coverage", "Run with coverage", () => void runNodes([node.id], "coverage"), { icon: <IconCoverage size={I} />, disabled: busy || !canCoverPackage(file.package) }),
    ],
    [item("show-in-tests", "Show in Tests", () => showTests(node.id), { icon: <IconTests size={I} /> })],
    [item("copy-name", "Copy test name", () => copyText(node.titles.join(" > "), "the test name"), { icon: <IconCopy size={I} /> })],
  );
}

/** The failure widget under a failing line. */
export function failureMenu(file: TestFile, r: TestResult): MenuEntry[] {
  return groups(
    [item("show-in-tests", "Show in Tests", () => showTests(r.id), { icon: <IconTests size={I} /> }), item("debug", "Debug", () => void runNodes([r.id], "debug"), { icon: <IconDebug size={I} />, disabled: running() || !canDebugPackage(file.package), ...whyNote(file) })],
    [item("copy-message", "Copy message", () => copyText(r.errors?.[0]?.message ?? "", "the message"), { icon: <IconCopy size={I} /> })],
    [askFix(r)],
  );
}

/** The element menu's Tests group (a source element whose file has tests): Run tests · Debug tests · Show in Tests. */
export function elementTestsGroup(filePath: string | undefined): MenuEntry[] {
  if (!filePath) return [];
  const info = useTests.getState().info;
  const links = info?.links[filePath];
  const tests = (links ?? []).map((l) => info!.files.find((f) => f.file === l.test)).filter((f): f is TestFile => !!f);
  if (!tests.length) return [];
  const busy = running();
  const files = tests.map((t) => t.file);
  return [
    item("tests-run", "Run tests", () => void runFiles(files), { icon: <IconPlay size={I} />, hint: keyHint("testRun"), disabled: busy || !canRunPackage(tests[0]!.package) }),
    item("tests-debug", "Debug tests", () => void runFiles(files, "debug"), { icon: <IconDebug size={I} />, disabled: busy || !canDebugPackage(tests[0]!.package), ...whyNote(tests[0]) }),
    item("tests-show", "Show in Tests", () => showTests(fileKey(files[0]!)), { icon: <IconTests size={I} /> }),
  ];
}


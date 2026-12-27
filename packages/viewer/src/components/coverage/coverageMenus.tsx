import type { MenuEntry } from "@pervidere/design-system";
import { IconAgent, IconCheck, IconCode, IconCopy, IconCoverage, IconDebug, IconOpen, IconPlay, IconTests, IconTrash } from "@pervidere/design-system/icons";
import { type CoverageSnapshotInfo, type CoverageSummary, type CoverageSummaryRow, lineRanges, type MissingBranch, missingWords, pctText } from "@pervidere/schema/coverage";
import type { TestFile } from "@pervidere/schema/tests";
import { nodePos, openCode } from "../../lib/codeEditor.ts";
import { againScope, clearCoverage, elementCoverageNow, deleteSnapshot, pinSnapshot, type ProviderCallout, rowFor, setCoverageMode, showSnapshot, shownSummaries, toggleCoverageLens, useCoverage } from "../../lib/coverage.ts";
import { coverageLine, type ElementCov } from "../../lib/coverageLens.ts";
import { keyHint } from "../../lib/keymap.ts";
import { runAll, runFiles, runTests, setTestsTab, showTests, useTests } from "../../lib/tests.ts";
import { diagramShown, useExplorer } from "../../store.ts";
import { revealInProjectTree } from "../menus/elementMenu.tsx";
import { pathCopySubmenu } from "../menus/fileMenu.tsx";
import { copyText, groups, I, later } from "../menus/menuParts.ts";
import { askClaudeAbout } from "../menus/textMenu.tsx";
import { openInView } from "../../lib/follow.ts";
import type { SortKey } from "../../lib/coverageView.ts";
import { askRunName } from "../../lib/runName.ts";
import { useChangedLines } from "../../lib/coverageChanged.ts";
import { closeCoverageSplit, openCoverageSplit, SPLIT_LABEL, splitOpen, type SplitView } from "../../lib/coverageSplit.ts";
import { setCoverageSync } from "../../lib/coverage.ts";
import { runChangedTests } from "../../lib/testsChanged.ts";
import { compareWithSubmenu } from "./compareWith.tsx";
import { compareRuns } from "../../lib/coverageCompareOpen.ts";

/** The run picker's "Compare with the shown one": this run and its package's shown run. */
function compareWithShown(info: CoverageSnapshotInfo) {
  const shown = shownSummaries().find((x) => x.snapshot.package === info.package)?.snapshot;
  if (shown && shown.id !== info.id) compareRuns(info, shown);
}
export { openMenuBelow } from "../../lib/menuHost.ts";
import { canCoverPackage, openInCode, showSetup } from "../tests/testsMenu.tsx";

/*
 * The coverage lens's right-click menus (design §4, spec F8–F15), in CLAUDE.md's group order:
 * navigate · the place's own actions · copy and reveal · Ask Claude · destructive. Pure over the
 * stores, so test/coverageMenus.test.ts lists their entries.
 */

const item = (value: string, label: string, onSelect: () => void, extra: Partial<Extract<MenuEntry, { type: "item" }>> = {}): MenuEntry => ({ type: "item", value, label, onSelect, ...extra });
const running = () => useTests.getState().run?.status === "running" || !!useTests.getState().starting;

/** "Coverage lens" (✓ while on), with its key. */
export function lensToggleItem(): MenuEntry {
  const on = useCoverage.getState().mode !== "off";
  return item("lens", "Coverage lens", toggleCoverageLens, { icon: on ? <IconCheck size={I} /> : <IconCoverage size={I} />, hint: keyHint("coverageLens") });
}

/** Coverage lens ▸ Off / All code / Changed lines (disabled with its reason: no git, no change). */
export function lensSubmenu(label = "Coverage lens"): MenuEntry {
  const mode = useCoverage.getState().mode;
  const reason = useChangedLines.getState().reason;
  return {
    type: "submenu",
    value: "lens-mode",
    label,
    icon: <IconCoverage size={I} />,
    entries: [
      item("mode:off", "Off", () => setCoverageMode("off"), { hint: mode === "off" ? "✓" : undefined }),
      item("mode:all", "All code", () => setCoverageMode("all"), { hint: mode === "all" ? "✓" : keyHint("coverageLens") }),
      item("mode:changed", reason && mode !== "changed" ? `Changed lines (${reason.toLowerCase()})` : "Changed lines", () => setCoverageMode("changed"), { hint: mode === "changed" ? "✓" : undefined, disabled: !!reason && mode !== "changed" }),
    ],
  };
}

/** Side by side with ▸ Render tree / Call tree / Diagram · Close the split (F16). */
export function sideBySideEntries(): MenuEntry[] {
  const st = useExplorer.getState();
  const open = splitOpen();
  return [
    ...(["tree", "calls", "diagram"] as SplitView[]).map((v) => item(`split:${v}`, SPLIT_LABEL[v], later(() => openCoverageSplit(v)), { hint: open && (v === "diagram" ? diagramShown(st) : !diagramShown(st) && st.viewMode === v) ? "✓" : undefined })),
    { type: "separator" as const },
    item("split:close", "Close the split", closeCoverageSplit, { disabled: !open }),
  ];
}
export function sideBySideSubmenu(label = "Side by side with"): MenuEntry {
  return { type: "submenu", value: "split", label, entries: sideBySideEntries() };
}
/** Follow between the panes ✓ (F16). */
export function followItem(): MenuEntry {
  const on = useCoverage.getState().sync;
  return item("follow", "Follow between the panes", () => setCoverageSync(!on), { icon: on ? <IconCheck size={I} /> : undefined });
}
/** Run tests for my changes (F17). */
export function runChangedItem(): MenuEntry {
  return item("run-changed", "Run tests for my changes", () => void runChangedTests("coverage"), { icon: <IconPlay size={I} />, disabled: running() || !!useChangedLines.getState().reason });
}


/** The test files linked to a source file (by name first). */
export function testsOf(file: string): TestFile[] {
  const info = useTests.getState().info;
  return (info?.links[file] ?? []).map((l) => info!.files.find((f) => f.file === l.test)).filter((f): f is TestFile => !!f);
}
/** Runs a source file's tests with coverage (undefined: it has none, or its package can't). */
export function runFileTestsWithCoverage(file: string): (() => void) | undefined {
  const tests = testsOf(file);
  if (!tests.length || !canCoverPackage(tests[0]!.package)) return undefined;
  return () => void runFiles(tests.map((t) => t.file), "coverage");
}
const runTestsItem = (file: string, label = "Run its tests with coverage") => {
  const run = runFileTestsWithCoverage(file);
  return item("cov-run-tests", label, run ?? (() => {}), { icon: <IconPlay size={I} />, disabled: !run || running() });
};

/** "Run all with coverage" (the default package). */
export const runAllCoverageItem = () => item("run-all-coverage", "Run all with coverage", () => void runAll("coverage"), { icon: <IconCoverage size={I} />, disabled: running() || !useTests.getState().info?.packages.some((p) => p.state === "ready" && p.can.coverage) });

/** Run again: the shown run's scope, with coverage. */
export function runAgain(summary: CoverageSummary | undefined) {
  const scope = againScope(summary);
  if (scope) void runTests(scope, "coverage");
  else void runAll("coverage");
}

/** "Statements 59% · Branches 63.3% · Functions 50% · Lines 60% (all tests in shop)". */
export function summaryText(sum: CoverageSummary): string {
  const t = sum.snapshot.total;
  return `Statements ${pctText(t.statements)}% · Branches ${t.branches ? `${pctText(t.branches)}%` : "not reported"} · Functions ${pctText(t.functions)}% · Lines ${pctText(t.lines)}% (${sum.snapshot.scope.label})`;
}

export function showCoverageTab() {
  setTestsTab("coverage");
  showTests();
}

/** Keep as a baseline… (a name, asked in the app) / Rename… · Unpin for a kept run (F11 AC 7). */
function keepEntries(info: CoverageSnapshotInfo | undefined, keepLabel: string): MenuEntry[] {
  if (!info) return [item("keep", keepLabel, () => {}, { disabled: true })];
  return info.pinned ? [item("rename", "Rename the kept run…", later(() => askRunName(info))), item("unpin", "Unpin", () => void pinSnapshot(info.id, null))] : [item("keep", keepLabel, later(() => askRunName(info)))];
}

/** The Coverage bar (F12 AC 9): Coverage ▸ │ Run again · Keep this run as a baseline │ Copy summary · Show in Tests │ Clear coverage. */
export function coverageBarMenu(): MenuEntry[] {
  const shown = shownSummaries()[0];
  return groups(
    [lensSubmenu("Coverage")],
    [sideBySideSubmenu(), followItem()],
    [item("run-again", "Run again with coverage", () => runAgain(shown), { icon: <IconPlay size={I} />, disabled: running() }), ...keepEntries(shown?.snapshot, "Keep this run as a baseline…"), compareWithSubmenu(), runChangedItem()],
    [item("copy-summary", "Copy summary", () => copyText(shown ? summaryText(shown) : "", "the summary"), { icon: <IconCopy size={I} />, disabled: !shown }), item("show-tests", "Show in Tests", showCoverageTab, { icon: <IconTests size={I} /> })],
    [item("clear", "Clear coverage", () => void clearCoverage(), { icon: <IconTrash size={I} />, disabled: !shown })],
  );
}

/** A legend key (T2): Copy what it means │ Coverage lens ▸ (the bar's own menu has the rest). */
export function legendKeyMenu(meaning: string): MenuEntry[] {
  return groups([item("copy-meaning", "Copy what it means", () => copyText(meaning, "the meaning"), { icon: <IconCopy size={I} /> })], [lensSubmenu()]);
}

/** The legend's ? popover: Copy this note │ Coverage lens ▸. */
export function legendHelpMenu(note: string): MenuEntry[] {
  return groups([item("copy-note", "Copy this note", () => copyText(note, "the note"), { icon: <IconCopy size={I} /> })], [lensSubmenu()]);
}

/** The status bar's coverage item (F10). */
export function coverageStatusMenu(): MenuEntry[] {
  return groups([lensSubmenu()], [runAllCoverageItem(), ...(shownSummaries().length ? [compareWithSubmenu()] : [])], [item("show-tests", "Show in Tests", showCoverageTab, { icon: <IconTests size={I} /> })]);
}

/** A What's missing item: Go to line · Show snippet │ Copy │ Ask Claude to write a test for this. */
export function missingItemMenu(file: string, line: number, text: string, opts: { go: () => void; snippet?: { open: boolean; toggle: () => void } }): MenuEntry[] {
  return groups(
    [item("go", "Go to line", opts.go, { icon: <IconOpen size={I} /> }), ...(opts.snippet ? [item("snippet", opts.snippet.open ? "Hide snippet" : "Show snippet", opts.snippet.toggle)] : [])],
    [item("copy", "Copy", () => copyText(`${file}:${line} ${text}`, "the item"), { icon: <IconCopy size={I} /> })],
    [item("ask", "Ask Claude to write a test for this", () => askClaudeAbout(`${file}:${line}: ${text}. No test reaches it. Please write a test that does.`), { icon: <IconAgent size={I} /> })],
  );
}

/** A line's strip / an underlined range in Code (F9 menu). */
export function codeStripMenu(file: string, line: number, info: { text: string; hits?: number; sentence?: string; branch?: MissingBranch; risk?: boolean }, act: { missing: () => void; next: () => void; prev: () => void }): MenuEntry[] {
  const what = info.branch ? info.branch.label.replace(/^[^·]+· /, "") : info.hits === 0 ? "never ran" : info.hits !== undefined ? `ran ${info.hits}×` : "not measured";
  return groups(
    [item("missing", "Show what's missing", act.missing), item("next", "Next uncovered", act.next, { hint: keyHint("nextUncovered") }), item("prev", "Previous uncovered", act.prev, { hint: keyHint("prevUncovered") })],
    // the place's own actions: the lens's switch with the run (impl review N5: it sat after Copy)
    [
      // F16: this line in a tree beside Code (the file stays open: A34)
      { type: "submenu", value: "show-this-in", label: "Show this in", entries: (["tree", "calls", "diagram"] as SplitView[]).map((v) => item(`show-in:${v}`, SPLIT_LABEL[v], later(() => openCoverageSplit(v)))) },
      runTestsItem(file, "Run this file's tests with coverage"),
      // F17: the ⚠ mark's own entry
      ...(info.risk ? [item("run-change", "Run the tests for this change", () => void runChangedTests("coverage", [file]), { icon: <IconPlay size={I} />, disabled: running() })] : []),
      item("lens-off", "Coverage lens: off", () => setCoverageMode("off"), { hint: keyHint("coverageLens") }),
    ],
    [
      item("copy-line", `Copy "line ${line}: ${what}"`, () => copyText(`line ${line}: ${what}`, "the line"), { icon: <IconCopy size={I} /> }),
      item("copy-hits", "Copy hit count", () => copyText(info.hits === undefined ? "not measured" : String(info.hits), "the hit count"), { disabled: info.hits === undefined }),
    ],
    [
      item("ask", info.branch ? "Ask Claude to write a test for this branch" : "Ask Claude to write a test for this line", () => askClaudeAbout(`${file}:${line}\n${info.text.trim()}\n\n${info.sentence ?? what}. Please write a test that covers it.`), {
        icon: <IconAgent size={I} />,
      }),
    ],
  );
}

/** A Coverage tab row (F8 menu). */
export function coverageRowMenu(row: CoverageSummaryRow, missingLines: number[], openLens: () => void): MenuEntry[] {
  const tests = testsOf(row.file);
  const id = row.file;
  const st = useExplorer.getState();
  const has = !!st.snapshot?.nodes[id];
  const text = `${row.file}  Statements ${pctText(row.statements)}% · Branches ${row.branches ? `${pctText(row.branches)}%` : "–"} · Functions ${pctText(row.functions)}% · Lines ${pctText(row.lines)}%${row.missing ? ` · missing ${missingWords(row.missing)}` : ""}`;
  return groups(
    [
      item("open-lens", "Open file with the lens", openLens, { icon: <IconCode size={I} /> }),
      ...(tests.length ? [{ type: "submenu" as const, value: "open-tests", label: "Open its tests", icon: <IconTests size={I} />, entries: tests.map((t) => item(`open:${t.file}`, t.file, () => openInCode(t.file))) }] : []),
    ],
    [runTestsItem(row.file)],
    [
      {
        type: "submenu",
        value: "copy",
        label: "Copy",
        icon: <IconCopy size={I} />,
        entries: [item("copy:path", "Path", () => copyText(row.file, "the path")), item("copy:row", "The row as text", () => copyText(text, "the row")), item("copy:lines", "Missing lines", () => copyText(lineRanges(missingLines), "the lines"), { disabled: !missingLines.length })],
      },
      {
        type: "submenu",
        value: "show-in",
        label: "Show in",
        entries: [
          item("show:code", "Code", () => openInCode(row.file)),
          item("show:render", "Render tree", later(() => openInView(id, "tree")), { disabled: !has }),
          item("show:calls", "Call tree", later(() => openInView(id, "calls")), { disabled: !has }),
          item("show:diagram", "Diagram", later(() => openInView(id, "diagram")), { disabled: !has }),
          item("show:tree", "Project tree", later(() => revealInProjectTree(id)), { disabled: !has }),
        ],
      },
    ],
    [item("ask", "Ask Claude to write tests for what's missing", () => askClaudeAbout(`${row.file} has untested code (${row.missing ? missingWords(row.missing) : "see the coverage"}${missingLines.length ? `; lines never run: ${lineRanges(missingLines)}` : ""}). Please write tests for what's missing.`), { icon: <IconAgent size={I} /> })],
  );
}

export const SORT_LABEL: Record<SortKey, string> = { file: "File", statements: "Statements", branches: "Branches", functions: "Functions", lines: "Lines", missing: "Missing" };

/** The table's header: Sort by ▸ · Reset sort. */
export function coverageHeaderMenu(sort: { key: SortKey; desc: boolean }, set: (s: { key: SortKey; desc: boolean } | undefined) => void, changedOnly?: { on: boolean; toggle: () => void }): MenuEntry[] {
  return [
    ...(changedOnly ? [item("changed-only", "Changed files only", changedOnly.toggle, { hint: changedOnly.on ? "✓" : undefined }), { type: "separator" as const }] : []),
    {
      type: "submenu",
      value: "sort",
      label: "Sort by",
      entries: (Object.keys(SORT_LABEL) as SortKey[]).map((k) => item(`sort:${k}`, SORT_LABEL[k], () => set({ key: k, desc: k === sort.key ? !sort.desc : false }), { hint: k === sort.key ? (sort.desc ? "▼" : "▲") : undefined })),
    },
    item("reset-sort", "Reset sort", () => set(undefined)),
  ];
}

/** The Coverage tab's empty area / the run picker's: Run all with coverage │ Clear coverage. */
export function coverageAreaMenu(): MenuEntry[] {
  return groups([runAllCoverageItem()], [item("clear", "Clear coverage", () => void clearCoverage(), { icon: <IconTrash size={I} />, disabled: !shownSummaries().length })]);
}

/** The meters: Copy summary. */
export function metersMenu(sum: CoverageSummary): MenuEntry[] {
  return [item("copy-summary", "Copy summary", () => copyText(summaryText(sum), "the summary"), { icon: <IconCopy size={I} /> })];
}

/** The provider callout (A21): Copy command · Show setup · Run again with coverage. */
export function calloutMenu(c: ProviderCallout): MenuEntry[] {
  const pkg = useTests.getState().info?.packages.find((p) => p.dir === c.package);
  return groups(
    [item("copy-command", "Copy command", () => copyText(c.install, "the command"), { icon: <IconCopy size={I} /> })],
    [...(pkg ? [item("setup", "Show setup", () => showSetup(pkg))] : []), item("run-again", "Run again with coverage", () => void runAll("coverage", c.package), { icon: <IconPlay size={I} />, disabled: running() })],
  );
}

/** A run picker row: Show this run │ Keep as a baseline… / Rename… · Unpin │ Copy summary │ Delete. */
export function runPickerRowMenu(info: CoverageSnapshotInfo, shown: boolean): MenuEntry[] {
  return groups(
    [
      item("show", "Show this run", () => void showSnapshot(info.id, true), { disabled: shown }),
      // F18: this run beside the shown one of its package (the older on the left)
      item("compare", "Compare with the shown one", later(() => compareWithShown(info)), { disabled: shown || !shownSummaries().some((x) => x.snapshot.package === info.package) }),
    ],
    keepEntries(info, "Keep as a baseline…"),
    [item("copy-summary", "Copy summary", () => copyText(summaryText({ snapshot: info, files: [] }), "the summary"), { icon: <IconCopy size={I} /> })],
    [item("delete", "Delete", () => void deleteSnapshot(info.id), { icon: <IconTrash size={I} /> })],
  );
}

/** A `when` pill in the Render tree (F13): Go to the condition · Fold / Unfold │ Copy │ Ask Claude. */
export function pillMenu(file: string, line: number, text: string, fold?: { open: boolean; toggle: () => void }): MenuEntry[] {
  return groups(
    [item("go", "Go to the condition in Code", () => openInCode(file, line), { icon: <IconCode size={I} /> }), ...(fold ? [item("fold", fold.open ? "Fold" : "Unfold", fold.toggle)] : [])],
    [item("copy", `Copy "${text}"`, () => copyText(text, "the condition"), { icon: <IconCopy size={I} /> })],
    [item("ask", "Ask Claude to write a test for the missing side", () => askClaudeAbout(`${file}:${line}: ${text}. Please write a test for the side that never happened.`), { icon: <IconAgent size={I} /> })],
  );
}

/** A branch pill in the Call tree (F14). */
export function callPillMenu(file: string, line: number, text: string): MenuEntry[] {
  return groups(
    [item("go", "Go to the branch in Code", () => openInCode(file, line), { icon: <IconCode size={I} /> })],
    [item("copy", "Copy", () => copyText(`${file}:${line} ${text}`, "the branch"), { icon: <IconCopy size={I} /> })],
    [item("ask", "Ask Claude to write a test for this branch", () => askClaudeAbout(`${file}:${line}: ${text}. Please write a test for this branch.`), { icon: <IconAgent size={I} /> })],
  );
}

/**
 * Opens an element (or file) in Code with the lens on: an element in the Code view (or the Code
 * beside), where the lens draws; never the read-only code dialog, which has no lens (N4).
 */
export function openWithLens(id: string) {
  if (useCoverage.getState().mode === "off") setCoverageMode("all");
  const n = useExplorer.getState().snapshot?.nodes[id];
  const pos = n && nodePos(n);
  if (pos) openInCode(pos.file, pos.line);
  else if (n) useExplorer.getState().showCode(id);
  else openCode({ file: id, line: 1 });
}

/**
 * The element menu's Coverage group (F15; after Tests, before Copy ▸) for an element with data:
 * Show what's missing · Open in Code with the lens · Run its tests with coverage · Copy coverage.
 */
export function elementCoverageGroup(id: string, cov: ElementCov | undefined = elementCoverageNow(id)): MenuEntry[] {
  const n = useExplorer.getState().snapshot?.nodes[id];
  if (!n || n.kind === "external" || n.kind === "type" || n.kind === "route" || !rowFor(n.filePath)) return [];
  return [
    item("cov-missing", "Show what's missing", () => {
      useExplorer.getState().setDetailsOpen(true);
      useExplorer.getState().select(id);
    }),
    item("cov-open", "Open in Code with the lens", later(() => openWithLens(id)), { icon: <IconCode size={I} /> }),
    runTestsItem(n.filePath),
    item("cov-copy", "Copy coverage", () => copyText(`${n.name}: ${cov ? coverageLine(cov) : "not measured"}`, "the coverage"), { icon: <IconCopy size={I} />, disabled: !cov }),
  ];
}

/**
 * Details "Tests & coverage" section (R3): Open in Code with the lens │ its Run · Debug · Coverage
 * buttons │ Coverage lens ▸.
 */
export function detailsCoverageMenu(file: string, id: string = file): MenuEntry[] {
  const files = testsOf(file).map((t) => t.file);
  const off = !files.length || running();
  return groups(
    [item("cov-open", "Open in Code with the lens", later(() => openWithLens(id)), { icon: <IconCode size={I} /> })],
    [
      item("run-tests", "Run its tests", () => void runFiles(files), { icon: <IconPlay size={I} />, disabled: off }),
      item("debug-tests", "Debug its tests", () => void runFiles(files, "debug"), { icon: <IconDebug size={I} />, disabled: off }),
      runTestsItem(file),
    ],
    [lensSubmenu()],
  );
}

/** Details' render tree row with a mark (R3): Go to it in Code · Copy coverage · Ask Claude (the row menu's own). */
export function jsxRowCoverageEntries(file: string, line: number | undefined, tag: string, state: string): MenuEntry[] {
  const text = `<${tag}> (${file}${line ? `:${line}` : ""}): ${state}`;
  return [
    item("cov-go-site", "Go to it in Code", () => line && openInCode(file, line), { icon: <IconCode size={I} />, disabled: !line }),
    item("cov-copy", "Copy coverage", () => copyText(text, "the coverage"), { icon: <IconCopy size={I} /> }),
    item("cov-ask", "Ask Claude to write a test for this", () => askClaudeAbout(`${text}. Please write a test that renders it.`), { icon: <IconAgent size={I} /> }),
  ];
}

/** A Details coverage row (Statements, Branches…): Copy · Ask Claude. */
export function detailsRowMenu(text: string, file: string): MenuEntry[] {
  return groups([item("copy", "Copy", () => copyText(text, "the row"), { icon: <IconCopy size={I} /> })], [item("ask", "Ask Claude to write a test for this", () => askClaudeAbout(`${file}: ${text}. Please write tests for what's missing.`), { icon: <IconAgent size={I} /> })]);
}

/** A Render tree / Call tree row's own coverage entries (added to the element menu's `own`). */
export function treeRowCoverageOwn(site: { file: string; line: number } | undefined, label: string, missing: () => void): MenuEntry[] {
  return [item("cov-go-site", label, () => site && openInCode(site.file, site.line), { icon: <IconCode size={I} />, disabled: !site }), item("cov-missing-in", "Show what's missing in it", missing)];
}

/** Copy ▸ coverage line (Render / Call tree rows). */
export const copyCoverageLineItem = (text: string) => item("cov-copy-line", "Copy coverage line", () => copyText(text, "the coverage line"), { icon: <IconCopy size={I} /> });

export { pathCopySubmenu };

/** The "Not measured in this run" line (T3): Copy list (the file names) · Copy paths. */
export function notMeasuredMenu(paths: readonly string[]): MenuEntry[] {
  const names = paths.map((p) => p.split("/").pop()!);
  return [
    item("copy-list", "Copy list", () => copyText(names.join("\n"), `${names.length} file names`), { icon: <IconCopy size={I} /> }),
    item("copy-paths", "Copy paths", () => copyText(paths.join("\n"), `${paths.length} paths`)),
  ];
}

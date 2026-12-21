import { useChangedLines } from "./coverageChanged.ts";
import { openCoverageSplit } from "./coverageSplit.ts";
import { chooseRunToCompare, compareWithPrevious, shownRun } from "./coverageCompareOpen.ts";
import { runChangedTests } from "./testsChanged.ts";
import { loadTests, runAll, runFailed, runInContext, showTests, stopTests, toggleWatch, toggleWatchCoverage, useTests } from "./tests.ts";
import { setCoverageMode, toggleCoverageLens, useCoverage } from "./coverage.ts";
import { stepUncoveredInEditor } from "./coverageGutter.ts";
import { allThemes, getThemeState, setAppTheme } from "@rae/design-system";
import { toggleClaude, useAgent } from "./agent.ts";
import { openCodeToSide, reopenClosedTab, splitEditor, useCodeEditor } from "./codeEditor.ts";
import { isMac, keyHint } from "./keymap.ts";
import { hidePanel, showPanel, toggleGitPanel, togglePanel, usePanel } from "./panel.ts";
import { scriptLabel, useScripts } from "./scripts.ts";
import { showSideView } from "./sideViews.ts";
import { MOD, VIEWS } from "./views.tsx";
import { canFlip, flipWorkspace, isAway } from "./workspace.ts";
import { relationFilterOf, useExplorer } from "../store.ts";
import { isFileView, type PanelId } from "./viewModel.ts";
import { appRootFile } from "./fileViews.ts";
import { renderForest } from "../graph/renderStack.ts";
import { openCode as openFile } from "./codeEditor.ts";
import { closeProject, nextProject, switchTo, useOpenProjects } from "./openProjects.ts";
import { labelOf } from "./projectLabels.ts";
import { useThreads } from "./threads.ts";
import { openCompareList } from "./compareDialog.ts";
import { openPluginsPage, pluginCommands } from "./plugins.ts";
import { openWhatsNew } from "./whatsNew.ts";
import { openSyncNews, useSyncNews } from "./syncNews.ts";

/**
 * The command palette's commands (⌘⇧P, or `>` in quick open; VS Code's): what the window can do,
 * each with its key when it has one, and the package.json scripts to run. Read when the palette
 * opens, so what's listed fits the moment (the Code view's commands only there).
 */
export interface Command {
  id: string;
  label: string;
  /** Its key, as the menus show it. */
  keys?: string;
  /** Quieter text after it (a script's command line). */
  detail?: string;
  run: () => void;
}

const SHIFT_MOD = isMac ? "⌘⇧" : "Ctrl+Shift+";

/** Tests: … (F10, design §2.16), while the project has tests. */
export function testsCommands(): Command[] {
  if (!useTests.getState().info?.packages.length) return [];
  const st = useTests.getState();
  const running = st.run?.status === "running";
  // as the toolbar's Run failed: a failed test, or a file that failed as a whole (F10 AC 3)
  const anyFailed = Object.values(st.results).some((r) => r.status === "failed") || Object.values(st.fileResults).some((f) => f.status === "failed" && !!f.errors?.length);
  return [
    { id: "tests.show", label: "Tests: Show", run: () => showTests() },
    { id: "tests.runAll", label: "Tests: Run all", run: () => void runAll() },
    ...(st.info?.packages.some((p) => p.state === "ready" && p.can.coverage) ? [{ id: "tests.runAllCoverage", label: "Tests: Run all with coverage", run: () => void runAll("coverage") }] : []),
    ...(anyFailed ? [{ id: "tests.runFailed", label: "Tests: Run failed", run: () => void runFailed() }] : []),
    ...(running ? [{ id: "tests.stop", label: "Tests: Stop", run: () => void stopTests() }] : []),
    { id: "tests.runFile", label: "Tests: Run tests for this file", keys: keyHint("testRun"), run: () => runInContext("run") },
    { id: "tests.debugFile", label: "Tests: Debug tests for this file", keys: keyHint("testDebug"), run: () => runInContext("debug") },
    { id: "tests.refresh", label: "Tests: Refresh tests", run: () => void loadTests(true) },
    // watch mode (spec test-watch F3): no default key (keys are scarce), so no keyHint
    ...(st.watch.ready || st.watch.on
      ? [
          { id: "tests.toggleWatch", label: "Tests: Toggle watch", detail: st.watch.on ? "on" : "off", run: () => toggleWatch() },
          { id: "tests.toggleWatchCoverage", label: "Tests: Toggle watch with coverage", detail: st.watch.on && st.watch.coverage ? "on" : "off", run: () => (st.watch.on && st.watch.coverage ? toggleWatchCoverage(false) : (toggleWatchCoverage(true), st.watch.on || toggleWatch(true))) },
        ]
      : []),
  ];
}

/** "Coverage: Keep this run as a baseline…": the shown run, while it isn't kept yet. */
function keepCommand(): Command[] {
  const run = shownRun();
  if (!run || run.pinned) return [];
  return [{ id: "coverage.keep", label: "Coverage: Keep this run as a baseline…", run: () => void import("../components/coverage/runName.ts").then((m) => m.askRunName(run)) }];
}

/** Coverage: … (F10, F12): Toggle always with a project; the others once a run is kept. */
export function coverageCommands(): Command[] {
  if (!useExplorer.getState().snapshot) return [];
  const any = Object.keys(useCoverage.getState().summaries).length > 0;
  return [
    { id: "coverage.toggle", label: "Coverage: Toggle the lens", keys: keyHint("coverageLens"), run: toggleCoverageLens },
    ...(any
      ? [
          { id: "coverage.all", label: "Coverage: Show all code", run: () => setCoverageMode("all") },
          { id: "coverage.next", label: "Coverage: Next uncovered", keys: keyHint("nextUncovered"), run: () => void stepUncoveredInEditor(1) },
          ...(useChangedLines.getState().reason ? [] : [{ id: "coverage.changed", label: "Coverage: Show changed lines only", run: () => setCoverageMode("changed") }]),
        ]
      : []),
    // side by side (F16), Run tests for my changes (F17)
    { id: "coverage.splitTree", label: "Coverage: Side by side with the Render tree", run: () => openCoverageSplit("tree") },
    { id: "coverage.splitCalls", label: "Coverage: Side by side with the Call tree", run: () => openCoverageSplit("calls") },
    // comparing two runs (F18)
    ...(any ? [{ id: "coverage.comparePrevious", label: "Coverage: Compare with the previous run", run: () => void compareWithPrevious() }, { id: "coverage.compareChoose", label: "Coverage: Compare runs…", run: chooseRunToCompare }] : []),
    // a kept run is a baseline to compare with (F11 AC 7's dialog, in the app)
    ...keepCommand(),
    ...(useChangedLines.getState().reason ? [] : [{ id: "tests.runChanged", label: "Tests: Run tests for my changes", run: () => void runChangedTests("run") }]),
  ];
}

/** The app's entry file (its root layout, main.tsx) opened in the Render tree: the whole app's tree. */
export function openAppRoot() {
  const st = useExplorer.getState();
  if (!st.snapshot || !st.index) return;
  const file = appRootFile(st.snapshot, renderForest(st.snapshot, st.index, relationFilterOf(st).libraries).entries.map((e) => e.id));
  if (!file) return void st.notify("Nothing renders anything here: no entry file to start the Render tree from");
  st.setFileView("tree");
  st.setViewMode("tree");
  openFile({ file, line: 1 });
}

export function listCommands(): Command[] {
  const st = useExplorer.getState();
  // ⌘1 – ⌘3: the file's views; ⌘4 / ⌘5: the right panels, shown or hidden
  const out: Command[] = VIEWS.map((v, i) => ({
    id: `view.${v.value}`,
    label: isFileView(v.value) ? `View: ${v.label}` : `View: ${st.panels[v.value as PanelId] ? "Hide" : "Show"} ${v.label}`,
    keys: `${MOD}${i + 1}`,
    run: () => {
      if (isFileView(v.value)) {
        useExplorer.getState().setArea("editor");
        useExplorer.getState().setFileView(v.value);
      } else useExplorer.getState().setPanel(v.value as PanelId);
    },
  }));
  out.push(
    // the whole app's render tree (the old All tab): its entry file in the Render tree
    { id: "view.appRoot", label: "View: Open App Root in the Render Tree", run: openAppRoot },
    { id: "side.explorer", label: "View: Explorer", keys: `${SHIFT_MOD}E`, run: () => showSideView("project") },
    { id: "side.search", label: "Search: Find in Files", keys: `${SHIFT_MOD}F`, run: () => showSideView("search") },
    ...testsCommands(),
    ...coverageCommands(),
    // ⌃⇧G flips between the project and a comparison when there's one (lib/workspace.ts)
    ...(canFlip()
      ? [
          { id: "compare.flip", label: isAway(st.snapshot) ? "Compare: Switch to the Project (keep the comparison)" : "Compare: Switch to the Comparison", keys: isMac ? "⌃⇧G" : "Ctrl+Shift+G", run: () => void flipWorkspace() },
          { id: "side.changes", label: "View: Changes", run: () => showSideView("diff") },
        ]
      : [{ id: "side.changes", label: "View: Changes", keys: isMac ? "⌃⇧G" : "Ctrl+Shift+G", run: () => showSideView("diff") }]),
    { id: "compare.open", label: "Compare: Branch or Pull Request…", run: openCompareList },
    { id: "side.toggle", label: "View: Toggle Side Panel", keys: `${MOD}B`, run: () => useExplorer.getState().setTreeOpen(!useExplorer.getState().treeOpen) },
    { id: "details.toggle", label: "View: Toggle Details", keys: isMac ? "⌘⌥B" : "Ctrl+Alt+B", run: () => useExplorer.getState().setDetailsOpen(!useExplorer.getState().detailsOpen) },
    { id: "panel.toggle", label: "View: Toggle Panel", keys: keyHint("panel"), run: togglePanel },
    { id: "panel.problems", label: "View: Problems", run: () => showPanel("problems") },
    { id: "panel.usages", label: "View: Usages", run: () => showPanel("usages") },
    { id: "panel.git", label: "View: Git Log", keys: keyHint("gitLog"), run: () => toggleGitPanel(true) },
    { id: "help.whatsNew", label: "Help: What's New", run: () => openWhatsNew() },
    ...(useSyncNews.getState().record ? [{ id: "git.whatChanged", label: "Git: What Changed in the Last Sync", run: () => void openSyncNews() }] : []),
    { id: "panel.scripts", label: "View: Scripts", run: () => (usePanel.getState().open && usePanel.getState().tab === "scripts" ? hidePanel() : showPanel("scripts")) },
    { id: "beside.code", label: "View: Open Code to the Side", keys: `${MOD}\\`, run: openCodeToSide },
    { id: "claude", label: "Claude: Open Chat", keys: keyHint("claude"), run: toggleClaude },
    {
      id: "claude.thread",
      label: "Claude: New Thread",
      run: () => {
        useAgent.getState().setOpen(true);
        useThreads.setState({ creating: true });
      },
    },
    { id: "claude.follow", label: "Claude: Follow Claude edits", detail: useAgent.getState().follow ? "on" : "off", run: () => useAgent.getState().setFollow(!useAgent.getState().follow) },
    // the open projects (F1.3): the browser keeps ⌃Tab for itself, so the palette always switches
    ...(() => {
      const { order, mru, active } = useOpenProjects.getState();
      const nextUp = nextProject(order, mru, active, 1);
      return [
        ...order.filter((r) => r !== active).map((r) => ({ id: `project.switch.${r}`, label: `Switch Project: ${labelOf(r)}`, detail: r, ...(r === nextUp ? { keys: keyHint("switchProject") } : {}), run: () => void switchTo(r) })),
        ...(active ? [{ id: "project.close", label: "Close Project", detail: labelOf(active), run: () => void closeProject(active) }] : []),
      ];
    })(),
    { id: "settings", label: "Preferences: Open Settings", keys: `${MOD},`, run: () => useExplorer.getState().setSettingsOpen(true) },
    { id: "plugins.manage", label: "Plugins: Manage Plugins", run: openPluginsPage },
    // every theme, built in and custom: type "theme" to switch
    ...(() => {
      const t = getThemeState();
      return allThemes(t.custom).map((theme) => ({
        id: `theme.${theme.id}`,
        label: `Preferences: Color Theme: ${theme.label}`,
        detail: theme.id === t.active.id ? "in use" : theme.mode === "dark" ? "dark" : "light",
        run: () => setAppTheme(theme.id),
      }));
    })(),
  );
  if (st.viewMode === "code" && useCodeEditor.getState().active) {
    out.push(
      { id: "code.split", label: "Code: Split Editor", keys: keyHint("split"), run: () => splitEditor() },
      { id: "code.reopen", label: "Code: Reopen Closed Tab", keys: keyHint("reopenTab"), run: reopenClosedTab },
    );
  }
  // the running plugins' commands (D10): after the app's, before the scripts
  out.push(...pluginCommands());
  const scripts = useScripts.getState();
  for (const name of Object.keys(scripts.info?.scripts ?? {})) {
    out.push({ id: `script.${name}`, label: `Run Script: ${scriptLabel(name)}`, detail: scripts.info!.scripts[name], run: () => void useScripts.getState().run(name) });
  }
  return out;
}

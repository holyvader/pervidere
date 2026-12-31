import { showPlace } from "./libraryPlace.ts";
import { shownName } from "./shownName.ts";
import { openAddElements } from "./addElements.ts";
import { usePluginUi } from "./pluginUi.ts";
import { canWelcome, canWhatsNew, closeWelcome, openWhatsNew, showWelcome, welcomeInFront } from "./welcome.ts";
import { openIntro } from "./intro.ts";
import { useChangedLines } from "./coverageChanged.ts";
import { openCoverageSplit } from "./coverageSplit.ts";
import { chooseRunToCompare, compareWithPrevious, shownRun } from "./coverageCompareOpen.ts";
import { runChangedTests } from "./testsChanged.ts";
import { checkAll, showContracts, useContracts } from "./contracts.ts";
import { writeContracts } from "./contractsDraft.ts";
import { showNotices, useFlowNotices } from "./flowNotices.ts";
import { runNow } from "./flowRuns.ts";
import { useLoopFiles } from "./loopFiles.ts";
import { loadTests, runAll, runFailed, runInContext, showTests, stopTests, toggleWatch, toggleWatchCoverage, useTests } from "./tests.ts";
import { setCoverageMode, toggleCoverageLens, useCoverage } from "./coverage.ts";
import { stepUncoveredInEditor } from "./coverageGutter.ts";
import { allThemes, getThemeState, setAppTheme } from "@pervidere/design-system";
import { aiName, currentEngine, toggleClaude, useAgent } from "./agent.ts";
import { canChangeFiles } from "./fileOps.ts";
import { useAssistants } from "./assistants.ts";
import { openClassic, openLite, useLite } from "./claudeLite.ts";
import { checkerAnswers, closeAllTabs, closeOtherTabs, closeSavedTabs, closeTab, codeBack, codeForward, keepTab, openCodeToSide, openPalette, reopenClosedTab, splitEditor, stepTab, togglePinTab, useCodeEditor } from "./codeEditor.ts";
import { pickFileView } from "./docView.ts";
import { findInCurrent, reformatCurrent, runAtCaret, runInEditor, saveAll, saveCurrent } from "./codeEditorSession.ts";
import { optimizeImports } from "./contextActions.ts";
import { editorPrefs, setEditorPrefs } from "./editorPrefs.ts";
import { showProblems } from "./problems.ts";
import { foldAll, unfoldAll } from "@codemirror/language";
import { openAiTheme } from "./aiTheme.ts";
import { openReplace } from "./findPanel.ts";
import { isMac, keyHint } from "./keymap.ts";
import { newTerminal, showTerminal } from "./terminal.ts";
import { hidePanel, showPanel, togglePanel, usePanel } from "./panel.ts";
import { setGitTab, showGitLog, showGitSpace } from "./gitSpace.ts";
import { scriptLabel, useScripts } from "./scripts.ts";
import { focusExplorer, showSideView } from "./sideViews.ts";
import { bringPreviewBack, canMovePreview, movePreviewOut } from "./previewWindow.ts";
import { MOD, VIEWS } from "./views.tsx";
import { canFlip, flipWorkspace, isAway } from "./workspace.ts";
import { relationFilterOf, detailsShown, useExplorer } from "../store.ts";
import { isFileView, type PanelId } from "./viewModel.ts";
import { appRootFile } from "./fileViews.ts";
import { renderForest } from "../graph/renderStack.ts";
import { openCode as openFile } from "./codeEditor.ts";
import { closeProject, nextProject, switchTo, useOpenProjects } from "./openProjects.ts";
import { labelOf } from "./projectLabels.ts";
import { useThreads } from "./threads.ts";
import { openCompareList } from "./compareDialog.ts";
import { openPluginsPage, pluginCommands } from "./plugins.ts";
import { openAppUpdate, useAppUpdate } from "./appUpdate.ts";
import { openSyncNews, useSyncNews } from "./syncNews.ts";
import type { GitRepo } from "@pervidere/schema";
import { openBackends } from "./backends.ts";
import { connectAll, connectOffer, useConnect } from "./connectorsDraft.ts";
import { openCloneDialog } from "./cloneRepo.ts";
import { canInitRepository, initRepository, projectRepoState, workingTreeRoot } from "./gitInit.ts";
import { useGitStatus } from "./gitStatus.ts";
import { branchIssue } from "./pluginBridge.ts";
import { askAttach } from "./ticketPick.ts";
import { openCommitDialog } from "./commitDialog.ts";
import { openAllChanges } from "./compareDialog.ts";
import { openGitLog } from "./gitLog.ts";
import { askNewBranch } from "./gitWrite.ts";
import { menuHooks } from "./menuHooks.ts";
import { openViewKeys, useViewKeys } from "./statusItems.ts";
import { askTrust } from "./workspaceTrust.ts";
import { askRunName } from "./runName.ts";
import { debugCommands } from "./liveProps.ts";
import { showOverview } from "./overviewSpace.ts";
import { blameApplies, blameOn, toggleBlame } from "./blame.ts";

/**
 * The command palette's commands (⇧⌘P, or `>` in quick open; VS Code's): what the window can do,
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

const SHIFT_MOD = isMac ? "⇧⌘" : "Ctrl+Shift+";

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

/** Project: Connect Requests… (the requests the code doesn't tell, all at once, or what an assistant proposed for them: CONN-12). */
export function connectCommands(): Command[] {
  const offer = connectOffer(useConnect.getState(), useExplorer.getState().snapshot?.rootDir);
  if (!offer || !currentEngine()) return [];
  return [{ id: "project.connect", label: offer.kind === "connect" ? `Project: Connect ${offer.n === 1 ? "1 Request" : `${offer.n} Requests`} the Code Doesn't Tell with ${aiName()}…` : offer.kind === "review" ? `Project: Review ${offer.n === 1 ? "the Proposal" : `${offer.n} Proposals`} for Requests the Code Doesn't Tell…` : "Project: Show the Requests Being Connected…", run: connectAll }];
}

/** Contracts: … (the .contracts folders and what proves them). */
export function contractsCommands(): Command[] {
  if (!useExplorer.getState().snapshot) return [];
  return [
    { id: "contracts.show", label: "Contracts: Show", run: () => showContracts() },
    ...(useContracts.getState().info?.folders.length ? [{ id: "contracts.checkAll", label: "Contracts: Check all", run: () => (showContracts(), void checkAll()) }] : []),
    ...(currentEngine() && canChangeFiles() ? [{ id: "contracts.write", label: `Contracts: Write them with ${aiName()}`, run: () => writeContracts() }] : []),
  ];
}

/** Flows: … (the view, and each flow of the project run now). */
export function flowsCommands(): Command[] {
  const root = useExplorer.getState().snapshot?.rootDir;
  if (!root) return [];
  const { loops, root: of } = useLoopFiles.getState();
  return [{ id: "flows.show", label: "Flows: Show", run: () => showPlace("flow") }, ...(currentEngine() ? [{ id: "agents.show", label: "Agents: Show", run: () => showPlace("agent") }, { id: "skills.show", label: "Skills: Show", run: () => showPlace("skill") }] : []), ...(of === root ? (loops ?? []) : []).flatMap((l) => ("graph" in l ? [{ id: `flows.run:${l.scope}:${l.name}`, label: `Flows: Run ${shownName(l.graph)} now`, run: () => void runNow(root, l.graph, l.scope ?? "project", l.graph) }] : []))];
}

/** "Coverage: Keep this run as a baseline…": the shown run, while it isn't kept yet. */
function keepCommand(): Command[] {
  const run = shownRun();
  if (!run || run.pinned) return [];
  return [{ id: "coverage.keep", label: "Coverage: Keep this run as a baseline…", run: () => askRunName(run) }];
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

/** The open project's repository as the app last read it (git status, else the top bar's overview). */
export function projectRepo(): GitRepo | undefined {
  const root = useExplorer.getState().snapshot?.rootDir;
  if (!root) return undefined;
  const st = useGitStatus.getState();
  if (st.dir === root && st.status?.repo) return st.status.repo;
  const git = usePluginUi.getState().git;
  return git?.dir === root ? (git.overview.repo ?? undefined) : undefined;
}

/** The Git panel's Go to field (hash, branch or tag), once the panel shows it. */
function focusGoTo(tries = 20) {
  if (typeof document === "undefined") return;
  const input = document.querySelector<HTMLInputElement>(".pv-gitlog [data-goto] input");
  if (input) {
    input.focus();
    input.select();
  } else if (tries > 0) setTimeout(() => focusGoTo(tries - 1), 50);
}

/**
 * Git: … (owner feedback OF2): what the project's repository allows now, by the rules its buttons
 * use (the Changes view's Commit, the branch chip's Fetch / Update project); outside a repository,
 * Initialize. The menu bar's Git menu enables an item exactly when its command is listed here.
 */
export function gitCommands(): Command[] {
  const root = workingTreeRoot();
  if (!root) return [];
  if (canInitRepository()) return [{ id: "git.init", label: "Git: Initialize Repository", run: () => void initRepository() }];
  const repo = projectRepo();
  if (projectRepoState() !== "repo" || !repo) return [];
  const st = useGitStatus.getState();
  const status = st.dir === root ? st.status : undefined;
  const files = status?.files.length ?? 0;
  const canCommit = !!status?.repo && (st.against === "base" || files > 0);
  const chip = menuHooks.gitChip;
  const git = usePluginUi.getState().git;
  const ticket = git?.dir === root ? branchIssue(git.overview, repo.branch) : undefined;
  const short = repo.branch ?? repo.head.slice(0, 7);
  return [
    ...(canCommit
      ? [
          { id: "git.commit", label: "Git: Commit…", run: () => void openCommitDialog() },
          { id: "git.commitPush", label: "Git: Commit and Push…", run: () => void openCommitDialog({ push: true }) },
        ]
      : []),
    ...(chip && repo.remote ? [{ id: "git.fetch", label: "Git: Fetch", run: chip.fetch }] : []),
    ...(chip && repo.remote && repo.branch && !repo.dirty ? [{ id: "git.pull", label: "Git: Update Project", run: chip.pull }] : []),
    ...(chip ? [{ id: "git.switch", label: "Git: Switch Branch…", run: chip.openBranches }] : []),
    ...(repo.remote ? [{ id: "git.requests", label: repo.remote.provider === "gitlab" ? "Git: Show Merge Requests" : "Git: Show Pull Requests", detail: "the open ones of origin", run: () => (showGitSpace(), setGitTab("requests")) }] : []),
    ...(repo.branch
      ? [
          {
            id: "git.attachTicket",
            label: ticket ? "Git: Change Ticket…" : "Git: Attach a Ticket…",
            detail: `to ${repo.branch}`,
            run: () => askAttach({ via: root, branch: repo.branch!, issue: ticket }),
          },
        ]
      : []),
    ...(repo.head
      ? [
          {
            id: "git.newBranch",
            label: "Git: New Branch…",
            run: () => {
              openGitLog(root);
              askNewBranch(repo.head, short);
            },
          },
          {
            id: "git.goTo",
            label: "Git: Go to Commit…",
            run: () => {
              showGitLog();
              focusGoTo();
            },
          },
        ]
      : []),
    ...(files > 0 || status?.outside?.length ? [{ id: "git.allChanges", label: "Git: Show All Changes", run: openAllChanges }] : []),
    ...blameCommands(),
  ];
}

/** Git blame (GT2): the Code view's file annotated, or its annotations closed (working tree only). */
function blameCommands(): Command[] {
  const st = useExplorer.getState();
  const file = useCodeEditor.getState().active;
  if (!file || st.viewMode !== "code" || !blameApplies()) return [];
  return [blameOn(file) ? { id: "git.blame", label: "Git: Close Annotations", run: () => toggleBlame(file, false) } : { id: "git.blame", label: "Git: Annotate with Blame", run: () => toggleBlame(file, true) }];
}

/** The app's entry file (its root layout, main.tsx) opened in the Render tree: the whole app's tree. */
export function openAppRoot() {
  const st = useExplorer.getState();
  if (!st.snapshot || !st.index) return;
  const file = appRootFile(st.snapshot, renderForest(st.snapshot, st.index, relationFilterOf(st).libraries).entries.map((e) => e.id));
  if (!file) return void st.notify("Nothing renders anything here: no entry file to start the Render tree from", "info");
  st.setFileView("tree");
  st.setViewMode("tree");
  openFile({ file, line: 1 });
}

/** Go: … the pickers and Back / Forward, in every view. */
function goCommands(): Command[] {
  return [
    { id: "go.file", label: "Go: File…", keys: `${MOD}P`, run: () => openPalette("files") },
    { id: "go.recent", label: "Go: Recent Files…", keys: keyHint("recentFiles"), run: () => openPalette("recent") },
    { id: "go.symbol", label: "Go: Symbol in the Project…", keys: `${MOD}T`, run: () => openPalette("project") },
    { id: "go.symbolInFile", label: "Go: Symbol in This File…", keys: keyHint("symbolInFile"), run: () => openPalette("symbols") },
    { id: "go.line", label: "Go: Line…", keys: keyHint("line"), run: () => openPalette("line") },
    { id: "go.back", label: "Go: Back", keys: `${MOD}[`, run: codeBack },
    { id: "go.forward", label: "Go: Forward", keys: `${MOD}]`, run: codeForward },
  ];
}

/** The editor's own commands, while a file is open: what its keys and menus do. */
export function editorCommands(): Command[] {
  const s = useCodeEditor.getState();
  const st = useExplorer.getState();
  const file = s.active;
  if (welcomeInFront()) return [{ id: "tab.close", label: "Tab: Close", run: () => closeWelcome() }];
  if (!file || !st.snapshot) return [];
  const code = st.viewMode === "code";
  const editable = checkerAnswers(st.snapshot);
  const p = editorPrefs();
  const onOff = (on: boolean) => (on ? "on" : "off");
  return [
    ...(code && editable
      ? [
          { id: "file.save", label: "File: Save", keys: keyHint("save"), run: () => void saveCurrent() },
          { id: "file.saveAll", label: "File: Save All", run: () => void saveAll() },
          { id: "code.format", label: "Code: Format Document", keys: keyHint("format"), run: () => void reformatCurrent() },
          { id: "code.imports", label: "Code: Organize Imports", detail: "removes the unused ones", run: () => void (runInEditor(optimizeImports) || st.notify("No unused imports in this file", "info")) },
          { id: "code.rename", label: "Code: Rename Symbol…", keys: keyHint("rename"), run: () => void runAtCaret("rename") },
          { id: "code.replace", label: "Code: Replace in This File", keys: keyHint("replace"), run: () => void openReplace() },
        ]
      : []),
    ...(code
      ? [
          { id: "code.find", label: "Code: Find in This File", keys: keyHint("find"), run: findInCurrent },
          { id: "code.declaration", label: "Go: Declaration", keys: keyHint("declaration"), run: () => void runAtCaret("declaration") },
          { id: "code.typeDefinition", label: "Go: Type Definition", keys: keyHint("typeDefinition"), run: () => void runAtCaret("typeDefinition") },
          { id: "code.implementation", label: "Go: Implementation", keys: keyHint("implementation"), run: () => void runAtCaret("implementation") },
          { id: "code.usages", label: "Code: Find Usages", keys: keyHint("usages"), run: () => void runAtCaret("usages") },
          { id: "code.foldAll", label: "Code: Fold All", run: () => void runInEditor(foldAll) },
          { id: "code.unfoldAll", label: "Code: Unfold All", run: () => void runInEditor(unfoldAll) },
          { id: "code.wrap", label: "Code: Toggle Wrap Long Lines", detail: onOff(p.wrap), run: () => setEditorPrefs({ wrap: !editorPrefs().wrap }) },
          { id: "code.split", label: "Code: Split Editor", keys: keyHint("split"), run: () => splitEditor() },
        ]
      : []),
    { id: "tab.next", label: "Tab: Next", keys: keyHint("nextTab"), run: () => stepTab(1) },
    { id: "tab.previous", label: "Tab: Previous", keys: keyHint("prevTab"), run: () => stepTab(-1) },
    { id: "tab.close", label: "Tab: Close", run: () => closeTab(file) },
    { id: "tab.closeOthers", label: "Tab: Close Others", run: () => closeOtherTabs(file) },
    { id: "tab.closeSaved", label: "Tab: Close Saved", run: closeSavedTabs },
    { id: "tab.closeAll", label: "Tab: Close All", run: closeAllTabs },
    ...(Object.values(s.preview).includes(file) ? [{ id: "tab.keep", label: "Tab: Keep Open", run: () => keepTab(file) }] : []),
    { id: "tab.pin", label: s.pinned.includes(file) ? "Tab: Unpin" : "Tab: Pin", run: () => togglePinTab(file) },
    { id: "code.reopen", label: "Tab: Reopen Closed", keys: keyHint("reopenTab"), run: reopenClosedTab },
  ];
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
        pickFileView(v.value);
      } else useExplorer.getState().setPanel(v.value as PanelId);
    },
  }));
  if (canMovePreview()) out.push(st.previewOut ? { id: "preview.window", label: "Live preview: Bring Back", run: bringPreviewBack } : { id: "preview.window", label: "Live preview: Move to a New Window", run: () => void movePreviewOut() });
  out.push(
    // the whole app's render tree (the old All tab): its entry file in the Render tree
    { id: "view.appRoot", label: "View: Open App Root in the Render Tree", run: openAppRoot },
    { id: "side.explorer", label: "View: Explorer", keys: `${SHIFT_MOD}E`, run: focusExplorer },
    { id: "side.search", label: "Search: Find in Files", keys: `${SHIFT_MOD}F`, run: () => showSideView("search") },
    { id: "overview.show", label: "Overview: Show", run: showOverview },
    ...testsCommands(),
    ...contractsCommands(),
    ...flowsCommands(),
    ...coverageCommands(),
    ...debugCommands(),
    // ⌃⇧G flips between the project and a comparison when there's one (lib/workspace.ts)
    ...(canFlip()
      ? [
          { id: "compare.flip", label: isAway(st.snapshot) ? "Compare: Switch to the Project (keep the comparison)" : "Compare: Switch to the Comparison", keys: isMac ? "⌃⇧G" : "Ctrl+Shift+G", run: () => void flipWorkspace() },
          { id: "side.changes", label: "View: Changes", run: () => showSideView("diff") },
        ]
      : [{ id: "side.changes", label: "View: Changes", keys: isMac ? "⌃⇧G" : "Ctrl+Shift+G", run: () => showSideView("diff") }]),
    { id: "compare.open", label: "Compare: Branch or Pull Request…", run: openCompareList },
    ...gitCommands(),
    ...(st.snapshot ? [{ id: "project.backends", label: "Project: Backends in Other Repositories…", run: () => openBackends(st.snapshot!.rootDir) }] : []),
    ...connectCommands(),
    { id: "git.clone", label: "Git: Clone…", run: () => openCloneDialog() },
    { id: "side.toggle", label: "View: Toggle Side Panel", keys: keyHint("sidebarToggle"), run: () => useExplorer.getState().setTreeOpen(!useExplorer.getState().treeOpen) },
    { id: "details.toggle", label: useAssistants.getState().on.length ? `View: Toggle the Right Sidebar (Details · ${aiName()})` : "View: Toggle the Right Sidebar", keys: isMac ? "⌥⌘B" : "Ctrl+Alt+B", run: () => useExplorer.getState().setDetailsOpen(!detailsShown(useExplorer.getState())) },
    { id: "panel.toggle", label: "View: Toggle Panel", keys: keyHint("panel"), run: togglePanel },
    { id: "panel.problems", label: "View: Problems", run: () => showProblems() },
    { id: "panel.usages", label: "View: Usages", run: () => showPanel("usages") },
    { id: "panel.git", label: "View: Git Log", keys: keyHint("gitLog"), run: showGitLog },
    ...(useFlowNotices.getState().list.length ? [{ id: "notifications.show", label: "View: Notifications", detail: "what your flows told you", run: () => showNotices(true) }] : []),
    ...(canWelcome() ? [{ id: "help.welcome", label: "Help: Welcome", run: () => showWelcome() }] : []),
    ...(canWhatsNew() ? [{ id: "help.whatsNew", label: "Help: What's New", run: () => openWhatsNew() }] : []),
    ...(useViewKeys.getState().parts.length ? [{ id: "help.viewKeys", label: "Help: Keys for This View", run: () => openViewKeys() }] : []),
    ...(st.snapshot?.rootDir ? [{ id: "project.trust", label: "Project: Review Trust", run: () => void askTrust(st.snapshot!.rootDir, "review") }] : []),
    { id: "help.tour", label: "Help: Tour of Pervidere", run: () => openIntro() },
    ...(useAppUpdate.getState().state.supported ? [{ id: "app.checkUpdates", label: "Help: Check for Updates…", run: () => openAppUpdate() }] : []),
    ...(useSyncNews.getState().record ? [{ id: "git.whatChanged", label: "Git: What Changed in the Last Sync", run: () => void openSyncNews() }] : []),
    { id: "panel.scripts", label: "View: Scripts", run: () => (usePanel.getState().open && usePanel.getState().tab === "scripts" ? hidePanel() : showPanel("scripts")) },
    { id: "panel.terminal", label: "View: Terminal", keys: keyHint("terminal"), run: showTerminal },
    { id: "terminal.new", label: "Terminal: New Terminal", keys: keyHint("newTerminal"), run: () => void newTerminal() },
    ...(st.snapshot ? [{ id: "diagram.add", label: "Diagram: Add Elements…", run: openAddElements }] : []),
    { id: "beside.code", label: "View: Open Code to the Side", keys: `${MOD}\\`, run: openCodeToSide },
    ...aiCommands(),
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
    { id: "mcp.manage", label: "MCP: Manage Servers", run: () => useExplorer.getState().setSettingsOpen(true, "MCP servers") },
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
  out.push(...goCommands(), ...editorCommands());
  // the running plugins' commands (D10): after the app's, before the scripts
  out.push(...pluginCommands());
  const scripts = useScripts.getState();
  for (const name of Object.keys(scripts.info?.scripts ?? {})) {
    out.push({ id: `script.${name}`, label: `Run Script: ${scriptLabel(name)}`, detail: scripts.info!.scripts[name], run: () => void useScripts.getState().run(name) });
  }
  return out;
}

/** The assistant's commands, under its name; none while every one is off. */
export function aiCommands(): Command[] {
  if (!useAssistants.getState().on.length) return [];
  const name = aiName();
  return [
    { id: "claude", label: `${name}: Open Chat`, keys: keyHint("claude"), run: toggleClaude },
    { id: "claude.lite", label: `${name}: Dock Mode`, detail: useLite.getState().on ? "on" : "off", run: () => (useLite.getState().on ? openClassic() : openLite()) },
    {
      id: "claude.thread",
      label: `${name}: New Thread`,
      run: () => {
        useAgent.getState().setOpen(true);
        useThreads.setState({ creating: true });
      },
    },
    { id: "theme.new", label: `${name}: New Theme…`, run: () => openAiTheme() },
    { id: "claude.follow", label: `${name}: Follow ${name} edits`, detail: useAgent.getState().follow ? "on" : "off", run: () => useAgent.getState().setFollow(!useAgent.getState().follow) },
  ];
}

import { TicketPicker } from "./components/tickets/TicketPicker.tsx";
import { TrustDialog } from "./components/WorkspaceTrust.tsx";
import { ViewKeysDialog } from "./components/ViewKeys.tsx";
import { ProjectDialogs } from "./components/projects/ProjectDialogs.tsx";
import { seedKnown, startWelcome } from "./lib/welcome.ts";
import { DocumentDialogs } from "./components/views/DocumentDialogs.tsx";
import { DiagramHeader } from "./components/canvas/DiagramHeader.tsx";
import { setMenuSnapshotList } from "./lib/appMenu.ts";
import { QuickOpen } from "./components/views/QuickOpen.tsx";
import { LoopEditorDialog } from "./components/loops/LoopEditorDialog.tsx";
import { Box, Button, Flex, Spinner } from "@pervidere/design-system";
import { IconPlus } from "@pervidere/design-system/icons";
import { ReactFlowProvider } from "@xyflow/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { RightSidebar } from "./components/containers/RightSidebar.tsx";
import { DropZones } from "./components/containers/dropZones.tsx";
import { Canvas } from "./components/Canvas.tsx";
import { ConfirmExpansion } from "./components/ConfirmExpansion.tsx";
import { DeleteFileDialog } from "./components/DeleteFileDialog.tsx";
import { GitWriteDialogs } from "./components/gitlog/GitWriteDialogs.tsx";
import { FileActionDialog } from "./components/FileActionDialog.tsx";
import { RenameRunDialog } from "./components/coverage/RenameRunDialog.tsx";
import { SettingsModal } from "./components/settings/SettingsModal.tsx";
import { isFileView } from "./lib/viewModel.ts";
import { CodeView } from "./components/views/CodeView.tsx";
import { PreviewView } from "./components/views/PreviewView.tsx";
import { PreviewWindowHost } from "./components/views/PreviewWindow.tsx";
import { RightDock } from "./components/views/RightDock.tsx";
import { keyboardFocus } from "./lib/pane.ts";
import { BottomPanel } from "./components/panel/BottomPanel.tsx";
import { BreakpointMenu } from "./components/debug/BreakpointMenu.tsx";
import { hidePanel, togglePanel } from "./lib/panel.ts";
import { newTerminal, showTerminal } from "./lib/terminal.ts";
import { gitShown, leaveGitSpace, showGitSpace } from "./lib/gitSpace.ts";
import { GitPanel } from "./components/gitlog/GitPanel.tsx";
import { OverviewWorkspace } from "./components/overview/OverviewWorkspace.tsx";
import { focusGitLog } from "./lib/gitLog.ts";
import { focusExplorer, rememberMainFocus, showSideView } from "./lib/sideViews.ts";
import { isMac, keyHint } from "./lib/keymap.ts";
import { Watermark } from "./components/views/Watermark.tsx";
import "./components/menus/codeUi.ts";

const MOD = isMac ? "⌘" : "Ctrl+";
import { StatusBar } from "./components/StatusBar.tsx";
import { viewByKey } from "./lib/views.tsx";
import { pickFileView } from "./lib/docView.ts";
import { ProposedEditView } from "./components/agent/ProposedEditView.tsx";
import { ViewFind } from "./components/views/ViewFind.tsx";
import { startWatching } from "./lib/watch.ts";
import { startPackages } from "./lib/packages.ts";
import { startGitStatus } from "./lib/gitStatus.ts";
import { startPanels } from "./lib/panels.ts";
import { startFlowSignals } from "./lib/flowSignals.ts";
import { startFlowTriggers } from "./lib/flowTriggers.ts";
import { startSyncNews } from "./lib/syncNews.ts";
import { startWhatsNew, whatsNewItems } from "./lib/whatsNew.ts";
import { APP_VERSION, RELEASE_COMMITS, RELEASES } from "./lib/releaseNotes.ts";
import { startAppUpdates } from "./lib/appUpdate.ts";
import { AppUpdateDialog } from "./components/updates/AppUpdateDialog.tsx";
import { WhatChangedDialog } from "./components/updates/WhatChangedDialog.tsx";
import { startChangedLines } from "./lib/coverageChanged.ts";
import { startBaseCompare, toggleBaseCompare } from "./lib/baseCompare.ts";
import { BaseCompareHost } from "./components/compare/BaseCompare.tsx";
import { keepView } from "./lib/keepView.ts";
import { beforeLoad, flipWorkspace, homeSnapshot, isAway, LAST_SNAPSHOT_KEY, markHomeStale, parkedSnapshot, useWorkspace } from "./lib/workspace.ts";
import { acceptBackground, followReturnRead, isLive, keptSnapshots, nextProject, switchTo, useOpenProjects } from "./lib/openProjects.ts";
import { watchAway } from "./lib/awayCleanup.ts";
import { onWorkspaceEscape } from "./lib/leaveWorkspace.ts";
import { startOutdatedCheck } from "./lib/outdated.ts";
import { ActivityBar } from "./components/ActivityBar.tsx";
import { FileTree } from "./components/FileTree.tsx";
import { PluginWorkspace } from "./components/plugins/PluginWorkspace.tsx";
import { TestsWorkspace } from "./components/tests/TestsWorkspace.tsx";
import { startContracts } from "./lib/contracts.ts";
import { startContractsDraft } from "./lib/contractsDraft.ts";
import "./lib/chatWorktree.ts";
import "./lib/contractsGuard.ts";
import { ContractsWorkspace } from "./components/contracts/ContractsWorkspace.tsx";
import { FlowsWorkspace } from "./components/flows/FlowsWorkspace.tsx";
import { FlowAskDialog } from "./components/flows/FlowAskDialog.tsx";
import { runInContext, startTests } from "./lib/tests.ts";
import { lensKeyOf, testKeyOf } from "./lib/testsView.ts";
import { NoProjectView } from "./components/projects/NoProjectView.tsx";
import { openFolderDialog } from "./lib/openFolder.ts";
import { CoverageBar, MissingPopover } from "./components/coverage/CoverageBar.tsx";
import { toggleCoverageLens } from "./lib/coverage.ts";
import { PluginDialogs } from "./components/plugins/PluginDialogs.tsx";
import { LibrariesModal } from "./components/LibrariesModal.tsx";
import { ScanModal } from "./components/ScanModal.tsx";
import { CloneDialog } from "./components/clone/CloneDialog.tsx";
import { PanelDialogs } from "./components/panels/PanelDialogs.tsx";
import { BackendsHost } from "./components/backends/BackendsDialog.tsx";
import { ConnectorHost } from "./components/backends/ConnectorDialog.tsx";
import { ConnectHost } from "./components/backends/ConnectDialog.tsx";
import { read, registerProjectHost } from "./lib/projects.ts";
import { Notice } from "./components/Notice.tsx";
import { ChangesModal } from "./components/git/ChangesModal.tsx";
import { CommitDialog } from "./components/git/CommitDialog.tsx";
import { isComparison } from "./lib/diff.ts";
import { showComparison, useCompareDialog } from "./lib/compareDialog.ts";
import { ProjectsModal } from "./components/ProjectsModal.tsx";
import { BranchBar } from "./components/BranchBar.tsx";
import { Toolbar } from "./components/Toolbar.tsx";
import { fetchSnapshotList, type SnapshotList } from "./lib/api.ts";
import { detailsShown, isWideSpace, useExplorer } from "./store.ts";
import { readSetting, writeSetting } from "./lib/settings.ts";
import { toggleClaude } from "./lib/agent.ts";
import { useLite } from "./lib/claudeLite.ts";
import "./lib/assistantWiring.ts";
import { useAiName } from "./lib/agent.ts";
import { useAssistants } from "./lib/assistants.ts";
import { ClaudeLite } from "./components/agent/ClaudeLite.tsx";
import { IntroCard } from "./components/intro/IntroCard.tsx";
import { startIntro } from "./lib/intro.ts";
import "./lib/codeFollow.ts";
import "./lib/threads.ts";
import "./lib/flowDraw.ts";
import "./lib/aiSettings.ts";
import { onMenuKey } from "./lib/menuKey.ts";
import { ElementMenuHost } from "./components/menus/ElementMenuHost.tsx";
import { EditPropsHost } from "./components/debug/EditPropsHost.tsx";
import { MenuHost } from "./components/menus/MenuHost.tsx";
// Git blame's commit popover and its Commit changes dialog (GT2)
import { BlameHost } from "./components/blame/BlamePopover.tsx";
import { ServerDown } from "./components/ServerDown.tsx";
import { labelOf } from "./lib/projectLabels.ts";
import { isUnreachable, checkServer, onServerBack, rememberProject, rememberServerLog, startServerLink, useServerLink } from "./lib/serverLink.ts";
import { ErrorBoundary } from "./components/errors/ErrorBoundary.tsx";
import { RECOVERY } from "./components/errors/recovery.ts";
import { fetchSnapshot } from "./lib/snapshotLoad.ts";

/** Keeps the store's `room`: from the editor's left edge to the window's right (the right sidebar included, however folded). */
function measureRoom(el: HTMLDivElement | null) {
  if (!el) return;
  const read = () => el.offsetParent && useExplorer.getState().setRoom(Math.round(window.innerWidth - el.getBoundingClientRect().left));
  const seen = new ResizeObserver(read);
  seen.observe(el);
  return () => seen.disconnect();
}

/** The open project was read again once since the page loaded. */
let startupRefreshDone = false;

/**
 * A view that stays mounted under another. `visibility` alone lets through what a browser draws on a
 * layer of its own (the editor's fold arrows, over the Contracts view); see-through as a whole, none of it shows.
 */
const OUT_OF_SIGHT = { visibility: "hidden", opacity: 0 } as const;

export function App() {
  const snapshot = useExplorer((s) => s.snapshot);
  const visible = useExplorer((s) => s.visible);
  const pluginSpace = useExplorer((s) => s.pluginSpace);
  const lite = useLite((s) => s.on);
  const ai = useAiName();
  const aiOn = useAssistants((s) => s.on.length > 0);
  const dockMax = useExplorer((s) => s.dockMax && (s.panels.diagram || s.panels.preview));
  // mounted on first entry, then kept (hidden) so going back in is instant
  const [pluginSpaceMounted, setPluginSpaceMounted] = useState(false);
  const inPlugin = !!pluginSpace && pluginSpace.view !== "tests" && pluginSpace.view !== "contracts" && pluginSpace.view !== "flows" && !isWideSpace(pluginSpace.view);
  const inTests = pluginSpace?.view === "tests";
  const inContracts = pluginSpace?.view === "contracts";
  const [contractsMounted, setContractsMounted] = useState(false);
  if (inContracts && !contractsMounted) setContractsMounted(true);
  const inFlows = pluginSpace?.view === "flows";
  const [flowsMounted, setFlowsMounted] = useState(false);
  if (inFlows && !flowsMounted) setFlowsMounted(true);
  // the Git workspace (GT1): like Tests, mounted once shown and kept (hidden + inert) after
  const inOverview = pluginSpace?.view === "overview";
  const inGit = pluginSpace?.view === "git";
  const [gitMounted, setGitMounted] = useState(false);
  if (inGit && !gitMounted) setGitMounted(true);
  if (inPlugin && !pluginSpaceMounted) setPluginSpaceMounted(true);
  const [testsMounted, setTestsMounted] = useState(false);
  if (inTests && !testsMounted) setTestsMounted(true);
  // the live preview, once shown, is kept (hidden, its panel closed) while the same project is open
  const previewRoot = useExplorer((s) => s.snapshot?.rootDir);
  const previewShown = useExplorer((s) => s.panels.preview);
  const diagramOpen = useExplorer((s) => s.panels.diagram);
  const [previewOpenedIn, setPreviewOpenedIn] = useState<string>();
  if (previewShown && previewRoot && previewOpenedIn !== previewRoot) setPreviewOpenedIn(previewRoot);
  const previewOut = useExplorer((s) => s.previewOut);
  const previewOpened = !previewOut && (previewShown || (!!previewRoot && previewOpenedIn === previewRoot));
  const { setSnapshot, setSearchOpen } = useExplorer.getState();
  const [list, setList] = useState<SnapshotList>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const serverDown = useServerLink((s) => s.down);
  const [scanOpen, setScanOpen] = useState(false);
  useEffect(() => {
    openFolderDialog.open = () => setScanOpen(true);
  }, []);
  // the menu bar's File → Open Recent: the folder switcher's recent folders (lib/appMenu.ts)
  useEffect(() => setMenuSnapshotList(list), [list]);
  const [librariesOpen, setLibrariesOpen] = useState(false);
  const [snapshotsOpen, setSnapshotsOpen] = useState(false);

  // `quiet`: a background refresh swapping in the fresh snapshot (no loading screen over the diagram)
  // the newest load wins: one that finishes after a later one started is dropped
  const loadSeq = useRef(0);
  const load = useCallback(
    async (file: string, quiet = false) => {
      const seq = ++loadSeq.current;
      const had = !!useExplorer.getState().snapshot;
      if (!quiet) setLoading(true);
      setError(undefined);
      try {
        const snap = await fetchSnapshot(file);
        if (seq !== loadSeq.current) return;
        // the last project was closed while it was read again: it stays closed
        if (quiet && had && !useExplorer.getState().snapshot) return;
        // a comparison never replaces the project: it opens in the All changes window (lib/compareDialog.ts)
        if (isComparison(snap)) return void showComparison(snap, file);
        // a quiet read of a project kept in the background: kept in its slot, not shown (lib/openProjects.ts)
        if (quiet && acceptBackground(snap, file)) return;
        // …and one of a project closed, or left, while it was read: a quiet read never changes the project on screen
        if (quiet && had && useExplorer.getState().snapshot?.rootDir !== snap.rootDir) return;
        // a quiet read of the project that lands while its comparison is shown: the project is marked stale, the comparison stays (as watch.ts does)
        const cur = useExplorer.getState().snapshot;
        if (quiet && cur && isAway(cur) && !isAway(snap) && cur.rootDir === snap.rootDir) return void markHomeStale();
        // the quiet re-read of a project just brought back from its tab: its undo, selection and diagram stay
        if (quiet && followReturnRead(snap, file)) return;
        // a project kept in a tab opened again from a menu: its slot comes back as it was left
        if (!quiet && isLive(snap.rootDir) && !isAway(snap) && useExplorer.getState().snapshot?.rootDir !== snap.rootDir) return void switchTo(snap.rootDir);
        // a comparison opens in a workspace of its own (the project kept as it is); the project's
        // working tree again while comparing: back to it as it was (lib/workspace.ts)
        const show = () => {
          if (beforeLoad(snap, file)) return false;
          setSnapshot(snap, file);
          return true;
        };
        // another project: in the view the window shows now (lib/keepView.ts)
        const from = useExplorer.getState().snapshot?.rootDir;
        if (!(from && from !== snap.rootDir ? keepView(snap.rootDir, show) : show())) return;
        rememberProject(labelOf(snap.rootDir));
        // what opens next time: the project, never a comparison or a branch view over it
        if (!isAway(snap)) writeSetting(LAST_SNAPSHOT_KEY, file);
      } catch (e) {
        if (isUnreachable(e)) void checkServer();
        else if (seq === loadSeq.current) setError((e as Error).message);
      } finally {
        if (seq === loadSeq.current) setLoading(false);
      }
    },
    [setSnapshot],
  );

  const refreshList = useCallback(
    (loadFile?: string, quiet = false) =>
      fetchSnapshotList()
        .then((l) => {
          // before the first project opens: the ones read before this version aren't new checkouts (lib/welcome.ts)
          seedKnown(l.snapshots.map((x) => x.rootDir));
          startWelcome();
          startIntro();
          setList(l);
          rememberServerLog(l.logFile);
          // The project opened last time (what was last read of it, and its diagram), else the newest.
          const last = readSetting(LAST_SNAPSHOT_KEY, "") || null;
          const file = loadFile ?? (l.snapshots.some((x) => x.file === last) ? last! : (l.snapshots.find((x) => !x.diff) ?? l.snapshots[0])?.file);
          if (file) void load(file, quiet);
          return { l, file };
        })
        .catch((e: Error) => {
          if (isUnreachable(e)) void checkServer();
          else setError(e.message);
          return undefined;
        }),
    [load],
  );

  // how lib/projects.ts lists and loads snapshots (opening a project: its cache, then a quiet refresh)
  // ⇧F10 / the Menu key: the focused thing's right-click menu (lib/menuKey.ts)
  useEffect(() => {
    // the Tests workspace's data: loaded per project, read again as files are written (lib/tests.ts)
    startTests();
    // the .contracts folders, read and checked (lib/contracts.ts)
    startContracts();
    startContractsDraft();
    window.addEventListener("keydown", onMenuKey);
    // Esc Esc: out of a comparison, back to the project as it was (lib/leaveWorkspace.ts)
    window.addEventListener("keydown", onWorkspaceEscape, true);
    return () => {
      window.removeEventListener("keydown", onMenuKey);
      window.removeEventListener("keydown", onWorkspaceEscape, true);
    };
  }, []);
  const listRef = useRef(list);
  useEffect(() => {
    listRef.current = list;
  }, [list]);
  useEffect(() => {
    registerProjectHost({
      list: () => listRef.current,
      load: (file, quiet) => load(file, quiet),
      relist: async (file, quiet) => {
        if (file) await refreshList(file, quiet);
        else setList(await fetchSnapshotList());
      },
    });
  }, [load, refreshList]);

  // the server gone: asked again until it answers, then the project opens by itself (lib/serverLink.ts)
  useEffect(() => startServerLink(), []);
  useEffect(
    () =>
      onServerBack(() => {
        setError(undefined);
        const root = useExplorer.getState().snapshot?.rootDir;
        if (root) void read(root, {}, true);
        else void refreshList();
      }),
    [refreshList],
  );
  // the open project's files followed: saved changes re-read it quietly (Settings → Follow file changes)
  useEffect(() => startWatching(), []);
  useEffect(() => startPackages(), []);
  // the Changes view's list (and the editor's gutter marks against HEAD) kept up to date
  useEffect(() => startGitStatus(), []);
  useEffect(() => startPanels(), []);
  useEffect(() => startSyncNews(), []);
  // flows you turned on run by themselves
  useEffect(() => {
    startFlowSignals();
    return startFlowTriggers();
  }, []);
  // the desktop app's own updates (the web version has none)
  useEffect(() => startAppUpdates((m) => useExplorer.getState().notify(m, "failed")), []);
  // What's new once per new version (Welcome opens with it), its first entry unfolded
  useEffect(() => startWhatsNew(APP_VERSION, (since) => whatsNewItems(RELEASES, RELEASE_COMMITS, since, APP_VERSION!, "changelog")[0]?.key), []);
  // Changed lines (F17): the lens's changed lines kept current
  useEffect(() => startChangedLines(), []);
  useEffect(() => startBaseCompare(), []);
  // a closed comparison's exported commits and its Run this branch go with it (lib/awayCleanup.ts)
  useEffect(
    () =>
      watchAway(
        () => useExplorer.getState().snapshot,
        () => keptSnapshots([parkedSnapshot(), homeSnapshot(), useCompareDialog.getState().comparison?.snapshot]),
        (fn) => {
          const a = useExplorer.subscribe((s, p) => s.snapshot !== p.snapshot && fn());
          const b = useWorkspace.subscribe(fn);
          const c = useOpenProjects.subscribe(fn);
          const d = useCompareDialog.subscribe((s, p) => s.comparison?.snapshot !== p.comparison?.snapshot && fn());
          return () => (a(), b(), c(), d());
        },
      ),
    [],
  );
  // a project built by an older version of the app (cached from before an update) is read again
  useEffect(() => startOutdatedCheck(), []);

  // On start, as an IDE does: the last project from its cache, then its view read again quietly —
  // once per page (effects run twice in development: a second read would cancel the first).
  useEffect(() => {
    void refreshList().then((r) => {
      const entry = r?.l.snapshots.find((s) => s.file === r.file);
      if (startupRefreshDone || !entry?.rootDir || entry.diff) return;
      startupRefreshDone = true;
      void read(entry.rootDir, { latest: entry.commit?.ref }, true);
    });
  }, [refreshList]);

  // After deleting snapshots: if the loaded one went, load the newest left (or show nothing loaded).
  const afterDelete = useCallback(
    async (removed: string[]) => {
      try {
        const l = await fetchSnapshotList();
        setList(l);
        const name = useExplorer.getState().snapshotName;
        if (name && removed.includes(name)) {
          if (readSetting(LAST_SNAPSHOT_KEY, "") === name) writeSetting(LAST_SNAPSHOT_KEY, undefined);
          const next = l.snapshots[0]?.file;
          if (next) void load(next);
          else useExplorer.getState().unloadSnapshot();
        }
      } catch (e) {
        setError((e as Error).message);
      }
    },
    [load],
  );

  // ⌃Tab / ⌃⇧Tab: the open projects in most-recently-used order, before the editor sees the key (F1.3)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Tab" || !e.ctrlKey || e.metaKey || e.altKey) return;
      const { order, mru, active } = useOpenProjects.getState();
      const to = nextProject(order, mru, active, e.shiftKey ? -1 : 1);
      if (!to) return;
      e.preventDefault();
      e.stopPropagation();
      void switchTo(to);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  // ⌘K opens search anywhere (diagram shortcuts live in the Canvas).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // ⌘, opens and closes the settings, as in editors
      if ((e.metaKey || e.ctrlKey) && e.key === ",") {
        e.preventDefault();
        const st = useExplorer.getState();
        st.setSettingsOpen(!st.settingsOpen);
        return;
      }
      // ⌘1 – ⌘3: the focused group's view of its file; ⌘4 / ⌘5: show or hide the Diagram, the Live preview
      const view = viewByKey(e);
      if (view) {
        e.preventDefault();
        // (a file's view brings the work back to the editor)
        if (isFileView(view)) pickFileView(view);
        else useExplorer.getState().setPanel(view);
        return;
      }
      // the side panels and views (VS Code's keys): ⌘B the side panel, ⌥⌘B the details, ⇧⌘E / ⇧⌘F / ⌃⇧G Explorer, Search, Changes
      if (!e.defaultPrevented && useExplorer.getState().snapshot) {
        const mod = e.metaKey || e.ctrlKey;
        const st = useExplorer.getState();
        const side = mod && !e.shiftKey && e.code === "KeyB" ? (e.altKey ? "details" : "tree") : undefined;
        const view = mod && e.shiftKey && !e.altKey && (isMac ? e.metaKey : true) && e.code === "KeyE" ? "project" : mod && e.shiftKey && !e.altKey && e.code === "KeyF" && st.area !== "editor" ? "search" : e.ctrlKey && e.shiftKey && !e.metaKey && !e.altKey && e.code === "KeyG" ? "diff" : undefined;
        // ⌃⇧G with a comparison open or kept: between it and the project (lib/workspace.ts), else Changes
        if (view === "diff" && flipWorkspace()) {
          e.preventDefault();
          return;
        }
        if (side === "tree") st.setTreeOpen(!st.treeOpen);
        else if (side === "details") st.setDetailsOpen(!detailsShown(st));
        else if (view === "project") focusExplorer();
        else if (view) showSideView(view);
        if (side || view) {
          e.preventDefault();
          return;
        }
      }
      // ⌃⇧R / ⌃⇧D (Ctrl+Shift+F10 / F9 off the Mac): run or debug the tests of what's in front (lib/tests.ts)
      const testKey = useExplorer.getState().snapshot ? testKeyOf(e, isMac) : undefined;
      if (testKey) {
        e.preventDefault();
        runInContext(testKey);
        return;
      }
      // ⌃⇧L (Ctrl+Shift+F8 off the Mac): the coverage lens, off ⇄ the last mode (F10, F12)
      if (useExplorer.getState().snapshot && lensKeyOf(e, isMac)) {
        e.preventDefault();
        toggleCoverageLens();
        return;
      }
      // ⌥⇧D: compare the element shown with master, in the view you're in (lib/baseCompare.ts)
      if (e.code === "KeyD" && e.altKey && e.shiftKey && !e.metaKey && !e.ctrlKey && useExplorer.getState().snapshot) {
        if (toggleBaseCompare()) e.preventDefault();
        return;
      }
      // ⌘J shows and hides the bottom panel (VS Code's)
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "j" && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        if (useExplorer.getState().snapshot) togglePanel();
        return;
      }
      // ⌃`: the Terminal with the keyboard in it; again from there hides it (VS Code's). ⌃⇧`: a new one
      if (e.code === "Backquote" && e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        if (!useExplorer.getState().snapshot) return;
        if (e.shiftKey) void newTerminal();
        else if (document.activeElement?.closest(".pv-term:not(.pv-term--script)")) hidePanel();
        else showTerminal();
        return;
      }
      // ⌘9 (Alt+9 off the Mac): the Git workspace, focus in its log; again with focus there leaves it (JetBrains')
      if (e.code === "Digit9" && !e.shiftKey && !e.ctrlKey && (isMac ? e.metaKey && !e.altKey : e.altKey && !e.metaKey)) {
        e.preventDefault();
        if (!useExplorer.getState().snapshot) return;
        if (gitShown() && document.activeElement?.closest(".pv-gitlog")) leaveGitSpace();
        else {
          showGitSpace();
          focusGitLog();
        }
        return;
      }
      // ⌃⌘I (Ctrl+Alt+I off the Mac) opens and closes Claude, the sidebar's tab beside Details (VS Code's chat)
      if (e.code === "KeyI" && e.ctrlKey && (isMac ? e.metaKey && !e.altKey : e.altKey && !e.metaKey) && !e.shiftKey) {
        e.preventDefault();
        toggleClaude();
        return;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <ReactFlowProvider>
      <Flex direction="column" h="100vh" bg="shell.bg" overflow="hidden" data-shell="">
        <Toolbar list={list} onScan={() => setScanOpen(true)} onScanPath={(path) => void read(path, {})} onManageSnapshots={() => setSnapshotsOpen(true)} />
        {snapshot?.commit && !snapshot.diff && <BranchBar commit={snapshot.commit} />}
        <CoverageBar />
        {snapshot && <ServerDown />}
        {error && (
          <Box px="4" py="2" bg="red.subtle" color="red.fg" fontSize="sm">
            {error}
          </Box>
        )}
        {/* docked side by side, flush: file tree, canvas, details */}
        <Flex flex="1" minH="0" data-workbench="">
          <ActivityBar />
          <ErrorBoundary area="Project tree" kind="panel" resetKeys={[snapshot]} recovery={RECOVERY.files}>
            <FileTree />
          </ErrorBoundary>
          {/* the plugin workspace (design §18) draws over the main column, which stays mounted: hidden + inert */}
          <Box flex="1" minW="0" position="relative" display="flex" data-lite-mode={lite || undefined}>
          <Flex flex="1" direction="column" minW="0" style={pluginSpace ? OUT_OF_SIGHT : undefined} inert={!!pluginSpace || undefined} aria-hidden={pluginSpace ? true : undefined} onFocus={(e) => rememberMainFocus(e.target)}>
          <Box flex="1" position="relative" minW="0" minH="0" bg="canvas.bg" overflow="hidden">
            {loading ? (
              <Flex h="full" align="center" justify="center" data-loading-screen="">
                <Spinner size="lg" label="Loading the project" />
              </Flex>
            ) : !snapshot && serverDown ? (
              <ServerDown full />
            ) : !snapshot ? (
              <NoProjectView list={list} onOpenFolder={() => setScanOpen(true)} />
            ) : (
              <>
                {/* the editor and, on its right, the Diagram and the Live preview as panels (design: per-file views and side panels) */}
                <div className="pv-workbench" ref={measureRoom} data-max={dockMax || undefined}>
                  <div className="pv-workbench__editor" onPointerDownCapture={() => useExplorer.getState().setArea("editor")} onFocusCapture={(e) => keyboardFocus(e.target) && useExplorer.getState().setArea("editor")}>
                    {/* the editor: file tabs, each file in Code, Render tree or Call tree */}
                    <div className="pv-pane">
                      <ProposedEditView>
                        <ErrorBoundary area="Editor" kind="view" resetKeys={[snapshot]} recovery={RECOVERY.code}>
                          <CodeView />
                        </ErrorBoundary>
                      </ProposedEditView>
                    </div>
                    {/* ⌘F: find an element in the editor's tree */}
                    <ViewFind scope="editor" />
                  </div>
                  <RightDock
                    previewMounted={previewOpened}
                    diagram={
                      <>
                        <DiagramHeader />
                        <div className="pv-dock__body">
                          <ErrorBoundary area="Diagram" kind="view" resetKeys={[snapshot]} recovery={RECOVERY.diagram}>
                            <Canvas />
                          </ErrorBoundary>
                          <ViewFind scope="diagram" />
                          {/* the empty diagram: a watermark, as an empty editor's (adding is from the tree) */}
                          {diagramOpen && visible.length === 0 && (
                            <Watermark
                              lead={
                                <>
                                  <span>
                                    Drag from the Project tree
                                    <br />
                                    or right-click an element anywhere and pick <b>Add to diagram</b>
                                  </span>
                                  <Button colorPalette="accent" size="sm" onClick={() => setSearchOpen(true)}>
                                    <IconPlus size={15} /> Add elements…
                                  </Button>
                                </>
                              }
                              rows={[
                                ["Add elements", "Space"],
                                ["Find an element", `${MOD}P`],
                                ["Run a command", isMac ? "⇧⌘P" : "Ctrl+Shift+P"],
                                ["Switch views", `${MOD}1…5`],
                                ["Show the panel", keyHint("panel")],
                                ...(aiOn ? [[`Ask ${ai}`, keyHint("claude")] as [string, string]] : []),
                              ]}
                            />
                          )}
                        </div>
                      </>
                    }
                    preview={
                      <div className="pv-dock__body">
                        {/* once opened, the live preview stays mounted (hidden) so its page keeps its state */}
                        <ErrorBoundary area="Live preview" kind="view" resetKeys={[previewRoot]} recovery={RECOVERY.preview}>
                          <PreviewView active={previewShown} />
                        </ErrorBoundary>
                      </div>
                    }
                  />
                </div>
              </>
            )}
          </Box>
          {/* ⌘J: Problems · Usages · Search · Scripts, under whichever view */}
          {snapshot && !loading && (
            <ErrorBoundary area="Panel" kind="panel" resetKeys={[snapshot]} recovery={RECOVERY.panel}>
              <BottomPanel />
            </ErrorBoundary>
          )}
          <BreakpointMenu />
          </Flex>
          {snapshot && !loading && pluginSpaceMounted && (
            // hidden, not display:none, after leaving: the ticket keeps its scroll (D58)
            <Box position="absolute" inset="0" display="flex" style={inPlugin ? undefined : OUT_OF_SIGHT} inert={!inPlugin || undefined} aria-hidden={inPlugin ? undefined : true}>
              <ErrorBoundary area="Plugin workspace" kind="view" resetKeys={[pluginSpace?.view]} recovery={RECOVERY.panel}>
                <PluginWorkspace />
              </ErrorBoundary>
            </Box>
          )}
          {snapshot && !loading && testsMounted && (
            // the Tests workspace (F4, A5): drawn over the main column like a plugin's, kept once shown
            <Box position="absolute" inset="0" display="flex" style={inTests ? undefined : OUT_OF_SIGHT} inert={!inTests || undefined} aria-hidden={inTests ? undefined : true}>
              <ErrorBoundary area="Tests" kind="view" resetKeys={[snapshot.rootDir]} recovery={RECOVERY.tests}>
                <TestsWorkspace />
              </ErrorBoundary>
            </Box>
          )}
          {snapshot && !loading && contractsMounted && (
            // the Contracts view: over the main column like Tests, kept once shown
            <Box position="absolute" inset="0" display="flex" style={inContracts ? undefined : OUT_OF_SIGHT} inert={!inContracts || undefined} aria-hidden={inContracts ? undefined : true}>
              <ErrorBoundary area="Contracts" kind="view" resetKeys={[snapshot.rootDir]} recovery={RECOVERY.contracts}>
                <ContractsWorkspace />
              </ErrorBoundary>
            </Box>
          )}
          {snapshot && !loading && flowsMounted && (
            // the Flows view: a run outside the chat, over the main column like Contracts
            <Box position="absolute" inset="0" display="flex" style={inFlows ? undefined : OUT_OF_SIGHT} inert={!inFlows || undefined} aria-hidden={inFlows ? undefined : true}>
              <ErrorBoundary area="Flows" kind="view" resetKeys={[snapshot.rootDir]} recovery={RECOVERY.loops}>
                <FlowsWorkspace />
              </ErrorBoundary>
            </Box>
          )}
          {snapshot && !loading && inOverview && (
            // the Overview: every project's state, so it is there only while it is looked at (what is picked and where the map was are kept: lib/overview.ts)
            <Box className="pv-gitws" data-testid="overview">
              <ErrorBoundary area="Overview" kind="view" resetKeys={[snapshot.rootDir]} recovery={RECOVERY.overview}>
                <OverviewWorkspace onOpenFolder={() => setScanOpen(true)} />
              </ErrorBoundary>
            </Box>
          )}
          {snapshot && !loading && gitMounted && (
            // the Git workspace (GT1): over the main column like Tests, kept once shown (its scroll, panes, selection)
            <Box className="pv-gitws" style={inGit ? undefined : OUT_OF_SIGHT} inert={!inGit || undefined} aria-hidden={inGit ? undefined : true} data-testid="git-workspace">
              <ErrorBoundary area="Git" kind="view" resetKeys={[snapshot.rootDir]} recovery={RECOVERY.gitlog}>
                <GitPanel active={inGit} />
              </ErrorBoundary>
            </Box>
          )}
          {/* Claude's dock mode: its message box over whichever main view */}
          {lite && aiOn && snapshot && !loading && (
            <ErrorBoundary area={ai} kind="panel" resetKeys={[snapshot.rootDir]} recovery={RECOVERY.agent}>
              <ClaudeLite />
            </ErrorBoundary>
          )}
          {/* the app's messages: one place for every main view, the workspaces included */}
          <Notice />
          {/* the Tour of Pervidere, in every view and with no project too: in this column, so it never covers a sidebar */}
          <ErrorBoundary area="Tour" kind="panel" resetKeys={[snapshot]} recovery={RECOVERY.intro}>
            <IntroCard loading={loading} />
          </ErrorBoundary>
          </Box>
          {/* the right sidebar, a view container: Details · Claude · plugin views, one or two of them, and its icon rail at the edge (R1 / R6, IDE-113) */}
          <RightSidebar />
        </Flex>
        {/* the window's foot, whatever the view: scripts, then the view's information and tools */}
        <StatusBar />
      </Flex>
      <MissingPopover />
      <SettingsModal onLibraries={() => setLibrariesOpen(true)} />
      <AppUpdateDialog />
      <WhatChangedDialog />
      <LibrariesModal open={librariesOpen} onOpenChange={setLibrariesOpen} />
      <ErrorBoundary area="All changes" kind="panel" resetKeys={[snapshot]}>
        <ChangesModal />
        <CommitDialog />
      </ErrorBoundary>
      <ElementMenuHost />
      <EditPropsHost />
      <BaseCompareHost />
      <MenuHost />
      <PreviewWindowHost />
      <DropZones />
      <BlameHost />
      <BackendsHost />
      <ConnectorHost />
      <ConnectHost />
      <CloneDialog />
      <PanelDialogs />
      <ProjectDialogs />
      <TicketPicker />
      <ScanModal open={scanOpen} onOpenChange={setScanOpen} onScanned={(file) => void refreshList(file)} />
      <ProjectsModal open={snapshotsOpen} onOpenChange={setSnapshotsOpen} list={list} current={snapshot?.rootDir} onDeleted={(removed) => void afterDelete(removed)} />
      {/* ⌘P / ⌘T / ⇧⌘O / ⌃G in every view, and the title bar's Search */}
      <QuickOpen />
      <LoopEditorDialog />
      <FlowAskDialog />
      <ConfirmExpansion />
      <DeleteFileDialog />
      <FileActionDialog />
      <RenameRunDialog />
      <DocumentDialogs />
      {/* the Git panel's write dialogs and the top bar's branch checkout (lib/gitWrite.ts), mounted with or without the panel */}
      <GitWriteDialogs />
      <PluginDialogs />
      <TrustDialog />
      <ViewKeysDialog />
    </ReactFlowProvider>
  );
}

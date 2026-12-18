import { DiagramHeader } from "./components/canvas/DiagramHeader.tsx";
import { QuickOpen } from "./components/views/QuickOpen.tsx";
import { LoopEditorDialog } from "./components/loops/LoopEditorDialog.tsx";
import { CANVAS_ADD } from "./lib/features.ts";
import { Box, BrandMark, Button, EmptyState, Flex, Spinner, Text } from "@rae/design-system";
import { IconFolderOpen, IconPlus, IconSelect } from "@rae/design-system/icons";
import { ReactFlowProvider } from "@xyflow/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { AgentPanel } from "./components/agent/AgentPanel.tsx";
import { Canvas } from "./components/Canvas.tsx";
import { ConfirmExpansion } from "./components/ConfirmExpansion.tsx";
import { DeleteFileDialog } from "./components/DeleteFileDialog.tsx";
import { GitWriteDialogs } from "./components/gitlog/GitWriteDialogs.tsx";
import { FileActionDialog } from "./components/FileActionDialog.tsx";
import { RenameRunDialog } from "./components/coverage/RenameRunDialog.tsx";
import { DetailsPanel } from "./components/DetailsPanel.tsx";
import { SettingsModal } from "./components/settings/SettingsModal.tsx";
import { CallTreeView } from "./components/views/CallTreeView.tsx";
import { RenderTreeView } from "./components/views/RenderTreeView.tsx";
import { CodeView } from "./components/views/CodeView.tsx";
import { PreviewView } from "./components/views/PreviewView.tsx";
import { PaneSash, ViewPane } from "./components/views/ViewPane.tsx";
import { readBesideRatio } from "./lib/pane.ts";
import { BottomPanel } from "./components/panel/BottomPanel.tsx";
import { BreakpointMenu } from "./components/debug/BreakpointMenu.tsx";
import { hidePanel, showPanel, togglePanel, usePanel } from "./lib/panel.ts";
import { focusGitLog } from "./lib/gitLog.ts";
import { rememberMainFocus, showSideView } from "./lib/sideViews.ts";
import { isMac, keyHint } from "./lib/keymap.ts";
import { Watermark } from "./components/views/Watermark.tsx";

const MOD = isMac ? "⌘" : "Ctrl+";
import { StatusBar } from "./components/StatusBar.tsx";
import { viewByKey } from "./lib/views.tsx";
import { ViewFind } from "./components/views/ViewFind.tsx";
import { startWatching } from "./lib/watch.ts";
import { startGitStatus } from "./lib/gitStatus.ts";
import { startChangedLines } from "./lib/coverageChanged.ts";
import { startBaseCompare, toggleBaseCompare } from "./lib/baseCompare.ts";
import { BaseCompareHost } from "./components/compare/BaseCompare.tsx";
import { beforeLoad, flipWorkspace, homeSnapshot, isAway, LAST_SNAPSHOT_KEY, markHomeStale, parkedSnapshot, useWorkspace } from "./lib/workspace.ts";
import { acceptBackground, followReturnRead, isLive, keptSnapshots, nextProject, switchTo, useOpenProjects } from "./lib/openProjects.ts";
import { watchAway } from "./lib/awayCleanup.ts";
import { onWorkspaceEscape } from "./lib/leaveWorkspace.ts";
import { startOutdatedCheck } from "./lib/outdated.ts";
import { ActivityBar } from "./components/ActivityBar.tsx";
import { FileTree } from "./components/FileTree.tsx";
import { PluginWorkspace } from "./components/plugins/PluginWorkspace.tsx";
import { TestsWorkspace } from "./components/tests/TestsWorkspace.tsx";
import { runInContext, startTests } from "./lib/tests.ts";
import { lensKeyOf, testKeyOf } from "./lib/testsView.ts";
import { CoverageBar, MissingPopover } from "./components/coverage/CoverageBar.tsx";
import { toggleCoverageLens } from "./lib/coverage.ts";
import { PluginDialogs } from "./components/plugins/PluginDialogs.tsx";
import { LibrariesModal } from "./components/LibrariesModal.tsx";
import { ScanModal } from "./components/ScanModal.tsx";
import { read, registerProjectHost } from "./lib/projects.ts";
import { Notice } from "./components/Notice.tsx";
import { ScanProgress } from "./components/ScanProgress.tsx";
import { ChangesModal } from "./components/git/ChangesModal.tsx";
import { CommitDialog } from "./components/git/CommitDialog.tsx";
import { isComparison } from "./lib/diff.ts";
import { showComparison, useCompareDialog } from "./lib/compareDialog.ts";
import { ProjectsModal } from "./components/ProjectsModal.tsx";
import { BranchBar, DiffBar } from "./components/DiffBar.tsx";
import { Toolbar } from "./components/Toolbar.tsx";
import { fetchSnapshot, fetchSnapshotList, type SnapshotList } from "./lib/api.ts";
import { useExplorer } from "./store.ts";
import { ImpactModal } from "./components/ImpactModal.tsx";
import { readSetting, writeSetting } from "./lib/settings.ts";
import { toggleClaude, useAgent } from "./lib/agent.ts";
import "./lib/codeFollow.ts";
import "./lib/threads.ts";
import "./lib/aiSettings.ts";
import { onMenuKey } from "./lib/menuKey.ts";
import { ElementMenuHost } from "./components/menus/ElementMenuHost.tsx";
import { MenuHost } from "./components/menus/MenuHost.tsx";
import { ErrorBoundary } from "./components/errors/ErrorBoundary.tsx";
import { RECOVERY } from "./components/errors/recovery.ts";

/** The open project was read again once since the page loaded. */
let startupRefreshDone = false;

export function App() {
  const snapshot = useExplorer((s) => s.snapshot);
  const visible = useExplorer((s) => s.visible);
  const viewMode = useExplorer((s) => s.viewMode);
  const pluginSpace = useExplorer((s) => s.pluginSpace);
  // mounted on first entry, then kept (hidden) so going back in is instant
  const [pluginSpaceMounted, setPluginSpaceMounted] = useState(false);
  const inPlugin = !!pluginSpace && pluginSpace.view !== "tests";
  const inTests = pluginSpace?.view === "tests";
  if (inPlugin && !pluginSpaceMounted) setPluginSpaceMounted(true);
  const [testsMounted, setTestsMounted] = useState(false);
  if (inTests && !testsMounted) setTestsMounted(true);
  const agentOpen = useAgent((s) => s.open);
  // the live preview, once shown, is kept (hidden under the other views) while the same project is open
  // a second view beside the main one (Code ⇄ live preview), sharing the width by a sash
  const beside = useExplorer((s) => s.beside);
  const [besideRatio, setBesideRatio] = useState(readBesideRatio);
  const split = !!beside;
  const paneOf = (v: "code" | "preview") => (beside === v ? "beside" : "main");
  const previewRoot = useExplorer((s) => s.snapshot?.rootDir);
  const previewShown = viewMode === "preview" || beside === "preview";
  const [previewOpenedIn, setPreviewOpenedIn] = useState<string>();
  if (previewShown && previewRoot && previewOpenedIn !== previewRoot) setPreviewOpenedIn(previewRoot);
  const previewOpened = previewShown || (!!previewRoot && previewOpenedIn === previewRoot);
  const { setSnapshot, setSearchOpen } = useExplorer.getState();
  const [list, setList] = useState<SnapshotList>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const [scanOpen, setScanOpen] = useState(false);
  const [librariesOpen, setLibrariesOpen] = useState(false);
  const [snapshotsOpen, setSnapshotsOpen] = useState(false);

  // `quiet`: a background refresh swapping in the fresh snapshot (no loading screen over the diagram)
  // the newest load wins: one that finishes after a later one started is dropped
  const loadSeq = useRef(0);
  const load = useCallback(
    async (file: string, quiet = false) => {
      const seq = ++loadSeq.current;
      if (!quiet) setLoading(true);
      setError(undefined);
      try {
        const snap = await fetchSnapshot(file);
        if (seq !== loadSeq.current) return;
        // a comparison never replaces the project: it opens in the All changes window (lib/compareDialog.ts)
        if (isComparison(snap)) return void showComparison(snap, file);
        // a quiet read of a project kept in the background: kept in its slot, not shown (lib/openProjects.ts)
        if (quiet && acceptBackground(snap, file)) return;
        // a quiet read of the project that lands while its comparison is shown: the project is marked stale, the comparison stays (as watch.ts does)
        const cur = useExplorer.getState().snapshot;
        if (quiet && cur && isAway(cur) && !isAway(snap) && cur.rootDir === snap.rootDir) return void markHomeStale();
        // the quiet re-read of a project just brought back from its tab: its undo, selection and diagram stay
        if (quiet && followReturnRead(snap, file)) return;
        // a project kept in a tab opened again from a menu: its slot comes back as it was left
        if (!quiet && isLive(snap.rootDir) && !isAway(snap) && useExplorer.getState().snapshot?.rootDir !== snap.rootDir) return void switchTo(snap.rootDir);
        // a comparison opens in a workspace of its own (the project kept as it is); the project's
        // working tree again while comparing: back to it as it was (lib/workspace.ts)
        if (beforeLoad(snap, file)) return;
        setSnapshot(snap, file);
        // what opens next time: the project, never a comparison or a branch view over it
        if (!isAway(snap)) writeSetting(LAST_SNAPSHOT_KEY, file);
      } catch (e) {
        if (seq === loadSeq.current) setError((e as Error).message);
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
          setList(l);
          // The project opened last time (what was last read of it, and its diagram), else the newest.
          const last = readSetting(LAST_SNAPSHOT_KEY, "") || null;
          const file = loadFile ?? (l.snapshots.some((x) => x.file === last) ? last! : (l.snapshots.find((x) => !x.diff) ?? l.snapshots[0])?.file);
          if (file) void load(file, quiet);
          return { l, file };
        })
        .catch((e: Error) => {
          setError(e.message);
          return undefined;
        }),
    [load],
  );

  // how lib/projects.ts lists and loads snapshots (opening a project: its cache, then a quiet refresh)
  // ⇧F10 / the Menu key: the focused thing's right-click menu (lib/menuKey.ts)
  useEffect(() => {
    // the Tests workspace's data: loaded per project, read again as files are written (lib/tests.ts)
    startTests();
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

  // the open project's files followed: saved changes re-read it quietly (Settings → Follow file changes)
  useEffect(() => startWatching(), []);
  // the Changes view's list (and the editor's gutter marks against HEAD) kept up to date
  useEffect(() => startGitStatus(), []);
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
      // ⌘1 – ⌘5: the main views (the toolbar's tabs)
      const view = viewByKey(e);
      if (view) {
        e.preventDefault();
        useExplorer.getState().setViewMode(view);
        return;
      }
      // the side panels and views (VS Code's keys): ⌘B the side panel, ⌘⌥B the details, ⌘⇧E / ⌘⇧F / ⌃⇧G Explorer, Search, Changes
      if (!e.defaultPrevented && useExplorer.getState().snapshot) {
        const mod = e.metaKey || e.ctrlKey;
        const st = useExplorer.getState();
        const side = mod && !e.shiftKey && e.code === "KeyB" ? (e.altKey ? "details" : "tree") : undefined;
        const view = mod && e.shiftKey && !e.altKey && (isMac ? e.metaKey : true) && e.code === "KeyE" ? "project" : mod && e.shiftKey && !e.altKey && e.code === "KeyF" && st.viewMode !== "code" ? "search" : e.ctrlKey && e.shiftKey && !e.metaKey && !e.altKey && e.code === "KeyG" ? "diff" : undefined;
        // ⌘\ outside Code (whose own splits its editor): Code beside the view, or closes it
        if (mod && !e.shiftKey && !e.altKey && e.key === "\\" && st.viewMode !== "code" && !(document.activeElement as HTMLElement | null)?.closest?.(".rae-codev")) {
          e.preventDefault();
          st.setBeside(st.beside === "code" ? undefined : "code");
          return;
        }
        // ⌃⇧G with a comparison open or kept: between it and the project (lib/workspace.ts), else Changes
        if (view === "diff" && flipWorkspace()) {
          e.preventDefault();
          return;
        }
        if (side === "tree") st.setTreeOpen(!st.treeOpen);
        else if (side === "details") st.setDetailsOpen(!st.detailsOpen);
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
      // ⌘9 (Alt+9 off the Mac): the Git panel, focus in its log; again with focus there hides it (JetBrains')
      if (e.code === "Digit9" && !e.shiftKey && !e.ctrlKey && (isMac ? e.metaKey && !e.altKey : e.altKey && !e.metaKey)) {
        e.preventDefault();
        if (!useExplorer.getState().snapshot) return;
        const p = usePanel.getState();
        if (p.open && p.tab === "git" && document.activeElement?.closest(".rae-gitlog")) hidePanel();
        else {
          showPanel("git");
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
      if (CANVAS_ADD && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k" && useExplorer.getState().snapshot) {
        e.preventDefault();
        setSearchOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setSearchOpen]);

  return (
    <ReactFlowProvider>
      <Flex direction="column" h="100vh" bg="shell.bg" overflow="hidden" data-shell="">
        <Toolbar list={list} onScan={() => setScanOpen(true)} onScanPath={(path) => void read(path, {})} onManageSnapshots={() => setSnapshotsOpen(true)} />
        {snapshot?.diff && <DiffBar diff={snapshot.diff} />}
        {snapshot?.commit && !snapshot.diff && <BranchBar commit={snapshot.commit} />}
        <CoverageBar />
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
          <Box flex="1" minW="0" position="relative" display="flex">
          <Flex flex="1" direction="column" minW="0" style={pluginSpace ? { visibility: "hidden" } : undefined} inert={!!pluginSpace || undefined} aria-hidden={pluginSpace ? true : undefined} onFocus={(e) => rememberMainFocus(e.target)}>
          {/* the diagram's editor tab strip and breadcrumb (the other views draw their own, over the canvas) */}
          {snapshot && !loading && viewMode === "diagram" && !split && <DiagramHeader />}
          <Box flex="1" position="relative" minW="0" minH="0" bg="canvas.bg" overflow="hidden">
            {!pluginSpace && <ScanProgress />}
            {!pluginSpace && <Notice />}
            {loading ? (
              <Flex h="full" align="center" justify="center" data-loading-screen="">
                <Spinner />
              </Flex>
            ) : !snapshot ? (
              <Flex h="full" align="center" justify="center">
                <EmptyState
                  icon={<BrandMark size={72} tile />}
                  title="Explore a React or Next.js app"
                  description="Open a project folder to map its components, hooks, routes and how they connect."
                >
                  <Button colorPalette="accent" size="sm" onClick={() => setScanOpen(true)}>
                    <IconFolderOpen size={15} /> Open project
                  </Button>
                </EmptyState>
              </Flex>
            ) : (
              <>
                {/* under the render stack the diagram stays as it is, out of reach (focus, screen readers) */}
                <ViewPane pane="main" split={split} ratio={besideRatio} inert={viewMode !== "diagram"}>
                  <div style={{ height: "100%", display: "flex", flexDirection: "column" }}>
                    {/* beside another view, the diagram's strip is its pane's own */}
                    {viewMode === "diagram" && split && <DiagramHeader />}
                    <div style={{ flex: 1, minHeight: 0, position: "relative" }}>
                      <ErrorBoundary area="Diagram" kind="view" resetKeys={[snapshot]} recovery={RECOVERY.diagram}>
                        <Canvas />
                      </ErrorBoundary>
                    </div>
                  </div>
                </ViewPane>
                {/* the toolbar's View menu: the render stack over the diagram (which stays as it is) */}
                {viewMode === "calls" && (
                  <ViewPane pane="main" split={split} ratio={besideRatio}>
                    <ErrorBoundary area="Call tree" kind="view" resetKeys={[snapshot]} recovery={RECOVERY.calls}>
                      <CallTreeView />
                    </ErrorBoundary>
                  </ViewPane>
                )}
                {viewMode === "tree" && (
                  <ViewPane pane="main" split={split} ratio={besideRatio}>
                    <ErrorBoundary area="Render tree" kind="view" resetKeys={[snapshot]} recovery={RECOVERY.tree}>
                      <RenderTreeView />
                    </ErrorBoundary>
                  </ViewPane>
                )}
                {(viewMode === "code" || beside === "code") && (
                  <ViewPane pane={paneOf("code")} split={split} ratio={besideRatio}>
                    <ErrorBoundary area="Code view" kind="view" resetKeys={[snapshot]} recovery={RECOVERY.code}>
                      <CodeView />
                    </ErrorBoundary>
                  </ViewPane>
                )}
                {/* once opened, the live preview stays mounted (hidden) so its page keeps its state */}
                {previewOpened && (
                  <ViewPane pane={paneOf("preview")} split={split} ratio={besideRatio} hidden={!previewShown}>
                    <ErrorBoundary area="Live preview" kind="view" resetKeys={[previewRoot]} recovery={RECOVERY.preview}>
                      <PreviewView active={previewShown} />
                    </ErrorBoundary>
                  </ViewPane>
                )}
                {split && <PaneSash ratio={besideRatio} onRatio={setBesideRatio} />}
                {/* ⌘F: find an element in the view shown */}
                <ViewFind />
                {/* the empty diagram: a watermark, as an empty editor's (adding is from the tree), centred in its pane */}
                {viewMode === "diagram" && visible.length === 0 && (
                  <ViewPane pane="main" split={split} ratio={besideRatio} passive>
                    {!CANVAS_ADD && viewMode === "diagram" && visible.length === 0 && (
                      <Watermark
                        rows={[
                          ["Drag from the Project tree"],
                          ["Find an element", `${MOD}P`],
                          ["Run a command", isMac ? "⌘⇧P" : "Ctrl+Shift+P"],
                          ["Switch views", `${MOD}1…5`],
                          ["Show the panel", keyHint("panel")],
                          ["Ask Claude", keyHint("claude")],
                        ]}
                      />
                    )}
                    {CANVAS_ADD && viewMode === "diagram" && visible.length === 0 && (
                      <Flex position="absolute" inset="0" align="center" justify="center" pointerEvents="none">
                        <Box pointerEvents="all">
                          <EmptyState
                            icon={<IconPlus />}
                            title="Empty diagram"
                            description={
                              CANVAS_ADD
                                ? `${Object.keys(snapshot.nodes).length} elements. Add one to start exploring.`
                                : `${Object.keys(snapshot.nodes).length} elements. Drag files, folders or elements from the Project tree onto it: a file or folder comes with everything inside.`
                            }
                          >
                            {CANVAS_ADD && (<>
                            <Button colorPalette="accent" size="sm" onClick={() => setSearchOpen(true)}>
                              <IconPlus size={15} /> Start exploration
                            </Button>
                            <Text fontSize="xs" color="fg.muted">
                              or press Space
                            </Text>
                            <Flex align="center" gap="1.5" mt="2" fontSize="sm" color="fg.muted">
                              <IconSelect size={15} />
                              Right-click anywhere on the diagram to add an element there
                            </Flex>
                            </>)}
                          </EmptyState>
                        </Box>
                      </Flex>
                    )}
                  </ViewPane>
                )}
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
            <Box position="absolute" inset="0" display="flex" style={inPlugin ? undefined : { visibility: "hidden" }} inert={!inPlugin || undefined} aria-hidden={inPlugin ? undefined : true}>
              <ErrorBoundary area="Plugin workspace" kind="view" resetKeys={[pluginSpace?.view]} recovery={RECOVERY.panel}>
                <PluginWorkspace />
              </ErrorBoundary>
              {/* the window's messages stay over the workspace, as over any view */}
              {inPlugin && <ScanProgress />}
              {inPlugin && <Notice />}
            </Box>
          )}
          {snapshot && !loading && testsMounted && (
            // the Tests workspace (F4, A5): drawn over the main column like a plugin's, kept once shown
            <Box position="absolute" inset="0" display="flex" style={inTests ? undefined : { visibility: "hidden" }} inert={!inTests || undefined} aria-hidden={inTests ? undefined : true}>
              <ErrorBoundary area="Tests" kind="view" resetKeys={[snapshot.rootDir]} recovery={RECOVERY.tests}>
                <TestsWorkspace />
              </ErrorBoundary>
              {inTests && <ScanProgress />}
              {inTests && <Notice />}
            </Box>
          )}
          </Box>
          {/* the secondary sidebar: Details, or Claude in its place (its tabs, SidebarTabs) */}
          {agentOpen ? (
            <ErrorBoundary area="Claude panel" kind="panel" recovery={RECOVERY.agent}>
              <AgentPanel />
            </ErrorBoundary>
          ) : pluginSpace ? null : (
            <ErrorBoundary area="Details" kind="panel" resetKeys={[snapshot]} recovery={RECOVERY.details}>
              <DetailsPanel />
            </ErrorBoundary>
          )}
        </Flex>
        {/* the window's foot, whatever the view: scripts, then the view's information and tools */}
        <StatusBar />
      </Flex>
      <MissingPopover />
      <SettingsModal onLibraries={() => setLibrariesOpen(true)} />
      <LibrariesModal open={librariesOpen} onOpenChange={setLibrariesOpen} />
      <ErrorBoundary area="All changes" kind="panel" resetKeys={[snapshot]}>
        <ChangesModal />
        <CommitDialog />
      </ErrorBoundary>
      <ImpactModal />
      <ElementMenuHost />
      <BaseCompareHost />
      <MenuHost />
      <ScanModal open={scanOpen} onOpenChange={setScanOpen} onScanned={(file) => void refreshList(file)} />
      <ProjectsModal open={snapshotsOpen} onOpenChange={setSnapshotsOpen} list={list} current={snapshot?.rootDir} onDeleted={(removed) => void afterDelete(removed)} />
      {/* ⌘P / ⌘T / ⌘⇧O / ⌃G in every view, and the title bar's command center */}
      <QuickOpen />
      <LoopEditorDialog />
      <ConfirmExpansion />
      <DeleteFileDialog />
      <FileActionDialog />
      <RenameRunDialog />
      {/* the Git panel's write dialogs and the top bar's branch checkout (lib/gitWrite.ts), mounted with or without the panel */}
      <GitWriteDialogs />
      <PluginDialogs />
    </ReactFlowProvider>
  );
}

import { create } from "zustand";
import { type CodeResults, useCodeEditor } from "./codeEditor.ts";
import { useScripts } from "./scripts.ts";
import { readSetting, writeSetting } from "./settings.ts";
import { useExplorer } from "../store.ts";

/**
 * The bottom panel (VS Code's; components/panel/BottomPanel.tsx): one dock under the view, in every
 * view, with Problems · Usages · Search · Scripts. ⌘J shows and hides it. Its result tabs show the
 * Code editor's `results` (one at a time, as before), each tab remembering the last of its kind so
 * going back to it shows that again; Scripts is the scripts console (lib/scripts.ts `open`). Both
 * stores open it on their own: a Find usages, ⌘⇧F, the status bar's Scripts.
 */
export type PanelTab = "problems" | "usages" | "search" | "scripts" | "git" | "debug" | `view:${string}`;
export type ResultsTab = Exclude<PanelTab, "scripts" | "debug" | "git" | `view:${string}`>;

/** A tab showing a view moved into the panel (R5, lib/viewContainers.ts). */
export const isViewTab = (t: PanelTab): t is `view:${string}` => t.startsWith("view:");

export const PANEL_HEIGHT = 260;
const HEIGHT_KEY = "rae.panelHeight";

interface PanelState {
  open: boolean;
  tab: PanelTab;
  height: number;
  /** The last results each result tab showed (this project's). */
  last: Partial<Record<ResultsTab, CodeResults>>;
  /**
   * The Git tab covers the workbench (design D1). Not persisted: the session remembers it (D4), the
   * first Git open of a session is maximized; another tab restores.
   */
  maximized: boolean;
  /** The Git tab was opened this session (D4: only the first open maximizes on its own). */
  gitOpened: boolean;
}

export const usePanel = create<PanelState>(() => ({ open: false, tab: "problems", height: readSetting(HEIGHT_KEY, PANEL_HEIGHT), last: {}, maximized: false, gitOpened: false }));

/** The panel covers the workbench now: open, on Git, maximized. */
export const isMaximized = (p: Pick<PanelState, "open" | "tab" | "maximized"> = usePanel.getState()) => p.open && p.tab === "git" && p.maximized;
export const setMaximized = (on: boolean) => usePanel.setState({ maximized: on });

export function tabOf(kind: CodeResults["kind"]): ResultsTab {
  return kind === "search" ? "search" : kind === "problems" ? "problems" : "usages";
}

/** Shows the panel on a tab: a result tab shows its last results again; Scripts opens the console. */
export function showPanel(tab: PanelTab = usePanel.getState().tab) {
  useExplorer.getState().leavePluginSpace();
  const p = usePanel.getState();
  // the first Git open of a session is maximized (D4); any other tab restores
  usePanel.setState({ open: true, tab, ...(tab === "git" ? (p.gitOpened ? {} : { maximized: true, gitOpened: true }) : { maximized: false }) });
  if (tab === "scripts") {
    if (!useScripts.getState().open) useScripts.getState().show();
    return;
  }
  if (useScripts.getState().open) useScripts.getState().close();
  if (tab === "debug" || tab === "git" || isViewTab(tab)) return;
  const last = usePanel.getState().last[tab];
  const now = useCodeEditor.getState().results;
  if (last && now !== last) useCodeEditor.setState({ results: last });
}

export function hidePanel() {
  usePanel.setState({ open: false });
  if (useScripts.getState().open) useScripts.getState().close();
}

/** ⌘J */
export const togglePanel = () => (usePanel.getState().open && !useExplorer.getState().pluginSpace ? hidePanel() : showPanel());

export function setPanelHeight(h: number) {
  usePanel.setState({ height: h });
  writeSetting(HEIGHT_KEY, h === PANEL_HEIGHT ? undefined : h);
}

// New results open the panel on their tab; results closed (Esc, another project) close it.
useCodeEditor.subscribe((s, prev) => {
  if (s.root !== prev.root) usePanel.setState({ last: {} });
  if (s.results === prev.results) return;
  if (s.results) {
    const tab = tabOf(s.results.kind);
    // the Search side view open: a search shows there, the panel stays as it is
    // (the Search view on screen, in whichever container holds it: R5)
    const searchView = typeof document !== "undefined" ? document.querySelector(".rae-sidesearch") : null;
    if (tab === "search" && searchView && !searchView.closest("[inert]")) return usePanel.setState((p) => ({ last: { ...p.last, search: s.results } }));
    usePanel.setState((p) => ({ open: true, tab, maximized: false, last: { ...p.last, [tab]: s.results } }));
    if (useScripts.getState().open) useScripts.getState().close();
  } else {
    const p = usePanel.getState();
    if (p.tab !== "scripts" && p.tab !== "debug" && p.tab !== "git" && !isViewTab(p.tab) && !(prev.results?.kind === "search" && p.tab !== "search")) usePanel.setState({ open: false });
  }
});

// The scripts console is the Scripts tab: opening it (the status bar, ⌘K's `>`) shows the panel there.
useScripts.subscribe((s, prev) => {
  if (s.open === prev.open) return;
  const p = usePanel.getState();
  if (s.open) usePanel.setState({ open: true, tab: "scripts", maximized: false });
  else if (p.tab === "scripts" && p.open) usePanel.setState({ open: false });
});

/** ⌘9 / Alt+9, the activity item, "View: Git Log": shows the Git tab; again (shown) hides the panel. */
export function toggleGitPanel(force?: boolean) {
  const p = usePanel.getState();
  if (!force && p.open && p.tab === "git" && !useExplorer.getState().pluginSpace) return hidePanel();
  showPanel("git");
}

// Maximized, picking a side view, another view or Settings restores the panel first (D1).
useExplorer.subscribe((s, prev) => {
  if (!isMaximized()) return;
  if (s.treeView !== prev.treeView || s.treeOpen !== prev.treeOpen || s.viewMode !== prev.viewMode || s.panels !== prev.panels || s.settingsOpen !== prev.settingsOpen || s.pluginSpace !== prev.pluginSpace) usePanel.setState({ maximized: false });
});

import { create } from "zustand";
import { type CodeResults, useCodeEditor } from "./codeEditor.ts";
import { useScripts } from "./scripts.ts";
import { readSetting, writeSetting } from "./settings.ts";
import { useExplorer } from "../store.ts";

/**
 * The bottom panel (VS Code's; components/panel/BottomPanel.tsx): one dock under the view, in every
 * view, with Problems · Usages · Search · Scripts · Debug · Terminal (lib/terminal.ts). ⌘J shows and hides it. Its result tabs show the
 * Code editor's `results` (one at a time, as before), each tab remembering the last of its kind so
 * going back to it shows that again; Scripts is the scripts console (lib/scripts.ts `open`). Both
 * stores open it on their own: a Find usages, ⇧⌘F, the status bar's Scripts.
 */
export type PanelTab = "problems" | "usages" | "search" | "scripts" | "debug" | "terminal" | `view:${string}`;
export type ResultsTab = Exclude<PanelTab, "scripts" | "debug" | "terminal" | `view:${string}`>;

/** A tab showing a view moved into the panel (R5, lib/viewContainers.ts). */
export const isViewTab = (t: PanelTab): t is `view:${string}` => t.startsWith("view:");

/** Where Find in files shows (⇧⌘F): the side panel, or the bottom one, as last picked with its button. */
const SEARCH_KEY = "pervidere.searchPlace";
export type SearchPlace = "side" | "bottom";
export const searchPlace = (): SearchPlace => (readSetting<string>(SEARCH_KEY, "side") === "bottom" ? "bottom" : "side");
export const setSearchPlace = (p: SearchPlace) => writeSetting(SEARCH_KEY, p === "side" ? undefined : p);

export const PANEL_HEIGHT = 260;
const HEIGHT_KEY = "pervidere.panelHeight";

interface PanelState {
  open: boolean;
  tab: PanelTab;
  height: number;
  /** The last results each result tab showed (this project's). */
  last: Partial<Record<ResultsTab, CodeResults>>;
}

// (Git is no longer a tab here: it is its own workspace, lib/gitSpace.ts, GT1; the tab and its Maximize were never saved)
export const usePanel = create<PanelState>(() => ({ open: false, tab: "problems", height: readSetting(HEIGHT_KEY, PANEL_HEIGHT), last: {} }));

export function tabOf(kind: CodeResults["kind"]): ResultsTab {
  return kind === "search" ? "search" : kind === "problems" ? "problems" : "usages";
}

/** Shows the panel on a tab: a result tab shows its last results again; Scripts opens the console. */
export function showPanel(tab: PanelTab = usePanel.getState().tab) {
  useExplorer.getState().leavePluginSpace();
  usePanel.setState({ open: true, tab });
  if (tab === "scripts") {
    if (!useScripts.getState().open) useScripts.getState().show();
    return;
  }
  if (useScripts.getState().open) useScripts.getState().close();
  if (tab === "debug" || tab === "terminal" || isViewTab(tab)) return;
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
    const searchView = typeof document !== "undefined" ? document.querySelector(".pv-sidesearch") : null;
    if (tab === "search" && searchView && !searchView.closest("[inert]")) return usePanel.setState((p) => ({ last: { ...p.last, search: s.results } }));
    usePanel.setState((p) => ({ open: true, tab, last: { ...p.last, [tab]: s.results } }));
    if (useScripts.getState().open) useScripts.getState().close();
  } else {
    const p = usePanel.getState();
    if (p.tab !== "scripts" && p.tab !== "debug" && p.tab !== "terminal" && p.tab !== "problems" && !isViewTab(p.tab) && !(prev.results?.kind === "search" && p.tab !== "search")) usePanel.setState({ open: false });
  }
});

// The scripts console is the Scripts tab: opening it (the status bar, ⌘K's `>`) shows the panel there.
useScripts.subscribe((s, prev) => {
  if (s.open === prev.open) return;
  const p = usePanel.getState();
  if (s.open) usePanel.setState({ open: true, tab: "scripts" });
  else if (p.tab === "scripts" && p.open) usePanel.setState({ open: false });
});

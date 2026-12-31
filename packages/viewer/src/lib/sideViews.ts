import { openSearch, useCodeEditor } from "./codeEditor.ts";
import { searchPlace, showPanel } from "./panel.ts";
import { isSpaceView, type TreeView, useExplorer } from "../store.ts";
import { revealView, uncoverSpace, useViewLayout, whereIs } from "./viewContainers.ts";

/** A side view moved to the right sidebar or the bottom panel (R5): shown there instead. */
const movedAway = (v: TreeView) => {
  const c = whereIs(v);
  return !!c && c !== "left";
};

/* The side panel's views (the activity bar, ⇧⌘E / ⇧⌘F / ⌃⇧G): picking one, and the Search view's field. */

/** Shows a side view; its own icon (or key) again folds the side panel away. Search focuses its field. */
export function pickSideView(v: TreeView, workspace = false) {
  const s = useExplorer.getState();
  // a plugin's `tabs` view (design §18): enters the plugin workspace; its item again leaves it
  if (workspace && isSpaceView(v)) {
    if (s.pluginSpace?.view !== v) return s.enterPluginSpace(v);
    // another view was opened over its list: the list again, the icon once more leaves
    if (useViewLayout.getState().covered === v) return uncoverSpace();
    s.leavePluginSpace();
    return restoreMainFocus();
  }
  const inSpace = !!s.pluginSpace;
  if (inSpace) s.leavePluginSpace(false);
  if (movedAway(v)) {
    revealView(v);
    if (v === "search") focusSideSearch();
    return;
  }
  if (!inSpace && v === s.treeView && s.treeOpen) return s.setTreeOpen(false);
  s.setTreeView(v);
  if (v === "search") focusSideSearch();
}

/** Shows a side view without folding (the keys: VS Code's ⇧⌘E / ⇧⌘F / ⌃⇧G focus theirs); Search with `query`. */
export function showSideView(v: TreeView, query?: string) {
  // the search moved to the bottom panel (its button): there
  if (v === "search" && !movedAway(v) && searchPlace() === "bottom") {
    showPanel("search");
    if (query || !useCodeEditor.getState().results) openSearch(query);
    focusField(".pv-bpanel .pv-codev__search > input");
    return;
  }
  if (movedAway(v)) revealView(v);
  else useExplorer.getState().setTreeView(v);
  if (v === "search") focusSideSearch(query);
}

/**
 * ⇧⌘E (VS Code's, JetBrains' ⌘1): the Explorer, with the keys in its tree at the open file's row; in
 * the tree already, the panel folds and the keys go back to the editor.
 */
export function focusExplorer() {
  const s = useExplorer.getState();
  const inTree = !!document.activeElement?.closest(".pv-filetree [role=tree]");
  if (inTree && s.treeView === "project" && !movedAway("project")) {
    s.setTreeOpen(false);
    return focusEditor();
  }
  showSideView("project");
  let tries = 0;
  const go = () => {
    const tree = document.querySelector<HTMLElement>(".pv-filetree [role=tree]");
    const row = tree?.querySelector<HTMLElement>("[role=treeitem][data-selected]") ?? tree?.querySelector<HTMLElement>("[role=treeitem]");
    if (row) return row.focus();
    if (++tries < 30) requestAnimationFrame(go);
  };
  requestAnimationFrame(go);
}

/** The keys back in the editor shown (Esc in the tree). */
export function focusEditor() {
  const pane = document.querySelector<HTMLElement>(".pv-codev__group-pane[data-focused] .cm-content") ?? document.querySelector<HTMLElement>(".pv-codev__group-pane .cm-content");
  if (pane) pane.focus({ preventScroll: true });
  else restoreMainFocus();
}


/** Focuses the Search view's field (once it's mounted), its text selected. */
export function focusSideSearch(query?: string) {
  if (query) openSearch(query);
  focusField(".pv-sidesearch input");
}

function focusField(selector: string) {
  let tries = 0;
  const go = () => {
    const input = document.querySelector<HTMLInputElement>(selector);
    if (input) return (input.focus(), input.select());
    if (++tries < 10) requestAnimationFrame(go);
  };
  requestAnimationFrame(go);
}

/* The main view's last focused element (App records it), for leaving a plugin workspace (design §18). */
let mainFocus: WeakRef<HTMLElement> | undefined;
export function rememberMainFocus(el: EventTarget | null) {
  if (el && typeof (el as HTMLElement).focus === "function") mainFocus = new WeakRef(el as HTMLElement);
}

/**
 * Leaving by the activity item: focus goes back to the main view's last focused element if it is
 * still there (once the column is no longer inert), else stays on the item.
 */
export function restoreMainFocus() {
  let tries = 0;
  const go = () => {
    const el = mainFocus?.deref();
    if (!el?.isConnected) return;
    if (el.closest("[inert]")) return void (++tries < 10 && requestAnimationFrame(go));
    el.focus({ preventScroll: true });
  };
  requestAnimationFrame(go);
}

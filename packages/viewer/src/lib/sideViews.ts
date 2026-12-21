import { openSearch } from "./codeEditor.ts";
import { isSpaceView, type TreeView, useExplorer } from "../store.ts";
import { revealView, whereIs } from "./viewContainers.ts";

/** A side view moved to the right sidebar or the bottom panel (R5): shown there instead. */
const movedAway = (v: TreeView) => {
  const c = whereIs(v);
  return !!c && c !== "left";
};

/* The side panel's views (the activity bar, ⌘⇧E / ⌘⇧F / ⌃⇧G): picking one, and the Search view's field. */

/** Shows a side view; its own icon (or key) again folds the side panel away. Search focuses its field. */
export function pickSideView(v: TreeView, workspace = false) {
  const s = useExplorer.getState();
  // a plugin's `tabs` view (design §18): enters the plugin workspace; its item again leaves it
  if (workspace && isSpaceView(v)) {
    if (s.pluginSpace?.view !== v) return s.enterPluginSpace(v);
    s.leavePluginSpace();
    return restoreMainFocus();
  }
  if (s.pluginSpace) s.leavePluginSpace(false);
  if (movedAway(v)) {
    revealView(v);
    if (v === "search") focusSideSearch();
    return;
  }
  if (v === s.treeView && s.treeOpen) return s.setTreeOpen(false);
  s.setTreeView(v);
  if (v === "search") focusSideSearch();
}

/** Shows a side view without folding (the keys: VS Code's ⌘⇧E / ⌘⇧F / ⌃⇧G focus theirs); Search with `query`. */
export function showSideView(v: TreeView, query?: string) {
  if (movedAway(v)) revealView(v);
  else useExplorer.getState().setTreeView(v);
  if (v === "search") focusSideSearch(query);
}


/** Focuses the Search view's field (once it's mounted), its text selected. */
export function focusSideSearch(query?: string) {
  if (query) openSearch(query);
  let tries = 0;
  const go = () => {
    const input = document.querySelector<HTMLInputElement>(".rae-sidesearch input");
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

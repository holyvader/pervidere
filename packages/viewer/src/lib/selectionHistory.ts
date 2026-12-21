/**
 * Back / Forward walk through the selected nodes (on the diagram); while the render stack is shown,
 * through its places (an entry point, the block zoomed into, the details open there): each
 * `stackGo` is a history entry of its own (`stack` = its position in the stack's places), so the
 * browser's own Back / Forward step the stack too, and the selection makes no entries meanwhile. each newly selected node is a history entry;
 * going back selects (and shows) the previous one, adding it again if it was removed.
 *
 * Works the same in the browser and the desktop app: Back / Forward buttons on the canvas (the app's
 * web view has no browser toolbar) and ⌘[ / ⌘] in both; a browser's own Back / Forward too.
 */
import { useSyncExternalStore } from "react";
import { isStackView, useExplorer } from "../store.ts";
import { serverIsDesktop } from "./api.ts";
import { codeBack, codeForward } from "./codeEditor.ts";
import { stackTransition } from "../components/views/stackTransition.ts";
import { menuHooks } from "./menuHooks.ts";

/** `i`: the entry's position among the steps (0 = the first); `stack`: a render stack place (how many places before it). */
type Entry = { rae: string | null; i: number; stack?: number };
const state = (): Partial<Entry> => (history.state as Partial<Entry> | null) ?? {};

// where we are, and how far Forward can go
let index = state().i ?? 0;
let last = index;
const listeners = new Set<() => void>();
const changed = () => {
  snapshot = { canBack: index > 0, canForward: index < last };
  for (const l of listeners) l();
  menuHooks.changed();
};
let snapshot = { canBack: index > 0, canForward: index < last };

let navigating = false;

// a new place in the render stack (`stackGo`: one more behind it, nothing ahead): an entry of its own
useExplorer.subscribe((s, prev) => {
  if (navigating || s.stackPast.length !== prev.stackPast.length + 1 || s.stackFuture.length) return;
  index += 1;
  last = index;
  history.pushState({ rae: null, i: index, stack: s.stackPast.length } satisfies Entry, "");
  changed();
});

useExplorer.subscribe((s, prev) => {
  if (navigating || s.selectedId === prev.selectedId) return;
  // the render stack: the details belong to its place (Back brings them back with it), no entry
  if (isStackView(s.viewMode) && s.snapshotName === prev.snapshotName) return;
  // another snapshot: a fresh start, no stepping back into the old one's nodes
  if (s.snapshotName !== prev.snapshotName) {
    index = last = 0;
    history.replaceState({ rae: s.selectedId ?? null, i: 0 } satisfies Entry, "");
    return changed();
  }
  if (!s.selectedId || s.selectedId === state().rae) return; // clearing the selection isn't a step
  // a step after an entry of its own (a selection, or a render stack place) is a new entry
  if (state().rae || state().stack !== undefined) {
    index += 1;
    last = index; // a new step drops what Forward had
    history.pushState({ rae: s.selectedId, i: index } satisfies Entry, "");
  } else {
    // the first selection takes over the page's own entry
    history.replaceState({ rae: s.selectedId, i: index } satisfies Entry, "");
  }
  changed();
});

window.addEventListener("popstate", (e) => {
  const entry = (e.state as Partial<Entry> | null) ?? {};
  const from = index;
  index = entry.i ?? 0;
  last = Math.max(last, index);
  changed();
  const id = entry.rae;
  const s = useExplorer.getState();
  navigating = true;
  try {
    // in the stack, an entry from before its first step is where it started (place 0)
    const stackAt = entry.stack ?? (isStackView(s.viewMode) && s.stackPast.length > 0 ? 0 : undefined);
    if (stackAt !== undefined) {
      // a render stack place: step there (it brings its details); on the diagram, pass over it the
      // way the user was going (to the selection before or after it)
      if (!isStackView(s.viewMode)) {
        if (index < from && index > 0) history.back();
        else if (index > from && index < last) history.forward();
        return;
      }
      const delta = stackAt - s.stackPast.length;
      const target = delta < 0 ? s.stackPast[s.stackPast.length + delta] : s.stackFuture[delta - 1];
      // through the stack's view transition: its blocks glide when it's the same entry point
      // (its details once it has played: the panel's render would stall it)
      stackTransition(
        () => {
          navigating = true;
          try {
            for (let d = delta; d !== 0; d -= Math.sign(d)) useExplorer.getState().stackStep(d < 0 ? -1 : 1, false);
          } finally {
            navigating = false;
          }
        },
        !!target && target.root === s.stackPlace.root,
        () => {
          navigating = true;
          try {
            useExplorer.getState().showPlaceDetails();
          } finally {
            navigating = false;
          }
        },
      );
    } else if (!id || (!s.snapshot?.nodes[id] && !id.startsWith("dir:"))) s.select(undefined);
    else s.addNodes([id], { select: id, focus: id });
  } finally {
    navigating = false;
  }
});

const inStack = () => isStackView(useExplorer.getState().viewMode);
const inCode = () => useExplorer.getState().viewMode === "code";
// in the stack, within its places (the browser's history holds them as entries: one path for all)
export const goBack = () => (inCode() ? (codeBack(), true) : inStack() ? useExplorer.getState().stackPast.length > 0 && history.back() : snapshot.canBack && history.back());
export const goForward = () => (inCode() ? (codeForward(), true) : inStack() ? useExplorer.getState().stackFuture.length > 0 && history.forward() : snapshot.canForward && history.forward());

// the menu bar's Go → Back / Forward (lib/appMenu.ts)
menuHooks.history = () => snapshot;
menuHooks.back = () => void goBack();
menuHooks.forward = () => void goForward();

/** Whether Back / Forward have somewhere to go (for the canvas buttons). */
export function useSelectionHistory() {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => snapshot,
  );
}

// ⌘[ / ⌘] (Ctrl elsewhere), handled here in both apps so they behave the same (the desktop app's
// web view has no such browser shortcut; in a browser this replaces its own Back / Forward keys)
window.addEventListener("keydown", (e) => {
  if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
  if ((e.target as HTMLElement | null)?.closest?.("input, textarea, [contenteditable]")) return;
  if (e.key === "[") goBack();
  else if (e.key === "]") goForward();
  else return;
  e.preventDefault();
});
// the mouse's back / forward buttons: in the desktop app always; in a browser (which handles them
// itself, through the selection's history entries) only while the render stack is shown
window.addEventListener("mouseup", (e) => {
  if (e.button !== 3 && e.button !== 4) return;
  if (!serverIsDesktop && !inStack()) return;
  e.preventDefault();
  if (e.button === 3) goBack();
  else goForward();
});

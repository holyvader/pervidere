import { runOrder } from "../../lib/loopEdits.ts";
import { currentGraph, focusAfterRemove, useLoopEditor } from "../../lib/loopEditor.ts";

/**
 * The panel shows something else, or a card is gone, and what had the focus with it: the editor takes it.
 * Else the dialog would hand it to its first button, and the next key would press that.
 */
export function keepFocus() {
  if (document.activeElement === document.body) document.querySelector<HTMLElement>("[data-flow-editor]")?.focus({ preventScroll: true });
}
/** Focuses a step's row in the panel's list, the list itself with no such row. */
export function focusRow(id: string | undefined) {
  requestAnimationFrame(() => {
    const list = document.querySelector<HTMLElement>('[role="list"][data-loop-steps]');
    ((id && list?.querySelector<HTMLElement>(`[data-step="${CSS.escape(id)}"]`)) || list)?.focus();
  });
}

/** Removes steps (a menu, the panel's button, Delete / Backspace): focus goes to the previous row, else the next, else the list (never the toolbar). Undo brings them back. */
export function removeAndFocus(ids: readonly string[]) {
  const ed = useLoopEditor.getState();
  const g = currentGraph(ed);
  const rows = g ? runOrder(g).map((n) => n.id) : [];
  if (!ids.length || !ed.removeSteps(ids)) return;
  const left = new Set(currentGraph(useLoopEditor.getState())?.nodes.map((n) => n.id));
  // the first of them stands for all: what is gone with it is no row to go to
  const first = rows.find((id) => ids.includes(id));
  if (first) focusRow(focusAfterRemove(rows.filter((id) => left.has(id) || id === first), first));
}

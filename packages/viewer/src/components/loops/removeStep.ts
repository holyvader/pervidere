import { currentGraph, focusAfterRemove, stepRows, useLoopEditor } from "../../lib/loopEditor.ts";

/** Remove step (the button, Delete / Backspace): focus goes to the previous row, else the next, else the list (never the toolbar). */
export function removeStepAndFocus(id: string) {
  const ed = useLoopEditor.getState();
  const g = currentGraph(ed);
  const rows = g ? stepRows(g).map((n) => n.id) : [];
  if (!ed.removeStep(id)) return;
  const next = focusAfterRemove(rows, id);
  if (next) ed.select(next);
  requestAnimationFrame(() => {
    const list = document.querySelector<HTMLElement>('[role="list"][data-loop-steps]');
    (next ? list?.querySelector<HTMLElement>(`[data-step="${CSS.escape(next)}"]`) : list)?.focus();
  });
}

import { create } from "zustand";
import { useExplorer } from "../store.ts";
import { revealView, whereIs } from "./viewContainers.ts";

/**
 * "Reveal in project tree" from elsewhere (a component picked in Live preview): the file tree opens
 * on its Project tab, its folders open down to the element shown, and the row is centred. `n` bumps
 * per request (FileTree passes it on as the tree's reveal nonce).
 */
export const useTreeReveal = create<{ n: number }>(() => ({ n: 0 }));

export function revealInTree() {
  const st = useExplorer.getState();
  // the Explorer moved to another container (R5): shown there
  if ((whereIs("project") ?? "left") !== "left") revealView("project");
  else {
    if (!st.treeOpen) st.setTreeOpen(true);
    if (st.treeView !== "project") st.setTreeView("project");
  }
  useTreeReveal.setState((s) => ({ n: s.n + 1 }));
}

/**
 * The tree scrolls to its selected row once per reveal key (selection + reveal nonce), never again just
 * because its rows changed (a folder opened elsewhere in it: G3).
 */
export function needsReveal(key: string | undefined, done: string | undefined): boolean {
  return !!key && key !== done;
}

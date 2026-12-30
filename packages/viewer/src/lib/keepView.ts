import { useExplorer } from "../store.ts";

/*
 * Another project on screen, the same view (contract IDE-110): a project brings its files, tabs,
 * selection and diagram, never the view it was last left in. Whatever puts another project on screen
 * (its kept slot, or a snapshot read) does it inside `keepView`.
 */

/** Told right before another project shows: a view of one project's own that would take the screen gives way (lib/welcome.ts). */
export const beforeSwitch = new Set<(to: string) => void>();

/** Runs `swap`, which puts project `to` on screen, and leaves the window showing the view it did. */
export function keepView<T>(to: string, swap: () => T): T {
  const { viewMode, treeView, treeOpen, pluginSpace, area, panels, dockMax } = useExplorer.getState();
  for (const tell of beforeSwitch) tell(to);
  const out = swap();
  // the group the project was left in has the focus now: it shows the view, and remembers it
  useExplorer.getState().setFileView(viewMode);
  useExplorer.setState({ treeView, treeOpen, pluginSpace, area, panels, dockMax });
  return out;
}

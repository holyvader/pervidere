import { FOLDER_PREFIX } from "../graph/drawn.ts";
import { drawable, drawnWith, topPicks } from "../graph/picks.ts";
import { diagramOpen, relationFilterOf, useExplorer } from "../store.ts";

/**
 * Rows of the tree added to the diagram, dropped at `at` or not: a folder or a file comes with
 * everything inside it. The Diagram opens when it's closed. Files the scan didn't read can't be
 * drawn: a notice says so.
 */
export function addPicked(keys: Iterable<string>, at?: { x: number; y: number }) {
  const st = useExplorer.getState();
  const s = st.snapshot;
  if (!s) return;
  const picks = topPicks(s, keys);
  const drawn = drawable(s, picks);
  const left = picks.length - drawn.length;
  if (left) st.notify(`${left === 1 ? "1 item isn't" : `${left} items aren't`} on the diagram: it draws only the code files the app reads`, "warning");
  if (!drawn.length) return;
  if (!diagramOpen(st)) st.setPanel("diagram", true);
  const ids = drawnWith(s, drawn, relationFilterOf(st).libraries);
  if (ids.length === 1) st.addNodes(ids, at ? { anchor: at, select: ids[0] } : { select: ids[0], focus: ids[0] });
  else st.requestAdd(ids, drawn.length === 1 ? `Everything in ${drawn[0]!.replace(FOLDER_PREFIX, "")}` : `${drawn.length} elements from the tree`, at);
}

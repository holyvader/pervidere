import { useExplorer } from "../store.ts";
import { openInCodeBeside } from "./codeEditor.ts";

/** An element picked in a view other than the diagram: selected if it's drawn, else shown in the details (as the file tree does); with Code beside, opened there too. */
export function showDetails(id: string) {
  const st = useExplorer.getState();
  if (st.graph.elements.some((e) => e.id === id)) {
    st.inspect(undefined);
    // (`select` on the one already selected lets go of it, a second click's meaning: showing isn't a click)
    if (st.selection.length !== 1 || st.selectedId !== id) st.select(id);
  } else {
    st.select(undefined);
    st.inspect(id);
  }
  openInCodeBeside(id);
}

import { FOLDER_PREFIX } from "../../graph/drawn.ts";
import { biggestRoot, placeHolds, rootHolding, stackRoots } from "../../graph/renderStack.ts";
import { isStackView, relationFilterOf, useExplorer, type ViewMode, diagramShown } from "../../store.ts";
import { showDetails } from "./showDetails.ts";
import { isFileView } from "../../lib/viewModel.ts";
import { codeBeside, openNodeInCode } from "../../lib/codeEditor.ts";

/**
 * A tree row clicked while the render stack is the main view: go there in it. Already in the part
 * shown (the block zoomed into): it's marked where it is, the stack doesn't move. Else an entry
 * point holding it (the one shown, if it does), from the top — a step Back returns from. A folder
 * doesn't move the stack.
 */
export function followInView(id: string) {
  const st = useExplorer.getState();
  if (!isStackView(st.viewMode) || !st.snapshot || !st.index) return;
  if (id.startsWith(FOLDER_PREFIX)) return;
  const filter = relationFilterOf(st).libraries;
  const place = st.stackPlace;
  const shown = place.root ?? biggestRoot(st.snapshot, st.index, stackRoots(st.snapshot, st.index, filter), filter)?.id;
  if (shown && placeHolds(st.snapshot, st.index, shown, place.path, id, filter)) {
    st.focusInView(id, undefined, false);
    return;
  }
  st.focusInView(id, rootHolding(st.snapshot, st.index, id, filter, shown));
}

/**
 * A link in the details (a chip, a relation, a render-tree tag, a folder's file): on the diagram it
 * adds the element there (next to `opts.anchor`) and selects it; in the render stack or tree there's
 * no diagram to add to, so it opens the element's details and takes the view to it, as a tree click does.
 */
export function openLinked(id: string, opts: Parameters<ReturnType<typeof useExplorer.getState>["addNodes"]>[1] = {}) {
  const st = useExplorer.getState();
  if (diagramShown(st)) return st.addNodes([id], { select: id, focus: id, ...opts });
  showDetails(id);
  followInView(id);
  // the editor: the element's file in the focused group, in its view (design: per-file views)
  if (isFileView(st.viewMode)) openNodeInCode(id);
}

/** "Open in Render tree" (the details' bar, Live preview's menu): that view, at the element; Show in ▸ Code with Code beside opens it there. */
export function openInView(id: string, mode: ViewMode) {
  const st = useExplorer.getState();
  st.setDetailsOpen(true);
  // Code already beside the view: it opens there, the view stays (showDetails opens it in Code)
  if (mode === "code" && codeBeside()) return void showDetails(id);
  if (isFileView(mode)) st.setFileView(mode);
  if (st.viewMode !== mode) st.setViewMode(mode);
  openLinked(id);
}

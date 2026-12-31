/**
 * Deleting a file from the file tree: asked first (DeleteFileDialog: which files use it), then moved
 * to the Trash by the server (macOS; removed elsewhere), its tabs closed, the project read again.
 */
import { create } from "zustand";
import { deleteCodeFile } from "./api.ts";
import { checkerAnswers, dropFile } from "./codeEditor.ts";
import { isComparison } from "./diff.ts";
import { useExplorer } from "../store.ts";

export const useDeleteAsk = create<{ id?: string; busy?: boolean }>(() => ({}));

/** Only a project file of the working tree (a commit or a comparison isn't on disk to delete). */
export function canDelete(id: string): boolean {
  const s = useExplorer.getState().snapshot;
  const n = s?.nodes[id];
  return !!s && !!n && n.kind === "module" && !n.missing && !!n.filePath && checkerAnswers(s) && !isComparison(s);
}

export const askDelete = (id: string) => useDeleteAsk.setState({ id, busy: false });
export const cancelDelete = () => useDeleteAsk.setState({ id: undefined, busy: false });

export async function confirmDelete() {
  const { id } = useDeleteAsk.getState();
  const st = useExplorer.getState();
  const s = st.snapshot;
  const n = id ? s?.nodes[id] : undefined;
  if (!s || !n || !id) return cancelDelete();
  useDeleteAsk.setState({ busy: true });
  const r = await deleteCodeFile(s.rootDir, n.filePath).catch((e: Error) => ({ deleted: false, error: e.message, trashed: false }));
  cancelDelete();
  if (!r.deleted) {
    st.notify(`Couldn't delete ${n.name}: ${r.error ?? "unknown error"}`, "failed");
    return;
  }
  dropFile(n.filePath);
  // its details (or one of its declarations') close: there's nothing left to show
  const shown = st.inspectedId ?? st.selectedId;
  if (shown && (shown === id || s.nodes[shown]?.moduleId === id)) {
    st.inspect(undefined);
    st.select(undefined);
  }
  st.notify(r.trashed ? `${n.name} moved to the Trash` : `${n.name} deleted`, "done");
  if (!st.watchFiles) {
    const { read } = await import("./projects.ts");
    void read(s.rootDir, {}, true);
  }
}

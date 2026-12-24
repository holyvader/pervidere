import { textPx } from "@pervidere/design-system";
import { FOLDER_PREFIX } from "../../graph/drawn.ts";
import { KIND_META } from "../../lib/kinds.tsx";
import { useExplorer } from "../../store.ts";

/** A right-click menu's header for an element (name, kind · path), a folder, or a selection of several. */
export function ElementMenuTitle({ id, count }: { id: string; count?: number }) {
  const node = useExplorer((s) => s.snapshot?.nodes[id]);
  if (count && count > 1) return <div style={{ fontWeight: 600, fontSize: textPx(13) }}>{count} selected</div>;
  return (
    <div>
      <div style={{ fontWeight: 600, fontSize: textPx(13) }}>{node?.name ?? (id.replace(FOLDER_PREFIX, "") || "/")}</div>
      <div style={{ fontSize: textPx(11), opacity: 0.7 }}>{node ? `${KIND_META[node.kind].label}${node.filePath ? ` · ${node.filePath}` : ""}` : "Folder"}</div>
    </div>
  );
}

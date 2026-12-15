import type { GraphNode } from "@rae/schema";
import { useMemo } from "react";
import { useCodeEditor } from "../../lib/codeEditor.ts";
import { KIND_META } from "../../lib/kinds.tsx";
import { hasCode } from "../../lib/nodeDiff.ts";
import { useExplorer } from "../../store.ts";
import { openElementMenu } from "../menus/elementMenuHost.ts";

/**
 * The Explorer's Outline section (VS Code's): the declarations of the file in front — the Code
 * view's open file, else the element shown's file — in source order. A row activates it as a tree
 * row does (`onActivate`: details, the diagram, the Code view at it).
 */
export function Outline({ onActivate, selectedId }: { onActivate: (id: string) => void; selectedId?: string }) {
  const snapshot = useExplorer((s) => s.snapshot);
  const viewMode = useExplorer((s) => s.viewMode);
  const shown = useExplorer((s) => s.inspectedId ?? s.selectedId);
  const active = useCodeEditor((s) => s.active);
  const file = useMemo(() => {
    if (!snapshot) return undefined;
    if (viewMode === "code" && active) return active;
    const n = shown ? snapshot.nodes[shown] : undefined;
    return n?.filePath || active;
  }, [snapshot, viewMode, active, shown]);
  const decls = useMemo(
    () =>
      !snapshot || !file
        ? ([] as GraphNode[])
        : Object.values(snapshot.nodes)
            .filter((n) => n.filePath === file && n.kind !== "module" && n.kind !== "external" && n.kind !== "route" && n.loc && hasCode(n))
            .sort((a, b) => a.loc!.line - b.loc!.line),
    [snapshot, file],
  );
  if (!file) return <div className="rae-outline__empty">Open a file or select an element.</div>;
  if (!decls.length) return <div className="rae-outline__empty">{file.split("/").pop()} declares no elements.</div>;
  return (
    <div className="rae-outline" role="tree" aria-label={`Outline of ${file}`}>
      {decls.map((n) => {
        const Icon = KIND_META[n.kind].icon;
        return (
          <button key={n.id} type="button" role="treeitem" className="rae-outline__row" data-selected={n.id === selectedId || undefined} title={`${KIND_META[n.kind].label} · ${file}:${n.loc!.line}`} onClick={() => onActivate(n.id)} onContextMenu={(e) => openElementMenu(e, n.id)}>
            <span className="rae-outline__icon" data-kind={n.kind} aria-hidden>
              <Icon size={14} />
            </span>
            <span className="rae-outline__name">{n.name}</span>
            <span className="rae-outline__line">{n.loc!.line}</span>
          </button>
        );
      })}
    </div>
  );
}

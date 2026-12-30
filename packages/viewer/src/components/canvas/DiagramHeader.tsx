import { Select } from "@pervidere/design-system";
import { Fragment } from "react";
import { displayName } from "../../lib/displayName.ts";
import { KIND_META } from "../../lib/kinds.tsx";
import { useExplorer } from "../../store.ts";
import { ToolsBox } from "../StatusBar.tsx";
import { PanelEnd, PanelLead } from "../views/RightDock.tsx";
import { showDetails } from "../../lib/showDetails.ts";
import { openElementMenu } from "../menus/elementMenuHost.ts";
import { pathCopySubmenu, revealEntries } from "../menus/fileMenu.tsx";
import { openMenu } from "../../lib/menuHost.ts";

/**
 * The diagram's strip and breadcrumb (its right panel, App.tsx): the panel's name, Add, then the diagram's
 * other tools on the right (undo, fit, re-layout,
 * relations: portalled in by `CanvasStatusBar` through `ToolsSlot`); under it where the element
 * shown sits (project › folders › file › element), or how many are selected, and the Outline picker.
 */
export function DiagramHeader() {
  // (the Diagram is a right panel: its name first, its close last)
  return (
    <>
      <div className="pv-rtree__tabs">
        <PanelLead />
        <ToolsBox />
        <PanelEnd wrap />
      </div>
      <DiagramCrumbs />
    </>
  );
}

function DiagramCrumbs() {
  const root = useExplorer((s) => s.snapshot?.rootDir.split("/").pop());
  const id = useExplorer((s) => s.inspectedId ?? s.selectedId);
  const node = useExplorer((s) => (id ? s.snapshot?.nodes[id] : undefined));
  const many = useExplorer((s) => (!s.inspectedId && s.selection.length > 1 ? s.selection.length : 0));
  const parts = node?.filePath ? node.filePath.split("/") : [];
  const Icon = node ? KIND_META[node.kind].icon : undefined;
  // how many elements it's related to (its relations either way, declarations aside)
  const related = useExplorer((s) => {
    if (!id || !s.index) return 0;
    const ids = new Set<string>();
    for (const e of s.index.out.get(id) ?? []) if (e.kind !== "declares") ids.add(e.to);
    for (const e of s.index.in.get(id) ?? []) if (e.kind !== "declares") ids.add(e.from);
    ids.delete(id);
    return ids.size;
  });
  return (
    <nav className="pv-crumbs" aria-label="Where the element shown is" title={node?.filePath}>
      <span className="pv-crumbs__seg" data-folder={parts.length ? "" : undefined} onContextMenu={(e) => { const dir = useExplorer.getState().snapshot?.rootDir; if (dir) openMenu(e, [pathCopySubmenu(dir), ...revealEntries(dir)], root); }}>{root}</span>
      {parts.map((p, i) => (
        <Fragment key={i}>
          <span className="pv-crumbs__sep" data-folder="">›</span>
          <span
            className="pv-crumbs__seg"
            data-folder={i < parts.length - 1 ? "" : undefined}
            data-last={(node?.kind === "module" && i === parts.length - 1) || undefined}
            onContextMenu={(e) => {
              const file = i === parts.length - 1 ? (node?.kind === "module" ? node.id : node?.moduleId) : `dir:${parts.slice(0, i + 1).join("/")}`;
              if (file) openElementMenu(e, file);
            }}
          >
            {p}
          </span>
        </Fragment>
      ))}
      {node && node.kind !== "module" && Icon && (
        <>
          <span className="pv-crumbs__sep">›</span>
          <button type="button" className="pv-crumbs__seg" data-last="" onClick={() => showDetails(node.id)} onContextMenu={(e) => openElementMenu(e, node.id)} title="Show its details">
            <Icon size={12} aria-hidden />
            {displayName(node)}
          </button>
        </>
      )}
      <span className="pv-crumbs__gap" />
      {many ? <span className="pv-crumbs__note">{many} selected</span> : !node ? <span className="pv-crumbs__note">Nothing selected</span> : <span className="pv-crumbs__note">{related ? `${related} related` : "nothing related"}</span>}
      <OutlinePicker />
    </nav>
  );
}

/**
 * With changes on the diagram: Live preview's Outline picker (views/PreviewView.tsx), here for what a
 * changed element's tooltip shows. The changes stay marked either way (no "None": Bart, 2026-12-23).
 */
function OutlinePicker() {
  const has = useExplorer((s) => !!s.snapshot?.diff);
  const diff = useExplorer((s) => s.diffCode);
  if (!has) return null;
  return (
    <span className="pv-crumbs__pick">
      <Select
        label="Outline: what changed, and its diff in the tooltip"
        size="xs"
        width="170px"
        value={diff ? "diff" : "changed"}
        onValueChange={(v) => useExplorer.getState().setDiffCode(v === "diff")}
        options={[
          { value: "changed", label: "Outline: Changed" },
          { value: "diff", label: "Outline: Changed + diff" },
        ]}
      />
    </span>
  );
}

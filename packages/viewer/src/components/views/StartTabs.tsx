import type { GraphNode, Snapshot } from "@pervidere/schema";
import { ContextMenu, type MenuEntry } from "@pervidere/design-system";
import { type ReactNode, useState } from "react";
import { copySubmenu, groups, showInSubmenu } from "../menus/elementMenu.tsx";
import { CHANGE_LETTER, CHANGE_WORD, changeOf } from "../../lib/diff.ts";
import { displayName } from "../../lib/displayName.ts";
import { useExplorer } from "../../store.ts";
import { ViewStrip } from "./ViewStrip.tsx";

/** A start's tab label: `<Name />` for a component, a route's URL, an entry file by its path. */
function startLabel(el: GraphNode): string {
  if (el.kind === "component") return `<${displayName(el)} />`;
  if (el.kind === "module") return el.filePath.replace(/^src\//, "");
  return displayName(el);
}

/**
 * The starts opened in tabs (store `treePins`, per project; `treeTab` the one shown), shared by the
 * Render tree and the Call tree: All, then each tab (its letter when it changed; ✕ or a middle click
 * closes it). `allLabel` names the first tab; `tools` go on the right.
 */
export function StartTabs({ snapshot, pins, active, allLabel = "All", tools }: { snapshot: Snapshot; pins: string[]; active?: string; allLabel?: string; tools?: ReactNode }) {
  const diffOverlay = useExplorer((s) => s.diffOverlay);
  const [menu, setMenu] = useState<{ at: { x: number; y: number }; id: string }>();
  const unpin = (ids: string[]) => ids.forEach((x) => snapshot.rootDir && useExplorer.getState().unpinTreeStart(snapshot.rootDir, x));
  // the Code view's tab menu, for a start: closing, then Copy ▸ / Show in ▸
  const menuEntries = (id: string): MenuEntry[] =>
    groups(
      [
        { type: "item", value: "close", label: "Close", onSelect: () => unpin([id]) },
        { type: "item", value: "others", label: "Close others", disabled: pins.length < 2, onSelect: () => unpin(pins.filter((x) => x !== id)) },
        { type: "item", value: "all", label: "Close all", onSelect: () => unpin(pins) },
      ],
      [copySubmenu([id]), showInSubmenu(id)].filter((x): x is MenuEntry => !!x),
    );
  return (
    <ViewStrip label="Starts" tools={tools}>
        <button type="button" role="tab" aria-selected={!active} className="pv-rtree__tab" onClick={() => useExplorer.getState().setTreeTab(undefined)}>
          {allLabel}
        </button>
        {pins.map((id) => {
          const el = snapshot.nodes[id]!;
          const change = diffOverlay ? changeOf(snapshot, id) : undefined;
          const label = startLabel(el);
          const close = () => snapshot.rootDir && useExplorer.getState().unpinTreeStart(snapshot.rootDir, id);
          return (
            <span
              key={id}
              role="tab"
              aria-selected={active === id}
              className="pv-rtree__tab"
              data-change={change}
              onMouseDown={(e) => e.button === 1 && e.preventDefault()}
              onAuxClick={(e) => e.button === 1 && close()}
              onContextMenu={(e) => {
                e.preventDefault();
                setMenu({ at: { x: e.clientX, y: e.clientY }, id });
              }}
            >
              <button type="button" className="pv-rtree__tab-open" title={`${label} — middle click closes`} onClick={() => useExplorer.getState().setTreeTab(id)}>
                <span className="pv-rtree__tab-name">{label}</span>
                {change && (
                  <span className="pv-stack__change" data-change={change} title={`${CHANGE_WORD[change]} in this diff`}>
                    {CHANGE_LETTER[change]}
                  </span>
                )}
              </button>
              <button type="button" className="pv-rtree__tab-close" aria-label={`Close ${label}`} title="Close" onClick={close}>
                ✕
              </button>
            </span>
          );
        })}
      <ContextMenu at={menu?.at ?? null} onClose={() => setMenu(undefined)} entries={menu ? menuEntries(menu.id) : []} />
    </ViewStrip>
  );
}

import type { DragEvent } from "react";
import { create } from "zustand";
import { dropOnRail, endDrag, startDrag, useViewLayout, VIEW_DRAG_TYPE, viewInfo } from "../../lib/viewContainers.ts";
import { type RailDrop, railDropAt, type RailSpot, type Side, type ViewInfo } from "../../lib/viewLayout.ts";

/*
 * Dragging an icon along a rail, or to the other one (contract IDE-201): both rails take the drop, and a line
 * shows the spot. An icon carries `data-icon` and `data-rail-spot` (its group), read while the drag goes over.
 */

/** Where the line is now (`y` from the rail's top). */
export const useRailDrop = create<{ at?: { side: Side; y: number } }>(() => ({}));
const clear = () => useRailDrop.getState().at && useRailDrop.setState({ at: undefined });

function target(e: DragEvent<HTMLElement>): { to: RailDrop; y: number } | undefined {
  const id = useViewLayout.getState().dragging;
  if (!id) return undefined;
  const box = e.currentTarget.getBoundingClientRect();
  const spots = [...e.currentTarget.querySelectorAll<HTMLElement>("[data-rail-spot]")].map((el): RailSpot => {
    const r = el.getBoundingClientRect();
    return { id: el.dataset.icon!, group: el.dataset.railSpot as RailSpot["group"], top: r.top, bottom: r.bottom };
  });
  const to = railDropAt(e.clientY, spots, box, viewInfo(id)?.kind === "action");
  return { to, y: to.y - box.top };
}

/** Makes a rail take a dragged icon at the spot under the pointer. */
export function railDropProps(side: Side) {
  return {
    onDragOver: (e: DragEvent<HTMLElement>) => {
      if (!e.dataTransfer.types.includes(VIEW_DRAG_TYPE)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      const y = target(e)?.y;
      const at = useRailDrop.getState().at;
      if (y !== undefined && (at?.side !== side || at.y !== y)) useRailDrop.setState({ at: { side, y } });
    },
    onDragLeave: (e: DragEvent<HTMLElement>) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) clear();
    },
    onDrop: (e: DragEvent<HTMLElement>) => {
      if (!e.dataTransfer.types.includes(VIEW_DRAG_TYPE)) return;
      e.preventDefault();
      e.stopPropagation();
      const id = useViewLayout.getState().dragging;
      const at = target(e);
      clear();
      endDrag();
      if (id && at) dropOnRail(id, side, at.to);
    },
  };
}

/** Makes an icon draggable to any place and any spot. */
export const iconDragProps = (view: ViewInfo) => ({
  draggable: view.movable,
  onDragStart: (e: DragEvent) => {
    e.dataTransfer.setData(VIEW_DRAG_TYPE, view.id);
    e.dataTransfer.effectAllowed = "move";
    startDrag(view.id);
  },
  onDragEnd: () => {
    clear();
    endDrag();
  },
});

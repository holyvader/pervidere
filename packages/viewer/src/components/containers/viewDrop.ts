import type { DragEvent } from "react";
import { endDrag, moveViewTo, useViewLayout, VIEW_DRAG_TYPE } from "../../lib/viewContainers.ts";
import type { Place } from "../../lib/viewLayout.ts";

const carries = (e: DragEvent) => e.dataTransfer.types.includes(VIEW_DRAG_TYPE);

/** Makes an element a drop target for a dragged view (R5) → the place `c` (a container alone: its top place). */
export function viewDropProps(c: Place) {
  return {
    onDragOver: (e: DragEvent) => {
      if (!carries(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
    },
    onDrop: (e: DragEvent) => {
      if (!carries(e)) return;
      e.preventDefault();
      e.stopPropagation();
      const id = e.dataTransfer.getData(VIEW_DRAG_TYPE) || useViewLayout.getState().dragging;
      endDrag();
      if (id) moveViewTo(id, c);
    },
  };
}

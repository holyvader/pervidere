import { useEffect, useState } from "react";
import { endDrag, moveViewTo, placeOfView, useViewLayout, viewInfo } from "../../lib/viewContainers.ts";
import { viewDropProps } from "./viewDrop.ts";
import { type Place, PLACE_LABEL, atFoot, placesFor } from "../../lib/viewLayout.ts";
import { openMenu } from "../../lib/menuHost.ts";
import "./containers.css";

/*
 * Dragging a view to another container (R5): a view's tab, rail icon or activity item carries
 * VIEW_DRAG_TYPE; while it's dragged, <DropZones /> (mounted once in App) shows a target on the
 * workbench's edges, one for each place (the top and the bottom of each side panel, and the bottom panel), and the containers themselves take the drop too
 * (`viewDropProps`, viewDrop.ts).
 */

/** The targets while a view is dragged, five for a view, the side panels' four for an icon that isn't one (the one it's in is marked "here"). */
export function DropZones() {
  const dragging = useViewLayout((s) => s.dragging);
  const [over, setOver] = useState<Place>();
  useEffect(() => {
    if (!dragging) return;
    // a drag that ends outside any target (Esc, dropped elsewhere): the zones go
    const end = () => endDrag();
    window.addEventListener("dragend", end);
    window.addEventListener("drop", end);
    return () => {
      window.removeEventListener("dragend", end);
      window.removeEventListener("drop", end);
      setOver(undefined);
    };
  }, [dragging]);
  const view = dragging ? viewInfo(dragging) : undefined;
  // (read while a drag runs: the workbench doesn't move under it)
  const box = dragging ? document.querySelector("[data-workbench]")?.getBoundingClientRect() : undefined;
  if (!dragging || !box || !view) return null;
  const from = atFoot(useViewLayout.getState().layout, view) ? undefined : placeOfView(dragging);
  return (
    <div className="pv-dropzones" style={{ left: box.left, top: box.top, width: box.width, height: box.height }} aria-hidden>
      {placesFor(view).map((c) => (
        <div
          key={c}
          className={`pv-dropzone pv-dropzone--${c}`}
          data-dropzone={c}
          data-over={over === c || undefined}
          data-here={from === c || undefined}
          onDragEnter={() => setOver(c)}
          onDragLeave={() => setOver((o) => (o === c ? undefined : o))}
          onContextMenu={(e) => openMenu(e, [{ type: "item", value: "move", label: `Move ${view.title} to ${PLACE_LABEL[c].toLowerCase()}`, disabled: from === c, onSelect: () => moveViewTo(view.id, c) }])}
          {...viewDropProps(c)}
        >
          <span>{from === c ? `${view.title} is here` : `Move ${view.title} to ${PLACE_LABEL[c].toLowerCase()}`}</span>
        </div>
      ))}
    </div>
  );
}

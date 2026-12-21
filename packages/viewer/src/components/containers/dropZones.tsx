import { useEffect, useState } from "react";
import { endDrag, moveViewTo, useViewLayout, viewInfo, whereIs } from "../../lib/viewContainers.ts";
import { viewDropProps } from "./viewDrop.ts";
import { CONTAINER_LABEL, CONTAINERS, type ContainerId } from "../../lib/viewLayout.ts";
import { openMenu } from "../menus/menuHost.ts";
import "./containers.css";

/*
 * Dragging a view to another container (R5): a view's tab, rail icon or activity item carries
 * VIEW_DRAG_TYPE; while it's dragged, <DropZones /> (mounted once in App) shows a target on the
 * workbench's left, right and bottom edges, and the containers themselves take the drop too
 * (`viewDropProps`, viewDrop.ts).
 */

/** The three edge targets while a view is dragged (the one it's in is marked "here"). */
export function DropZones() {
  const dragging = useViewLayout((s) => s.dragging);
  const [over, setOver] = useState<ContainerId>();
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
  const from = whereIs(dragging);
  return (
    <div className="rae-dropzones" style={{ left: box.left, top: box.top, width: box.width, height: box.height }} aria-hidden>
      {CONTAINERS.map((c) => (
        <div
          key={c}
          className={`rae-dropzone rae-dropzone--${c}`}
          data-dropzone={c}
          data-over={over === c || undefined}
          data-here={from === c || undefined}
          onDragEnter={() => setOver(c)}
          onDragLeave={() => setOver((o) => (o === c ? undefined : o))}
          onContextMenu={(e) => openMenu(e, [{ type: "item", value: "move", label: `Move ${view.title} to the ${CONTAINER_LABEL[c].toLowerCase()}`, disabled: from === c, onSelect: () => moveViewTo(view.id, c) }])}
          {...viewDropProps(c)}
        >
          <span>{from === c ? `${view.title} is here` : `Move ${view.title} to the ${CONTAINER_LABEL[c].toLowerCase()}`}</span>
        </div>
      ))}
    </div>
  );
}

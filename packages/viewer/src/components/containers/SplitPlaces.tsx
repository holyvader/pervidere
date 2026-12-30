import { memo, type ReactNode, useRef } from "react";
import { openMenu } from "../../lib/menuHost.ts";
import { setSplitRatio, splitRatio, useViewLayout } from "../../lib/viewContainers.ts";
import { DEFAULT_RATIO, ratioAt, type Side } from "../../lib/viewLayout.ts";
import { viewDropProps } from "./viewDrop.ts";
import { sashMenu } from "./viewMenus.tsx";
import "./containers.css";

/**
 * A side panel that shows two views (contract IDE-110): the view of its top place over the view of its
 * bottom place, a sash between them (drag, arrows, double-click resets; the heights are kept per side).
 * Each half takes a dragged view into its place.
 */
export const SplitPlaces = memo(function SplitPlaces({ side, top, bottom }: { side: Side; top: ReactNode; bottom: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const ratio = useViewLayout((s) => (side === "left" ? s.layout.leftRatio : s.layout.ratio));
  return (
    <div className="pv-split" ref={box} data-split={side}>
      <div className="pv-split__half" style={{ flex: `${ratio} 1 0` }} data-half="top" {...viewDropProps(side)}>
        {top}
      </div>
      <div
        role="separator"
        aria-orientation="horizontal"
        aria-label="Resize the two views (double-click to reset)"
        aria-valuenow={Math.round(ratio * 100)}
        aria-valuemin={15}
        aria-valuemax={85}
        tabIndex={0}
        data-menu=""
        className="pv-split__sash"
        onPointerDown={(e) => {
          e.preventDefault();
          const el = e.currentTarget;
          el.setPointerCapture(e.pointerId);
          el.dataset.dragging = "";
          const move = (ev: PointerEvent) => {
            const r = box.current?.getBoundingClientRect();
            if (r) setSplitRatio(ratioAt(ev.clientY, r.top, r.height), false, side);
          };
          const up = () => {
            delete el.dataset.dragging;
            setSplitRatio(splitRatio(side), true, side);
            el.removeEventListener("pointermove", move);
            el.removeEventListener("pointerup", up);
            el.removeEventListener("pointercancel", up);
          };
          el.addEventListener("pointermove", move);
          el.addEventListener("pointerup", up);
          el.addEventListener("pointercancel", up);
        }}
        onDoubleClick={() => setSplitRatio(DEFAULT_RATIO, true, side)}
        onKeyDown={(e) => {
          if (e.key === "ArrowUp") setSplitRatio(ratio - 0.05, true, side);
          else if (e.key === "ArrowDown") setSplitRatio(ratio + 0.05, true, side);
          else return;
          e.preventDefault();
        }}
        onContextMenu={(e) => openMenu(e, () => sashMenu(side), "The two views")}
      />
      <div className="pv-split__half" style={{ flex: `${1 - ratio} 1 0` }} data-half="bottom" {...viewDropProps(`${side}-low`)}>
        {bottom}
      </div>
    </div>
  );
});

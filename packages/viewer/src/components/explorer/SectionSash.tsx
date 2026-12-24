import type { MenuEntry } from "@pervidere/design-system";
import { useState, type PointerEvent as ReactPointerEvent } from "react";
import { resetSectionSizes, resizeSections, setSectionSizes, useSectionSizes, weightsOf } from "../../lib/sectionSizes.ts";
import { openMenu } from "../../lib/menuHost.ts";

/** ↑ / ↓ on the sash move it this far. */
const STEP = 24;

/** The sash's right-click menu. */
export const sectionSashMenu = (reset: () => void): MenuEntry[] => [{ type: "item", value: "reset-heights", label: "Reset the heights", hint: "double-click", onSelect: reset }];

/** The side view's sections around a sash, as they're laid out now: the open ones, and which is the first below the edge. */
function measure(sash: HTMLElement) {
  const own = sash.closest<HTMLElement>(".pv-xsection")!;
  const all = [...own.parentElement!.querySelectorAll<HTMLElement>(":scope > .pv-xsection")];
  const open = all.filter((s) => s.dataset.open);
  const from = all.indexOf(own);
  const { sizes } = useSectionSizes.getState();
  return {
    all: all.map((s) => s.dataset.xsection!),
    ids: open.map((s) => s.dataset.xsection!),
    heights: open.map((s) => s.getBoundingClientRect().height),
    at: open.findIndex((s) => all.indexOf(s) >= from),
    min: Number.parseFloat(getComputedStyle(open[0]!).minHeight) || 0,
    total: open.reduce((sum, s) => sum + (sizes[s.dataset.xsection!] ?? Number(s.dataset.grow)), 0),
  };
}
type Measured = ReturnType<typeof measure>;

/** How much of the open sections' height is above the edge, in %. */
const shareAbove = ({ heights, at }: Pick<Measured, "heights" | "at">) => Math.round((heights.slice(0, at).reduce((a, b) => a + b, 0) / (heights.reduce((a, b) => a + b, 0) || 1)) * 100);

/**
 * A section's top edge: drag to share the height with the sections above, ↑ / ↓ from the keyboard,
 * double-click for the default heights. explorer.css shows it only where there's something to share.
 */
export function SectionSash({ title }: { title: string }) {
  const [now, setNow] = useState(50);
  const move = (m: Measured, delta: number, keep: boolean) => {
    const heights = resizeSections(m.heights, m.at, delta, m.min);
    const weights = weightsOf(heights, m.total);
    setSectionSizes(Object.fromEntries(m.ids.map((id, i) => [id, weights[i]!])), keep);
    setNow(shareAbove({ heights, at: m.at }));
  };
  const onPointerDown = (e: ReactPointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const el = e.currentTarget;
    const start = e.clientY;
    const m = measure(el);
    let moved = false;
    el.setPointerCapture(e.pointerId);
    el.dataset.dragging = "";
    const drag = (ev: PointerEvent) => {
      moved ||= ev.clientY !== start;
      if (moved) move(m, ev.clientY - start, false);
    };
    const up = () => {
      delete el.dataset.dragging;
      if (moved) setSectionSizes({});
      el.removeEventListener("pointermove", drag);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
    };
    el.addEventListener("pointermove", drag);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  };
  return (
    <div
      role="separator"
      aria-orientation="horizontal"
      aria-label={`Resize ${title} (double-click to reset)`}
      aria-valuenow={now}
      tabIndex={0}
      data-menu=""
      className="pv-xsection__sash"
      onFocus={(e) => setNow(shareAbove(measure(e.currentTarget)))}
      onPointerDown={onPointerDown}
      onDoubleClick={(e) => resetSectionSizes(measure(e.currentTarget).all)}
      onKeyDown={(e) => {
        if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
        e.preventDefault();
        move(measure(e.currentTarget), e.key === "ArrowUp" ? -STEP : STEP, true);
      }}
      onContextMenu={(e) => {
        const { all } = measure(e.currentTarget);
        openMenu(e, sectionSashMenu(() => resetSectionSizes(all)), "Section heights");
      }}
    />
  );
}

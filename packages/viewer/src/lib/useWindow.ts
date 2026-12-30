import { densityRow, TEXT_SIZES, useDensity, useTextSize } from "@pervidere/design-system";
import { type RefObject, useCallback, useEffect, useMemo, useState } from "react";

/*
 * A windowed list of fixed-height rows (the Git panel's log and branch tree): only the rows on
 * screen, ± an overscan, exist in the DOM; spacers above and below keep the scroll height. No library.
 */

export interface WindowRange {
  /** First and one-past-last row to render. */
  start: number;
  end: number;
  /** Spacer heights above and below. */
  top: number;
  bottom: number;
}

/** The rows to render for a scroll position (pure). */
export function visibleRange(scrollTop: number, viewport: number, rowH: number, count: number, overscan = 20): WindowRange {
  if (count <= 0 || rowH <= 0) return { start: 0, end: 0, top: 0, bottom: 0 };
  const first = Math.max(0, Math.floor(Math.max(0, scrollTop) / rowH) - overscan);
  const last = Math.min(count, Math.ceil((Math.max(0, scrollTop) + Math.max(0, viewport)) / rowH) + overscan);
  const start = Math.min(first, count);
  const end = Math.max(start, last);
  return { start, end, top: start * rowH, bottom: (count - end) * rowH };
}

/** The scrollTop that brings row `i` into view (centred when `center`), or undefined when it already is. */
export function scrollToRow(i: number, scrollTop: number, viewport: number, rowH: number, center = false): number | undefined {
  const y = i * rowH;
  if (center) return Math.max(0, y - viewport / 2 + rowH / 2);
  if (y < scrollTop) return y;
  if (y + rowH > scrollTop + viewport) return y + rowH - viewport;
  return undefined;
}

/** The window of `count` rows in the scrolling element `ref`; re-measured on scroll and resize. */
export function useWindow(ref: RefObject<HTMLElement | null>, count: number, rowH: number, overscan = 20): WindowRange & { scrollTop: number; viewport: number } {
  const [pos, setPos] = useState({ scrollTop: 0, viewport: 600 });
  const measure = useCallback(() => {
    const el = ref.current;
    if (el) setPos((p) => (p.scrollTop === el.scrollTop && p.viewport === el.clientHeight ? p : { scrollTop: el.scrollTop, viewport: el.clientHeight }));
  }, [ref]);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    measure();
    el.addEventListener("scroll", measure, { passive: true });
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => {
      el.removeEventListener("scroll", measure);
      ro.disconnect();
    };
  }, [ref, measure]);
  return { ...visibleRange(pos.scrollTop, pos.viewport, rowH, count, overscan), ...pos };
}

/** The height of a list's one-line row (`--pv-row-h`), for the density and text size chosen now. */
export function useRowHeight(): number {
  const density = useDensity();
  const size = useTextSize();
  return useMemo(() => densityRow(density, TEXT_SIZES.find((s) => s.value === size)?.scale), [density, size]);
}

/** The height of one row at the current text size: `base × --pv-text-scale`, read once per change. */
export function rowHeight(base: number): number {
  if (typeof document === "undefined") return base;
  const s = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--pv-text-scale")) || 1;
  return Math.round(base * s * 100) / 100;
}

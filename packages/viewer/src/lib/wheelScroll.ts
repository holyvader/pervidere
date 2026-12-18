import { type RefObject, useEffect } from "react";

/**
 * A plain vertical mouse wheel over a horizontal strip that overflows (the thread
 * tabs) scrolls it sideways (design §2 Overflow). Nothing else: a trackpad's sideways swipe and
 * Shift+wheel already scroll it, and a strip that fits, or is at its end, lets the page have the wheel.
 */
export function wheelToScrollX(el: HTMLElement, e: Pick<WheelEvent, "deltaX" | "deltaY" | "deltaMode" | "shiftKey" | "ctrlKey">): boolean {
  if (e.shiftKey || e.ctrlKey || Math.abs(e.deltaX) >= Math.abs(e.deltaY)) return false;
  const max = el.scrollWidth - el.clientWidth;
  if (max <= 0) return false;
  const delta = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? el.clientWidth : 1);
  const next = Math.max(0, Math.min(max, el.scrollLeft + delta));
  if (next === el.scrollLeft) return false;
  el.scrollLeft = next;
  return true;
}

/** Wires `wheelToScrollX` to a strip (a non-passive listener: the page doesn't also scroll). */
export function useWheelScrollX(ref: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const on = (e: WheelEvent) => wheelToScrollX(el, e) && e.preventDefault();
    el.addEventListener("wheel", on, { passive: false });
    return () => el.removeEventListener("wheel", on);
  });
}

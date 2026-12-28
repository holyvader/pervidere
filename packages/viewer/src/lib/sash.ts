import type { MenuEntry } from "@pervidere/design-system";

/** A sash's width, kept between `min` and `max` (and whole pixels). */
export function clampWidth(w: number, min: number, max: number): number {
  return Math.round(Math.min(Math.max(w, min), Math.max(min, max)));
}

/** A sash's ← / → step: 16 px, 64 with ⇧ (Home / End: the limits). */
export function sashKeyWidth(key: string, shift: boolean, w: number, min: number, max: number): number | undefined {
  const step = shift ? 64 : 16;
  if (key === "ArrowLeft") return clampWidth(w - step, min, max);
  if (key === "ArrowRight") return clampWidth(w + step, min, max);
  if (key === "Home") return min;
  if (key === "End") return clampWidth(max, min, max);
  return undefined;
}

/** The code diff dialog's tree sash, right-clicked (CM2): Reset width · Hide the project tree. */
export function treeSashMenu(width: number, defaultWidth: number, a: { reset: () => void; hide: () => void }): MenuEntry[] {
  return [
    { type: "item", value: "reset", label: "Reset width", hint: "double-click", disabled: width === defaultWidth, onSelect: a.reset },
    { type: "separator" },
    { type: "item", value: "hide", label: "Hide the project tree", onSelect: a.hide },
  ];
}

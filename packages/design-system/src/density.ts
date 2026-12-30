import { useSyncExternalStore } from "react";
import { getTextSize, TEXT_SIZES } from "./textSize.ts";

/**
 * How much air the interface has: the heights of bars, rows, fields and code lines, through CSS
 * variables on <html> (density.css). Text keeps its size: that is the Text size setting, which the
 * heights follow too. A list that works out its rows in JavaScript asks `densityRow`.
 */
export type Density = "comfortable" | "compact";
export const DENSITIES: { value: Density; label: string; row: number }[] = [
  { value: "comfortable", label: "Comfortable", row: 30 },
  { value: "compact", label: "Compact", row: 26 },
];
const DEFAULT: Density = "comfortable";
const KEY = "pervidere.density";
/** The heights are given at the default text size (Medium), as density.css has them. */
const AT_SCALE = 1.1;
const listeners = new Set<() => void>();
let current: Density = DEFAULT;

export const getDensity = () => current;

/** The height of a one-line row now, in px. */
export function densityRow(density: Density = current, textScale = TEXT_SIZES.find((s) => s.value === getTextSize())!.scale): number {
  return Math.round((DENSITIES.find((d) => d.value === density)!.row * textScale * 100) / AT_SCALE) / 100;
}

/** Sets the density, remembered across sessions. */
export function setDensity(density: Density) {
  current = DENSITIES.some((d) => d.value === density) ? density : DEFAULT;
  document.documentElement.dataset.density = current;
  localStorage.setItem(KEY, current);
  for (const l of listeners) l();
}

export function onDensity(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** The density, re-rendering when it changes. */
export const useDensity = () => useSyncExternalStore(onDensity, getDensity);

/** Applies the stored density (call once at startup, after the stored settings are loaded). */
export function applyStoredDensity() {
  setDensity((localStorage.getItem(KEY) as Density | null) ?? DEFAULT);
}

import { create } from "zustand";
import { readSetting, writeSetting } from "./settings.ts";

/*
 * How the sections of a side view (Explorer: files, Routes, Libraries; Changes: Changes, Compare) share
 * its height once a sash was dragged: each section's weight, by its id, in place of its default `grow`.
 * Weights rather than pixels, so the sections still fill the view when it or the window changes height.
 */

const KEY = "pervidere.sectionSizes";

const saved = (): Record<string, number> =>
  Object.fromEntries(Object.entries(readSetting<Record<string, number> | null>(KEY, null) ?? {}).filter(([, v]) => typeof v === "number" && Number.isFinite(v) && v > 0));

export const useSectionSizes = create<{ sizes: Record<string, number> }>(() => ({ sizes: saved() }));

/** Shows new weights; `keep` writes them to the settings too (a drag does once, at its end). */
export function setSectionSizes(sizes: Record<string, number>, keep = true) {
  const next = { ...useSectionSizes.getState().sizes, ...sizes };
  useSectionSizes.setState({ sizes: next });
  if (keep) writeSetting(KEY, next);
}

/** These sections back to their default share. */
export function resetSectionSizes(ids: readonly string[]) {
  const next = Object.fromEntries(Object.entries(useSectionSizes.getState().sizes).filter(([id]) => !ids.includes(id)));
  useSectionSizes.setState({ sizes: next });
  writeSetting(KEY, Object.keys(next).length ? next : undefined);
}

/** A weight as `flex-grow`: scaled up, since grows adding up to less than 1 would leave part of the view empty. */
export const sectionGrow = (weight: number) => weight * 1000;

/**
 * The heights after moving the edge above section `at` by `delta` px (down is positive). The side that
 * shrinks gives from the section nearest the edge first, then the next ones, none below `min`; the
 * section on the edge's other side takes it all.
 */
export function resizeSections(heights: readonly number[], at: number, delta: number, min: number): number[] {
  const out = [...heights];
  if (at <= 0 || at >= out.length) return out;
  const down = delta > 0;
  let left = Math.abs(delta);
  for (let i = down ? at : at - 1; left > 0 && i >= 0 && i < out.length; i += down ? 1 : -1) {
    const give = Math.min(left, Math.max(0, out[i]! - min));
    out[i]! -= give;
    left -= give;
  }
  out[down ? at - 1 : at]! += Math.abs(delta) - left;
  return out;
}

/** Heights as weights that add up to what the sections' weights did, so a closed one keeps its share for when it opens. */
export function weightsOf(heights: readonly number[], total: number): number[] {
  const sum = heights.reduce((a, b) => a + b, 0);
  return heights.map((h) => (sum ? (h / sum) * total : total / heights.length));
}

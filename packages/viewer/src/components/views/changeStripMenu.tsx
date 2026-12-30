import type { MenuEntry } from "@pervidere/design-system";
import { IconArrowDown, IconArrowUp } from "@pervidere/design-system/icons";
import { stepHunk } from "../../lib/quickDiff.ts";

/** What every change mark's right-click menu starts with: to this change, the one before, the one after. */
export function changeStepEntries(at: number, count: number, go: (at: number) => void): MenuEntry[] {
  return [
    { type: "item", value: "mark-show", label: "Show change", onSelect: () => go(at) },
    { type: "item", value: "mark-prev", label: "Previous change", icon: <IconArrowUp size={14} />, disabled: count < 2, onSelect: () => go(stepHunk(at, -1, count)) },
    { type: "item", value: "mark-next", label: "Next change", icon: <IconArrowDown size={14} />, disabled: count < 2, onSelect: () => go(stepHunk(at, 1, count)) },
  ];
}

/** A tree row's mark: the steps, then its element's own menu. */
export const rowMarkEntries = (steps: MenuEntry[], element: MenuEntry[]): MenuEntry[] => (element.length ? [...steps, { type: "separator" }, ...element] : steps);

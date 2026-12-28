import type { MenuEntry } from "@pervidere/design-system";
import { IconCoverage } from "@pervidere/design-system/icons";
import type { CoverageSnapshotInfo } from "@pervidere/schema/coverage";
import { ago, gitLabel } from "../../lib/coverage.ts";
import { baselines, chooseRunToCompare, compareShownWith } from "../../lib/coverageCompareOpen.ts";
import { I, later } from "../menus/menuParts.ts";

/*
 * Compare with ▸ (F18), the way in that the Coverage bar, the status item and the Coverage tab share.
 * Its own module so coverageMenus.tsx can hold it without importing the compare window's menus
 * (which import coverageMenus.tsx for "Run its tests with coverage").
 */

const item = (value: string, label: string, onSelect: () => void, extra: Partial<Extract<MenuEntry, { type: "item" }>> = {}): MenuEntry => ({ type: "item", value, label, onSelect, ...extra });

/** A run in a menu: `★ main · 12 min ago` / `all tests in shop · 2 min ago · main @ 20aaed3`. */
export function runWords(s: CoverageSnapshotInfo, now = Date.now()): string {
  return [s.pinned ? `★ ${s.pinned}` : s.scope.label, ago(s.at, now), gitLabel(s)].filter(Boolean).join(" · ");
}

/**
 * Compare with ▸ (the Coverage bar's Compare ▾ and menu, the Coverage tab, the status item): Previous
 * run · Before Claude's changes (only while a session diff is shown) · each kept run · Choose a run….
 */
export function compareWithEntries(): MenuEntry[] {
  const b = baselines();
  const off = !b.head;
  return [
    item("cmp:previous", "Previous run", () => b.previous && compareShownWith(b.previous), { disabled: off || !b.previous, ...(b.previous ? { hint: ago(b.previous.at) } : {}) }),
    ...(b.claudeShown ? [item("cmp:claude", b.beforeClaude ? "Before the assistant's changes" : "Before the assistant's changes (no run from before)", () => b.beforeClaude && compareShownWith(b.beforeClaude), { disabled: off || !b.beforeClaude })] : []),
    ...b.kept.map((k) => item(`cmp:kept:${k.id}`, `★ ${k.pinned}`, () => compareShownWith(k), { hint: ago(k.at) })),
    { type: "separator" as const },
    item("cmp:choose", "Choose a run…", later(chooseRunToCompare), { disabled: off || !b.others.length }),
  ];
}
export function compareWithSubmenu(label = "Compare with"): MenuEntry {
  return { type: "submenu", value: "compare", label, icon: <IconCoverage size={I} />, entries: compareWithEntries() };
}

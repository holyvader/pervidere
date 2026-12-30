import type { MenuEntry } from "@pervidere/design-system";
import { IconBack, IconCallees, IconCallers, IconCollapseAll, IconExpandAll, IconFilter } from "@pervidere/design-system/icons";
import { createElement, type ReactNode } from "react";
import { noViewWhy } from "./fileViews.ts";
import { MOD, VIEWS } from "./views.tsx";
import type { FileCan, FileView, PanelId } from "./viewModel.ts";

/* The menus of the editor's file views (components/views/FileViewSwitch.tsx, CodeView's notice). */

export const FILE_VIEW_ORDER: FileView[] = ["code", "tree", "calls"];
export const viewOf = (v: string) => VIEWS.find((x) => x.value === v)!;
export const keyOf = (v: string) => `${MOD}${VIEWS.findIndex((x) => x.value === v) + 1}`;

/**
 * The switch's right-click menu: the three views of the file (the one shown ticked, a view the file
 * lacks disabled with why), then the right panels. Pure, for the unit test.
 */
export function fileViewMenuEntries(o: { file?: string; shown: FileView; can: FileCan; onView: (v: FileView) => void; panels: Record<PanelId, boolean>; onPanel: (p: PanelId) => void; onAppRoot?: () => void }): MenuEntry[] {
  const views: MenuEntry[] = FILE_VIEW_ORDER.map((v) => ({
    type: "item",
    value: v,
    label: v === o.shown ? `${viewOf(v).label} ✓` : viewOf(v).label,
    icon: viewOf(v).icon,
    hint: keyOf(v),
    disabled: v !== "code" && (!o.file || !o.can[v]),
    onSelect: () => o.onView(v),
  }));
  const panels: MenuEntry[] = (["diagram", "preview"] as PanelId[]).map((p) => ({
    type: "item",
    value: `panel:${p}`,
    label: `${o.panels[p] ? "Hide" : "Show"} ${viewOf(p).label}`,
    icon: viewOf(p).icon,
    hint: keyOf(p),
    onSelect: () => o.onPanel(p),
  }));
  const root: MenuEntry[] = o.onAppRoot ? [{ type: "item", value: "app-root", label: "Open App Root in the Render Tree", onSelect: o.onAppRoot }] : [];
  return [...views, ...root, { type: "separator" }, ...panels];
}

/** The Call tree's two directions, on its switch and in its menu. */
export const DIRECTIONS: { value: "callees" | "callers"; label: string; icon: ReactNode; hint: (rendered: boolean) => string }[] = [
  { value: "callees", label: "Callees", icon: createElement(IconCallees, { size: 14 }), hint: () => "what it calls, down to its API calls" },
  { value: "callers", label: "Callers", icon: createElement(IconCallers, { size: 14 }), hint: (rendered) => (rendered ? "who renders it" : "who calls it, so what a change to it reaches") },
];

/** The right-click menu of the Call tree's switch (and of the way back to the file, `back`, when the tree starts elsewhere): both directions (the one shown ticked), then the tree's folds. Pure, for the unit test. */
export function callToolsMenuEntries(o: { back?: { file: string; go: () => void }; dir: "callees" | "callers"; byRender?: boolean; onDirection?: (d: "callees" | "callers") => void; onExpand: () => void; onCollapse: () => void; onFilter: () => void }): MenuEntry[] {
  const directions: MenuEntry[] = DIRECTIONS.map((d) => ({ type: "item", value: d.value, label: d.value === o.dir ? `${d.label} ✓` : d.label, icon: d.icon, disabled: !o.onDirection, onSelect: () => o.onDirection?.(d.value) }));
  const folds: MenuEntry[] = [
    { type: "item", value: "expand-all", label: "Expand all", icon: createElement(IconExpandAll, { size: 14 }), disabled: o.dir !== "callees", onSelect: o.onExpand },
    { type: "item", value: "collapse-all", label: "Collapse all", icon: createElement(IconCollapseAll, { size: 14 }), disabled: o.dir !== "callees", onSelect: o.onCollapse },
    { type: "separator" },
    { type: "item", value: "filter", label: "Filter…", icon: createElement(IconFilter, { size: 14 }), onSelect: o.onFilter },
  ];
  const back: MenuEntry[] = o.back ? [{ type: "item", value: "back", label: `Back to ${o.back.file.split("/").pop()}`, icon: createElement(IconBack, { size: 14 }), onSelect: o.back.go }, { type: "separator" }] : [];
  return [...back, ...directions, { type: "separator" }, ...folds];
}

/** The "no render tree here" notice's right-click menu: its button, then Copy. Exported for the unit test. */
export function fileNoticeMenuEntries(view: "tree" | "calls", file: string, stayOnCode: () => void): MenuEntry[] {
  return [
    { type: "item", value: "stay", label: "Stay on Code", onSelect: stayOnCode },
    { type: "separator" },
    { type: "item", value: "copy", label: "Copy message", onSelect: () => void navigator.clipboard?.writeText(noViewWhy(view, file)) },
  ];
}


/**
 * A right panel's menu (its title in the strip, the dock's edge): hide it, show or hide the other
 * one, put the dock back to its width. Pure, for the unit test.
 */
export function panelMenuEntries(o: { id: PanelId; panels: Record<PanelId, boolean>; onPanel: (p: PanelId) => void; onResetWidth: () => void; max?: boolean; onMax?: (on: boolean) => void }): MenuEntry[] {
  const other: PanelId = o.id === "diagram" ? "preview" : "diagram";
  return [
    { type: "item", value: `hide:${o.id}`, label: `Hide ${viewOf(o.id).label}`, icon: viewOf(o.id).icon, hint: keyOf(o.id), onSelect: () => o.onPanel(o.id) },
    { type: "item", value: `panel:${other}`, label: `${o.panels[other] ? "Hide" : "Show"} ${viewOf(other).label}`, icon: viewOf(other).icon, hint: keyOf(other), onSelect: () => o.onPanel(other) },
    { type: "separator" },
    ...(o.onMax ? [{ type: "item" as const, value: "maximize", label: o.max ? "Restore the Editor Beside" : "Maximize", onSelect: () => o.onMax!(!o.max) }] : []),
    { type: "item", value: "reset-width", label: "Reset the Panel Width", onSelect: o.onResetWidth },
  ];
}

/**
 * The Live preview's address bar row, right-clicked on its empty space (L2: the panel's own strip is
 * gone, so its menu lives here): the page's moves, then the panel's menu (`panel`, panelMenuEntries).
 */
export function previewBarEntries(o: { connected: boolean; go: (by: -1 | 1) => void; reload: () => void; panel: MenuEntry[] }): MenuEntry[] {
  return [
    { type: "item", value: "back", label: "Back", disabled: !o.connected, onSelect: () => o.go(-1) },
    { type: "item", value: "forward", label: "Forward", disabled: !o.connected, onSelect: () => o.go(1) },
    { type: "item", value: "reload", label: "Reload", disabled: !o.connected, onSelect: o.reload },
    ...(o.panel.length ? [{ type: "separator" as const }, ...o.panel] : []),
  ];
}

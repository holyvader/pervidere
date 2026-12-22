import type { MenuEntry } from "@pervidere/design-system";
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

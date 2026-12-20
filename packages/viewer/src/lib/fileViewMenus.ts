import type { MenuEntry } from "@rae/design-system";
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


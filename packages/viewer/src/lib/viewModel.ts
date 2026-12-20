/*
 * The editor area's model (design: per-file views and side panels, 2026-12-20).
 *
 * Tabs are files. Each editor group (the Code view's left / right group, lib/codeEditor.ts) shows its
 * file in one of three views (`FileView`): Code, Render tree or Call tree; the group remembers the
 * last one picked, so another tab or another file from the project tree shows in the same view.
 * The Diagram and the Live preview are panels on the right (`Panels`), opened from the tab strip,
 * independent of the tabs.
 *
 * Pure helpers here (no store import): the store and the readers use them.
 */

/** A view of the open file. */
export type FileView = "code" | "tree" | "calls";
export const FILE_VIEWS: readonly FileView[] = ["code", "tree", "calls"];
export const isFileView = (v: unknown): v is FileView => v === "code" || v === "tree" || v === "calls";

export type GroupSide = "left" | "right";
/** Each editor group's remembered view. */
export type GroupViews = Record<GroupSide, FileView>;

/** The panels docked on the right, each open or not. */
export type PanelId = "diagram" | "preview";
export type Panels = Record<PanelId, boolean>;
export const PANEL_IDS: readonly PanelId[] = ["diagram", "preview"];
export const NO_PANELS: Panels = { diagram: false, preview: false };

/** The right dock's width (px) and its bounds. */
export const PANEL_WIDTH = 440;
export const PANEL_MIN = 320;
export const PANEL_MAX = 1200;
export const clampPanelWidth = (w: number) => Math.round(Math.min(PANEL_MAX, Math.max(PANEL_MIN, Number.isFinite(w) ? w : PANEL_WIDTH)));

/** Settings written before this model: the one main view and the view beside it. */
export interface LegacyViews {
  viewMode?: unknown;
  beside?: unknown;
}

/**
 * The old settings (`rae.viewMode`, `rae.beside`) read as the new model, once: a file view stays the
 * left group's view; the Diagram or the Live preview as the main view becomes its panel (the group
 * shows Code); the Live preview beside becomes its panel too (Code beside is the group itself).
 */
export function migrateViews(old: LegacyViews): { groupViews: GroupViews; panels: Panels } {
  const mode = old.viewMode === "stack" ? "calls" : old.viewMode;
  const left: FileView = isFileView(mode) ? mode : "code";
  const panels: Panels = {
    // (nothing stored, or a view no longer offered, read as the diagram: it was the default)
    diagram: !isFileView(mode) && mode !== "preview",
    preview: mode === "preview" || old.beside === "preview",
  };
  return { groupViews: { left, right: left }, panels };
}

/** Reads stored group views, falling back per side. */
export function readGroupViews(v: unknown, fallback: GroupViews): GroupViews {
  const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  return { left: isFileView(o.left) ? o.left : fallback.left, right: isFileView(o.right) ? o.right : fallback.right };
}

/** Reads stored panels, falling back per panel. */
export function readPanels(v: unknown, fallback: Panels): Panels {
  const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  return { diagram: typeof o.diagram === "boolean" ? o.diagram : fallback.diagram, preview: typeof o.preview === "boolean" ? o.preview : fallback.preview };
}

/** What a file can show besides Code: a render tree needs a component or route declared in it, a call tree something that calls. */
export interface FileCan {
  tree: boolean;
  calls: boolean;
}

/**
 * The view a group actually shows for a file: the remembered one when the file has it, else Code
 * (the remembered view is kept and comes back on the next file that has it).
 */
export function effectiveView(remembered: FileView, can: FileCan | undefined): FileView {
  if (remembered === "code" || !can) return "code";
  return can[remembered] ? remembered : "code";
}

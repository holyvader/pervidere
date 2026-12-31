import type { MenuEntry } from "@pervidere/design-system";
import { IconCommit, IconFit, IconMinimap, IconMinus, IconPlus, IconPush } from "@pervidere/design-system/icons";
import { pathCopySubmenu, revealEntries } from "./fileMenu.tsx";
import { groups, later } from "./menuParts.ts";

/* The menus, and the words of the buttons, of Changes, the Diagram's zoom box, the Live preview's Outline and Details' path. */

/** What Commit's arrow opens (the dialog once the menu is gone: its focus going back would close it), and a right-click on the line of buttons has too. */
export const commitEntries = (word: string, commit: (push?: boolean) => void): MenuEntry[] => [
  { type: "item", value: "commit", label: `${word}…`, icon: <IconCommit size={14} />, onSelect: later(() => commit()) },
  { type: "item", value: "commit-push", label: `${word} and push…`, icon: <IconPush size={14} />, onSelect: later(() => commit(true)) },
];

export const plural = (n: number) => `${n} ${n === 1 ? "file" : "files"}`;

/** The one Revert button's words, for `ticked` of `all` files. */
export const revertWords = (ticked: number, all: number) =>
  ticked && ticked < all
    ? { some: true, label: `Revert ${plural(ticked)}`, title: "Put the ticked files back as committed (new ones deleted; one backup commit is kept)" }
    : { some: false, label: "Revert all", title: "Put every listed file back as committed (new ones deleted; one backup commit is kept)" };

/** What the zoom box's right-click has: its buttons, with their words. */
export const zoomMenu = (o: { zoom: (by: 1 | -1) => void; reset: () => void; fit: () => void; minimap?: boolean; /** Where there is one. */ setMinimap?: (on: boolean) => void }): MenuEntry[] => [
  { type: "item", value: "zoom-in", label: "Zoom in", icon: <IconPlus size={14} />, onSelect: () => o.zoom(1) },
  { type: "item", value: "zoom-out", label: "Zoom out", icon: <IconMinus size={14} />, onSelect: () => o.zoom(-1) },
  { type: "item", value: "zoom-100", label: "Zoom to 100%", onSelect: o.reset },
  { type: "item", value: "fit", label: "Fit everything", icon: <IconFit size={14} />, onSelect: o.fit },
  ...(o.setMinimap ? [{ type: "separator" as const }, { type: "item" as const, value: "minimap", label: o.minimap ? "Hide the minimap" : "Show the minimap", icon: <IconMinimap size={14} />, onSelect: () => o.setMinimap!(!o.minimap) }] : []),
];

export type Outline = "changed" | "all" | "none";
/** Which components the page names (their outline and label). */
export const OUTLINES: { value: Outline; label: string }[] = [
  { value: "changed", label: "Changed components" },
  { value: "all", label: "All components" },
  { value: "none", label: "None" },
];
/** What Outline ▾ opens, the one in use ticked. */
export const outlineMenu = (now: Outline, set: (o: Outline) => void): MenuEntry[] => OUTLINES.map((o) => ({ type: "item", value: `outline:${o.value}`, label: o.value === now ? `${o.label} ✓` : o.label, onSelect: () => set(o.value) }));

/** The path's file, right-clicked. */
export const pathFileMenu = (path: string, line?: number, details?: () => void): MenuEntry[] =>
  groups(details ? [{ type: "item", value: "file-details", label: "Show the file's details", onSelect: details }] : [], [pathCopySubmenu(path, { line }), ...revealEntries(path)]);

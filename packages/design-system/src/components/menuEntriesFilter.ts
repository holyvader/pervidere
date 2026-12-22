import type { MenuEntry } from "./ContextMenu.tsx";

/*
 * The app's last word on every right-click menu's entries, as it opens (the viewer: an entry that asks
 * an assistant names the one in use, and isn't there while every assistant is off).
 */
let filter: (entries: MenuEntry[]) => MenuEntry[] = (e) => e;

export function setMenuEntriesFilter(f: (entries: MenuEntry[]) => MenuEntry[]) {
  filter = f;
}
export const filterMenuEntries = (entries: MenuEntry[]) => filter(entries);

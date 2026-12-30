import type { PanelEntry } from "@pervidere/schema/panels";
import { create } from "zustand";
import { readSetting, writeSetting } from "./settings.ts";

/*
 * What this computer remembers about a project's shared panels (contract IDE-195): which of them you
 * chose to show in the side bar, what each file held when you last looked, and whether the project's
 * notice was given. A panel that came with the project (a clone, a pull) is listed until you show it;
 * one you made, shared or pasted here is shown at once. Kept per project folder:
 * `pervidere.panelsShown` = { [root]: names }, `pervidere.panelsSeen` = { [root]: { [name]: digest } },
 * `pervidere.panelsTold` = roots.
 */
const SHOWN = "pervidere.panelsShown";
const SEEN = "pervidere.panelsSeen";
const TOLD = "pervidere.panelsTold";
type Shown = Record<string, string[]>;
type Seen = Record<string, Record<string, string>>;

/** Counts the changes, so views read again. */
export const usePanelPlaces = create<{ n: number }>(() => ({ n: 0 }));
const touched = () => usePanelPlaces.setState((s) => ({ n: s.n + 1 }));
const obj = <T,>(key: string): Record<string, T> => {
  const v = readSetting<unknown>(key, {});
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, T>) : {};
};
const shownOf = (root: string): string[] => {
  const v = obj<unknown>(SHOWN)[root];
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
};
const seenOf = (root: string): Record<string, string> => {
  const v = obj<unknown>(SEEN)[root];
  return v && typeof v === "object" ? (v as Record<string, string>) : {};
};

/** Whether a panel has a place in the side bar: yours always, the project's once you showed it. */
export const isShown = (root: string | undefined, e: Pick<PanelEntry, "scope" | "name">): boolean => e.scope === "user" || (!!root && shownOf(root).includes(e.name));

export type PanelMark = "new" | "changed" | undefined;
/** A project's panel you haven't looked at since its file came or changed. */
export function markOf(root: string | undefined, e: Pick<PanelEntry, "scope" | "name" | "digest">): PanelMark {
  if (!root || e.scope !== "project" || !e.digest) return undefined;
  const was = seenOf(root)[e.name];
  return was === undefined ? "new" : was !== e.digest ? "changed" : undefined;
}

/** You looked at these panels as they are now. */
export function markSeen(root: string, entries: readonly Pick<PanelEntry, "scope" | "name" | "digest">[]) {
  const mine = entries.filter((e) => e.scope === "project" && e.digest);
  if (!mine.length) return;
  const all = obj<Record<string, string>>(SEEN) as Seen;
  writeSetting(SEEN, { ...all, [root]: { ...seenOf(root), ...Object.fromEntries(mine.map((e) => [e.name, e.digest!])) } });
  touched();
}

/** Gives a project's panels their place in the side bar, or takes it away. */
export function setShown(root: string, names: readonly string[], on: boolean) {
  const now = shownOf(root);
  const next = on ? [...new Set([...now, ...names])] : now.filter((n) => !names.includes(n));
  writeSetting(SHOWN, { ...(obj<string[]>(SHOWN) as Shown), [root]: next });
  touched();
}

/** Forgets a panel that is gone or renamed away. */
export function forgetPanel(root: string, name: string) {
  setShown(root, [name], false);
  const { [name]: _gone, ...rest } = seenOf(root);
  writeSetting(SEEN, { ...(obj<Record<string, string>>(SEEN) as Seen), [root]: rest });
}

/** The project's panels that wait to be shown, when its notice wasn't given yet; it is given once. */
export function toTell(root: string, list: readonly PanelEntry[]): PanelEntry[] {
  const told = readSetting<unknown>(TOLD, []);
  const roots = Array.isArray(told) ? told.filter((x): x is string => typeof x === "string") : [];
  if (roots.includes(root)) return [];
  const waiting = list.filter((e) => e.scope === "project" && "panel" in e && !isShown(root, e));
  if (waiting.length) writeSetting(TOLD, [...roots, root].slice(-200));
  return waiting;
}

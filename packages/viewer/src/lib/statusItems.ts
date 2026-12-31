import { create } from "zustand";
import type { Shortcut } from "@pervidere/design-system";
import type { ReactNode } from "react";
import { readSetting, writeSetting } from "./settings.ts";

/*
 * What the status bar shows (contract LOOK-R33): right-click it, or Settings' twin of that menu, to
 * tick its items. Only what the person changed is kept, so an item added later shows as it was meant to.
 */
export const STATUS_ITEMS = [
  { id: "scripts", label: "Scripts", on: true },
  { id: "problems", label: "Problems", on: true },
  { id: "tests", label: "Tests", on: true },
  { id: "contracts", label: "Contracts", on: true },
  { id: "assistants", label: "Assistants", on: true },
  { id: "notifications", label: "Notifications", on: true },
  { id: "line", label: "Line and column", on: true },
  { id: "language", label: "Language", on: true },
  { id: "format", label: "Line endings and spaces", on: false },
] as const;
export type StatusItemId = (typeof STATUS_ITEMS)[number]["id"];

const KEY = "pervidere.statusBar";
type Kept = Partial<Record<StatusItemId, boolean>>;
export const useStatusItems = create<{ kept: Kept }>(() => ({ kept: readSetting<Kept>(KEY, {}) }));

const shown = (kept: Kept, id: StatusItemId): boolean => kept[id] ?? STATUS_ITEMS.find((i) => i.id === id)!.on;
export const statusItemShown = (id: StatusItemId): boolean => shown(useStatusItems.getState().kept, id);
export const useStatusItem = (id: StatusItemId): boolean => useStatusItems((s) => shown(s.kept, id));

export function toggleStatusItem(id: StatusItemId): void {
  const { kept } = useStatusItems.getState();
  const next = { ...kept, [id]: !shown(kept, id) };
  useStatusItems.setState({ kept: next });
  writeSetting(KEY, next);
}

/** "3 problems", "1 test failed": what is wrong, in words. */
export const problemWords = (errors: number, warnings: number): string => `${errors + warnings} ${errors + warnings === 1 ? "problem" : "problems"}`;
export const failedWords = (n: number): string => `${n} ${n === 1 ? "test" : "tests"} failed`;
export const brokenWords = (n: number): string => `${n} ${n === 1 ? "contract" : "contracts"} broken`;

/** The keys of the parts of the window on screen, for Help: Keys for This View. */
export interface ViewKeysPart {
  /** The part of the window they are for. */
  area: "editor" | "diagram" | "preview";
  title: string;
  shortcuts: Shortcut[];
  note?: ReactNode;
}
export const useViewKeys = create<{ parts: ViewKeysPart[]; open: boolean }>(() => ({ parts: [], open: false }));
export const openViewKeys = () => useViewKeys.setState({ open: true });
/** The part worked in, else the first on screen. */
export const keysFor = (parts: ViewKeysPart[], area: string | undefined): ViewKeysPart | undefined => parts.find((p) => p.area === area) ?? parts[0];

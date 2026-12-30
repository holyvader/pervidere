import { create } from "zustand";
import { readSetting, writeSetting } from "./settings.ts";

/**
 * "Show what's inside files" (Settings › Project), per project, on at first: off, a file in the Files tree,
 * in Changes and in the changes dialogs has no arrow and nothing under it. Kept as
 * `pervidere.insideFiles` = { [root]: false }.
 */
const KEY = "pervidere.insideFiles";

const read = (): Record<string, false> => Object.fromEntries(Object.entries(readSetting<Record<string, unknown> | null>(KEY, {}) ?? {}).flatMap(([root, v]) => (v === false ? [[root, false as const]] : [])));
const useStore = create<{ off: Record<string, false> }>(() => ({ off: read() }));

export const useInsideFiles = (root: string | undefined) => useStore((s) => !root || s.off[root] !== false);
export const insideFiles = (root: string | undefined) => !root || useStore.getState().off[root] !== false;
export function setInsideFiles(root: string, on: boolean) {
  const { [root]: _was, ...off } = useStore.getState().off;
  if (!on) off[root] = false;
  useStore.setState({ off });
  writeSetting(KEY, Object.keys(off).length ? off : undefined);
}

import { create } from "zustand";
import { readSetting, writeSetting } from "./settings.ts";

/**
 * "Group by shared name" in the Files tree (graph/nameGroups.ts), per project: whether it's on (off at
 * first), and the groups shown ungrouped (`except`, by key). Kept as `pervidere.nameGroups` = { [root]: … }.
 */
export interface NameGroups {
  on: boolean;
  except: readonly string[];
}
const KEY = "pervidere.nameGroups";
const OFF: NameGroups = { on: false, except: [] };

function read(): Record<string, NameGroups> {
  const all = readSetting<unknown>(KEY, {});
  const out: Record<string, NameGroups> = {};
  for (const [root, v] of Object.entries((all ?? {}) as Record<string, Partial<NameGroups> | null>))
    out[root] = { on: v?.on === true, except: Array.isArray(v?.except) ? v.except.filter((k) => typeof k === "string") : [] };
  return out;
}

const useStore = create<{ byRoot: Record<string, NameGroups> }>(() => ({ byRoot: read() }));

const of = (byRoot: Record<string, NameGroups>, root: string | undefined) => (root ? byRoot[root] : undefined) ?? OFF;
export const useNameGroups = (root: string | undefined) => useStore((s) => of(s.byRoot, root));
export const nameGroups = (root: string | undefined) => of(useStore.getState().byRoot, root);

function save(root: string, v: NameGroups) {
  const byRoot = { ...useStore.getState().byRoot, [root]: v };
  if (!v.on && !v.except.length) delete byRoot[root];
  useStore.setState({ byRoot });
  writeSetting(KEY, Object.keys(byRoot).length ? byRoot : undefined);
}

export const setNameGroups = (root: string, on: boolean) => save(root, { ...nameGroups(root), on });
/** Shows a group's rows with their whole names, in their folder. */
export const ungroup = (root: string, key: string) => save(root, { ...nameGroups(root), except: [...new Set([...nameGroups(root).except, key])] });
export const groupAllAgain = (root: string) => save(root, { on: true, except: [] });

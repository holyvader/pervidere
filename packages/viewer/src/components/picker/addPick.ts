import type { NodeKind, Snapshot } from "@pervidere/schema";
import { isFolder } from "../../graph/drawn.ts";
import { withFiles } from "../../lib/diff.ts";
import type { TickState } from "./ElementTree.tsx";

/*
 * What Add elements (AddElements.tsx) has ticked: element ids, plus a folder's own `dir:` key when the
 * folder itself was ticked (it's added as a frame then, as when it's dragged from the Project tree).
 * Nothing is on the diagram until Add.
 */

/** A row's tick: every element it stands for picked (or drawn already), some, or none. */
export function tickState(ids: readonly string[], picked: ReadonlySet<string>, drawn: ReadonlySet<string>): TickState {
  let on = 0;
  for (const id of ids) if (picked.has(id) || drawn.has(id)) on++;
  return ids.length && on === ids.length ? "on" : on ? "partial" : "off";
}

/**
 * A row ticked or unticked: everything it stands for goes in, or out when it's all in already.
 * `folder`: its `dir:` key, when the row is a folder shown whole (no filter narrowing it).
 */
export function toggleRow(picked: ReadonlySet<string>, ids: readonly string[], drawn: ReadonlySet<string>, folder?: string): Set<string> {
  const next = new Set(picked);
  const own = ids.filter((id) => !drawn.has(id));
  const all = own.every((id) => next.has(id));
  for (const id of own) if (all) next.delete(id);
  else next.add(id);
  if (folder) {
    if (all) next.delete(folder);
    else next.add(folder);
  }
  return next;
}

/**
 * What Add puts on the diagram: the picked elements not drawn yet, each declaration with its file
 * (`addWithFile`, the setting), and a ticked folder's frame while everything in it is still picked.
 */
export function toAdd(s: Snapshot, picked: ReadonlySet<string>, drawn: ReadonlySet<string>, addWithFile: boolean, insideOf: (dir: string) => readonly string[]): string[] {
  const ids = [...picked].filter((id) => !isFolder(id) && s.nodes[id]);
  const folders = [...picked].filter((id) => isFolder(id) && insideOf(id).every((x) => picked.has(x) || drawn.has(x)));
  return [...new Set([...folders, ...(addWithFile ? withFiles(s, ids) : ids)])].filter((id) => !drawn.has(id));
}

const NAMES: Partial<Record<NodeKind, [string, string]>> = {
  module: ["file", "files"],
  component: ["component", "components"],
  hook: ["hook", "hooks"],
  function: ["function", "functions"],
  serverAction: ["server action", "server actions"],
  type: ["type", "types"],
  route: ["route", "routes"],
  external: ["library", "libraries"],
};

/** "2 files, 2 components": what's picked, by kind. */
export function pickedWords(s: Snapshot, ids: readonly string[]): string {
  const count = new Map<string, number>();
  const add = (k: string) => count.set(k, (count.get(k) ?? 0) + 1);
  for (const id of ids) add(isFolder(id) ? "folder" : (s.nodes[id]?.kind ?? "module"));
  const words = (k: string, n: number) => {
    const [one, many] = k === "folder" ? ["folder", "folders"] : (NAMES[k as NodeKind] ?? ["element", "elements"]);
    return `${n} ${n === 1 ? one : many}`;
  };
  return ["folder", ...Object.keys(NAMES)].filter((k) => count.has(k)).map((k) => words(k, count.get(k)!)).join(", ");
}

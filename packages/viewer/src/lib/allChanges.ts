import type { GitStatusFile, GraphNode, Snapshot } from "@rae/schema";
import type { StackNode } from "../graph/renderStack.ts";
import type { ChangedElement, RemovedDeclaration } from "./changedElements.ts";

/*
 * Show all changes (components/git/ChangesModal.tsx): what the window is looking at, its own Back /
 * Forward through it, the order "next change" walks, and the render tree's shared layouts. Pure.
 */

export type ChangesViewKind = "diagram" | "render" | "calls" | "code" | "preview";

/** What the window is about: every change, one file, one declaration, or one the change removed. */
export type ChangesScope = { kind: "all" } | { kind: "file"; path: string } | { kind: "el"; id: string; path: string } | { kind: "gone"; path: string; name: string; line: number };

/** A place in the window's history: what's picked and the view it's seen in. */
export interface ChangesPlace {
  scope: ChangesScope;
  view: ChangesViewKind;
}

export interface ChangesHistory {
  stack: ChangesPlace[];
  i: number;
}

/** Most places kept (the oldest drop off). */
export const HISTORY_MAX = 100;

export function sameScope(a: ChangesScope, b: ChangesScope): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "all") return true;
  if (a.kind === "file") return a.path === (b as typeof a).path;
  if (a.kind === "el") return a.id === (b as typeof a).id;
  return a.path === (b as typeof a).path && a.name === (b as typeof a).name;
}

const samePlace = (a: ChangesPlace, b: ChangesPlace) => a.view === b.view && sameScope(a.scope, b.scope);

/** Goes to a place: a new entry after the current one (dropping what Forward had), none for the same place. */
export function pushPlace(h: ChangesHistory, p: ChangesPlace): ChangesHistory {
  if (samePlace(h.stack[h.i]!, p)) return h;
  const stack = [...h.stack.slice(0, h.i + 1), p].slice(-HISTORY_MAX);
  return { stack, i: stack.length - 1 };
}

export const goBackIn = (h: ChangesHistory): ChangesHistory => (h.i > 0 ? { ...h, i: h.i - 1 } : h);
export const goForwardIn = (h: ChangesHistory): ChangesHistory => (h.i < h.stack.length - 1 ? { ...h, i: h.i + 1 } : h);

/** The files by folder, folders and files sorted by path (the left list's order). */
export function filesByFolder<T extends { path: string }>(files: T[]): [string, T[]][] {
  const m = new Map<string, T[]>();
  for (const f of [...files].sort((a, b) => a.path.localeCompare(b.path))) {
    const dir = f.path.includes("/") ? f.path.slice(0, f.path.lastIndexOf("/")) : "";
    m.set(dir, [...(m.get(dir) ?? []), f]);
  }
  return [...m];
}

/** Every pick in the left list's order (each file, then its declarations, then what it removed): what Next / Previous change walk. */
export function pickOrder(files: GitStatusFile[], byFile: Map<string, ChangedElement[]> | undefined, removed: Map<string, RemovedDeclaration[]> | undefined): ChangesScope[] {
  const out: ChangesScope[] = [];
  for (const [, of] of filesByFolder(files)) {
    for (const f of of) {
      out.push({ kind: "file", path: f.path });
      for (const e of byFile?.get(f.path) ?? []) out.push({ kind: "el", id: e.node.id, path: f.path });
      for (const r of removed?.get(f.path) ?? []) out.push({ kind: "gone", path: f.path, name: r.name, line: r.line });
    }
  }
  return out;
}

/** The pick `step` places away from `at` in `order` (all changes: the first or the last). */
export function stepPick(order: ChangesScope[], at: ChangesScope, step: 1 | -1): ChangesScope | undefined {
  if (!order.length) return undefined;
  const i = order.findIndex((s) => sameScope(s, at));
  if (i < 0) return step > 0 ? order[0] : order[order.length - 1];
  return order[i + step];
}

/**
 * Route entries (a route row, its stack under it) that start with the same layout are drawn once:
 * the layout, then each route with what it renders inside that layout. Others stay as they are.
 */
export function groupSharedLayouts(entries: StackNode[]): StackNode[] {
  const by = new Map<string, StackNode[]>();
  const order: (StackNode | string)[] = [];
  for (const e of entries) {
    const layout = e.via === "root" && e.kids.length === 1 ? e.kids[0]!.id : undefined;
    if (!layout) {
      order.push(e);
      continue;
    }
    if (!by.has(layout)) order.push(layout);
    by.set(layout, [...(by.get(layout) ?? []), e]);
  }
  return order.flatMap((o) => {
    if (typeof o !== "string") return [o];
    const group = by.get(o)!;
    if (group.length < 2) return group;
    const first = group[0]!.kids[0]!;
    return [{ ...first, via: "root", kids: group.map((e) => ({ ...e, kids: e.kids[0]!.kids })) } as StackNode];
  });
}

/** Changed files whose old text used a removed declaration's name (and whose text now doesn't): where it was used. */
export function wasUsedIn(name: string, from: string, before: Map<string, string>, now: Map<string, string>): string[] {
  const word = new RegExp(`(^|[^\\w$])${name.replace(/\$/g, "\\$")}([^\\w$]|$)`);
  return [...before].filter(([path, text]) => path !== from && word.test(text) && !word.test(now.get(path) ?? "")).map(([path]) => path);
}

/** Files whose old text rendered `<Name …` and whose text now doesn't (the removed component's own file included). */
export function wasRenderedIn(name: string, before: Map<string, string>, now: Map<string, string>): string[] {
  const tag = new RegExp(`<${name.replace(/\$/g, "\\$")}(?=[\\s/>.])`);
  return [...before].filter(([path, text]) => tag.test(text) && !tag.test(now.get(path) ?? "")).map(([path]) => path);
}

/** What "All files" draws and lists of a project: every scanned element of its own files (no libraries, routes or assets). */
export const isProjectElement = (n: GraphNode) => n.kind !== "external" && n.kind !== "route" && !n.asset && !n.id.startsWith("asset:") && !!n.filePath;

/** The project's scanned files (paths), sorted: "All files" lists them beside the changed ones. */
export function projectFiles(snapshot: Snapshot): string[] {
  const out = new Set<string>();
  for (const n of Object.values(snapshot.nodes)) if (isProjectElement(n)) out.add(n.filePath);
  return [...out].sort();
}

/** A row of the left list: a changed file (its git status), or with "All files" an unchanged one. */
export type ListedFile = GitStatusFile | { path: string; status: "unchanged" };

/** The changed files, and with `all` every other scanned file of the project as unchanged, in path order. */
export function listedFiles(changed: GitStatusFile[], all: readonly string[] | undefined): ListedFile[] {
  if (!all) return changed;
  const seen = new Set(changed.map((f) => f.path));
  return [...changed, ...all.filter((p) => !seen.has(p)).map((path) => ({ path, status: "unchanged" as const }))];
}

import type { GraphNode, Snapshot } from "@pervidere/schema";
import { hasCallTree } from "../graph/callTree.ts";
import { isServed, servedIn } from "../graph/served.ts";
import { nodesOf, nodesOfKind, perProject } from "../graph/perProject.ts";
import { type GraphIndex, graphIndexOf } from "../graph/relations.ts";
import { routeEndpoints, routeOfFile } from "../graph/routeEndpoints.ts";
import type { FileCan } from "./viewModel.ts";

/*
 * What each file can show besides Code (lib/viewModel.ts): its render tree starts at the components
 * and routes it declares (at the file itself when it only renders some: `main.tsx`), its call tree at the file itself (each declaration that calls something;
 * a file calling nothing has none). Indexed once per snapshot.
 */

/** Kinds a call tree starts from (the Call tree's STARTS). */
const CALLERS = new Set(["component", "hook", "function", "serverAction"]);

export interface FileStarts {
  /** The file's module node. */
  module?: string;
  /** Where its render tree starts (the module for a file that declares none and renders some, `main.tsx`): its routes, then its components; the default export (it shares the file's role) first, then source order. */
  roots: string[];
  /** Declarations a call tree can start from. */
  callers: string[];
}

const EMPTY: FileStarts = { roots: [], callers: [] };
const cache = new WeakMap<Snapshot, Map<string, FileStarts>>();

/** Every file's starts, worked out once. */
function startsByFile(s: Snapshot): Map<string, FileStarts> {
  const made = cache.get(s);
  if (made) return made;
  for (const work = startsWork(s); !work.next().done; );
  return cache.get(s)!;
}

/** They're worked out here, a bit at a time (lib/inSlices.ts). */
export function* startsWork(s: Snapshot): Generator<void, void> {
  if (cache.has(s)) return;
  const m = new Map<string, FileStarts>();
  let done = 0;
  const decls = new Map<string, GraphNode[]>();
  for (const n of nodesOf(s.nodes)) {
    if (++done % 500 === 0) yield;
    if (!n.filePath) continue;
    if (n.kind === "external") continue;
    // (a declaration standing for its whole file, `file: true`, is both: the scan merged the two)
    if (n.kind === "module" || n.file) {
      const at = m.get(n.filePath) ?? { roots: [], callers: [] };
      m.set(n.filePath, { ...at, module: n.id });
    }
    if (n.kind !== "module") (decls.get(n.filePath) ?? decls.set(n.filePath, []).get(n.filePath)!).push(n);
  }
  // (a file's default export shares its framework role: a page, a layout)
  const order = (a: GraphNode, b: GraphNode) => Number(!!b.role) - Number(!!a.role) || (a.loc?.line ?? 0) - (b.loc?.line ?? 0);
  for (const [file, list] of decls) {
    if (++done % 100 === 0) yield;
    const at = m.get(file) ?? { roots: [], callers: [] };
    const routes = list.filter((n) => n.kind === "route" && !isServed(n)).sort(order);
    const comps = list.filter((n) => n.kind === "component").sort(order);
    m.set(file, { ...at, roots: [...routes, ...comps].map((n) => n.id), callers: list.filter((n) => CALLERS.has(n.kind)).sort(order).map((n) => n.id) });
  }
  // an entry file: no component of its own, but it renders the project's
  for (const e of s.edges) {
    if (++done % 2000 === 0) yield;
    const from = e.kind === "renders" ? s.nodes[e.from] : undefined;
    if (from?.kind !== "module" || s.nodes[e.to]?.kind !== "component") continue;
    const at = m.get(from.filePath);
    if (at && !at.roots.length) m.set(from.filePath, { ...at, roots: [from.id] });
  }
  cache.set(s, m);
}

/** A file's starts (none for a file the scan didn't model). */
export function fileStarts(s: Snapshot | undefined, file: string | undefined): FileStarts {
  if (!s || !file) return EMPTY;
  return startsByFile(s).get(file) ?? EMPTY;
}

const callsCache = new WeakMap<GraphIndex, Map<string, boolean>>();

/** Whether the file's Call tree has anything in it: a call made in the file, or (a route's page) the requests what it renders makes, its Endpoints section. */
function hasCalls(s: Snapshot, index: GraphIndex, file: string, module: string): boolean {
  const m = callsCache.get(index) ?? new Map<string, boolean>();
  callsCache.set(index, m);
  const known = m.get(file);
  if (known !== undefined) return known;
  let has = hasCallTree(s, index, module) || servedIn(s, file).length > 0;
  if (!has) {
    const route = routeOfFile(s, file);
    has = !!route && routeEndpoints(s, index, route).endpoints.length > 0;
  }
  m.set(file, has);
  return has;
}

/** Which views besides Code the file has. */
export function fileCan(s: Snapshot | undefined, index: GraphIndex | undefined, file: string | undefined): FileCan {
  const f = fileStarts(s, file);
  return { tree: f.roots.length > 0, calls: !!s && !!index && !!file && !!f.module && hasCalls(s, index, file, f.module) };
}

/** Why a file has no such view, for the switch's tooltip and the notice. */
export function noViewWhy(view: "tree" | "calls", file: string): string {
  const name = file.slice(file.lastIndexOf("/") + 1);
  return view === "tree" ? `${name} declares and renders no component or page: it has no render tree` : `${name} calls nothing of the project's or a library's: it has no call tree`;
}

/**
 * The render tree's pinned starts (before per-file views, `pervidere.treePins`) as file tabs, once: each
 * start's file after the tabs open, in pin order, none twice. Starts whose file isn't modeled drop.
 */
export function pinsToTabs(s: Snapshot, pins: readonly string[], tabs: readonly string[]): string[] {
  const out = [...tabs];
  for (const id of pins) {
    const n = s.nodes[id];
    // (a route's file is its folder: its page's file stands for it)
    const file = n?.kind === "route" ? Object.values(s.nodes).find((x) => x.kind === "component" && x.role === "page" && x.filePath.startsWith(`${n.filePath}/`) && !x.filePath.slice(n.filePath.length + 1).includes("/"))?.filePath : n?.filePath;
    if (file && n?.kind !== "external" && !out.includes(file)) out.push(file);
  }
  return out;
}

/** The page that renders the most components (its layouts aside), for reading an unknown project first. */
export const busiestRoute = perProject((s: Snapshot): { id: string; url: string; file: string } | undefined => {
  const pages = nodesOfKind(s, "route").filter((n) => n.route?.kind === "page");
  if (!pages.length) return undefined;
  const { out } = graphIndexOf(s);
  const inFile = new Map<string, string[]>();
  for (const n of nodesOfKind(s, "component")) if (n.moduleId) (inFile.get(n.moduleId) ?? inFile.set(n.moduleId, []).get(n.moduleId)!).push(n.id);
  let best: { id: string; url: string; file: string; count: number } | undefined;
  for (const n of pages) {
    const page = n.route!.files.page;
    const file = page && s.nodes[page]?.filePath;
    if (!file) continue;
    const seen = new Set(inFile.get(page));
    for (const id of seen) for (const e of out.get(id) ?? []) if (e.kind === "renders" && s.nodes[e.to]?.kind === "component") seen.add(e.to);
    if (!best || seen.size > best.count) best = { id: n.id, url: n.route!.url, file, count: seen.size };
  }
  return best && { id: best.id, url: best.url, file: best.file };
});

/**
 * The file the whole app's render tree starts from (the old All tab): an entry module's file, or for
 * routes the root layout (a component with the layout role in the routes' top folder), else the
 * first route's page.
 */
export function appRootFile(s: Snapshot, entries: readonly string[]): string | undefined {
  const first = entries.map((id) => s.nodes[id]).find((n) => !!n);
  if (!first) return undefined;
  if (first.kind !== "route") return first.filePath || undefined;
  const top = first.filePath;
  const layout = Object.values(s.nodes).find((n) => n.kind === "component" && n.role === "layout" && n.filePath.startsWith(`${top}/`) && !n.filePath.slice(top.length + 1).includes("/"));
  return layout?.filePath ?? pinsToTabs(s, [first.id], [])[0];
}

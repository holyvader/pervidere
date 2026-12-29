import type { Edge, EdgeKind, NodeKind, Snapshot } from "@pervidere/schema";
import { isFiltered, type LibraryFilter } from "./packages.ts";

/** Edge groups the user can toggle in the toolbar. */
export type EdgeGroup = "imports" | "declares" | "renders" | "hooks" | "invokes" | "types" | "navigation" | "cache";

export const EDGE_GROUP_OF: Record<EdgeKind, EdgeGroup> = {
  imports: "imports",
  declares: "declares",
  renders: "renders",
  usesHook: "hooks",
  invokes: "invokes",
  invokesAction: "invokes",
  usesType: "types",
  // a route's files and nested routes are structure, like what a file declares
  routeFile: "declares",
  routeChild: "declares",
  navigates: "navigation",
  fetches: "navigation",
  revalidates: "navigation",
  runsBefore: "navigation",
  invalidates: "cache",
};

export const EDGE_GROUPS: { group: EdgeGroup; label: string }[] = [
  { group: "imports", label: "Imports" },
  { group: "declares", label: "Declares" },
  { group: "renders", label: "Renders" },
  { group: "hooks", label: "Hooks" },
  { group: "invokes", label: "Invokes" },
  { group: "types", label: "Types" },
  { group: "navigation", label: "Navigation" },
  { group: "cache", label: "Cache" },
];

/** Which outgoing edge kinds count as "children" for each node kind. */
const CHILD_KINDS: Record<NodeKind, ReadonlySet<EdgeKind>> = {
  module: new Set(["imports", "declares", "renders", "invokes", "invokesAction", "runsBefore"]),
  component: new Set(["renders", "usesHook", "invokes", "invokesAction", "usesType", "navigates", "fetches", "revalidates", "invalidates"]),
  hook: new Set(["usesHook", "invokes", "invokesAction", "usesType", "navigates", "fetches", "revalidates", "invalidates"]),
  serverAction: new Set(["invokes", "invokesAction", "usesHook", "usesType", "navigates", "fetches", "revalidates", "invalidates"]),
  function: new Set(["invokes", "usesHook", "invokesAction", "usesType", "navigates", "fetches", "revalidates", "invalidates"]),
  type: new Set(["usesType"]),
  route: new Set(["routeChild", "routeFile"]),
  external: new Set(),
};

export interface GraphIndex {
  out: Map<string, Edge[]>;
  in: Map<string, Edge[]>;
}

const indexes = new WeakMap<Snapshot, GraphIndex>();
/** A shown snapshot's index: the one `indexWork` made for it, else made now. */
export function graphIndexOf(s: Snapshot): GraphIndex {
  const made = indexes.get(s) ?? buildIndex(s);
  indexes.set(s, made);
  return made;
}
/** That index made a bit at a time (lib/inSlices.ts). */
export function* indexWork(s: Snapshot): Generator<void, GraphIndex> {
  const made = indexes.get(s) ?? (yield* indexSteps(s));
  indexes.set(s, made);
  return made;
}

export function buildIndex(s: Snapshot): GraphIndex {
  const work = indexSteps(s);
  for (;;) {
    const r = work.next();
    if (r.done) return r.value;
  }
}

function* indexSteps(s: Snapshot): Generator<void, GraphIndex> {
  const out = new Map<string, Edge[]>();
  const inc = new Map<string, Edge[]>();
  let done = 0;
  for (const e of s.edges) {
    if (++done % 1000 === 0) yield;
    (out.get(e.from) ?? out.set(e.from, []).get(e.from)!).push(e);
    (inc.get(e.to) ?? inc.set(e.to, []).get(e.to)!).push(e);
  }
  return { out, in: inc };
}

export type EnabledGroups = Record<EdgeGroup, boolean>;
/** Every relation group on: the default filter, and lists that show the whole model (tree, picker). */
export const ALL_GROUPS: EnabledGroups = Object.fromEntries(EDGE_GROUPS.map((g) => [g.group, true])) as EnabledGroups;

/** Which relations count, and which libraries are filtered out. */
export interface RelationFilter {
  enabled: EnabledGroups;
  libraries: LibraryFilter;
}

const isChildEdge = (s: Snapshot, e: Edge, f: RelationFilter) => {
  const from = s.nodes[e.from];
  return (
    !!from &&
    (CHILD_KINDS[from.kind].has(e.kind) || (!!from.file && CHILD_KINDS.module.has(e.kind))) &&
    f.enabled[EDGE_GROUP_OF[e.kind]] &&
    !isFiltered(s.nodes[e.to], f.libraries) &&
    !isFiltered(from, f.libraries)
  );
};

/** Edge kinds an expansion follows; `undefined` = every child kind of the node. */
export type EdgeKinds = readonly EdgeKind[] | undefined;

/** Components expand down along what they render only; their calls have their own action. */
export const RENDERS: readonly EdgeKind[] = ["renders"];
export const INVOKES: readonly EdgeKind[] = ["invokes", "invokesAction"];
export const downKinds = (kind: NodeKind | undefined): EdgeKinds => (kind === "component" ? RENDERS : undefined);

export function childEdges(s: Snapshot, ix: GraphIndex, id: string, f: RelationFilter, only?: EdgeKinds): Edge[] {
  return (ix.out.get(id) ?? []).filter((e) => (!only || only.includes(e.kind)) && isChildEdge(s, e, f));
}

export function parentEdges(s: Snapshot, ix: GraphIndex, id: string, f: RelationFilter, only?: EdgeKinds): Edge[] {
  return (ix.in.get(id) ?? []).filter((e) => (!only || only.includes(e.kind)) && isChildEdge(s, e, f));
}

/**
 * Nodes reachable from `id` in one direction. `deep` walks until roots/leaves (cycle-safe).
 * Returns ids in BFS order, excluding the start node. `only` limits every step to those edge kinds.
 */
export function reachable(
  s: Snapshot,
  ix: GraphIndex,
  id: string,
  dir: "parents" | "children",
  deep: boolean,
  f: RelationFilter,
  only?: EdgeKinds,
): string[] {
  const seen = new Set([id]);
  const order: string[] = [];
  let frontier = [id];
  while (frontier.length) {
    const next: string[] = [];
    for (const cur of frontier) {
      const edges = dir === "children" ? childEdges(s, ix, cur, f, only) : parentEdges(s, ix, cur, f, only);
      for (const e of edges) {
        const other = dir === "children" ? e.to : e.from;
        if (seen.has(other)) continue;
        seen.add(other);
        order.push(other);
        next.push(other);
      }
    }
    if (!deep) break;
    frontier = next;
  }
  return order;
}

/**
 * Whether expanding from `id` would add anything not drawn yet: directly (`deep` = false) or
 * anywhere up to the roots / down to the leaves. Stops at the first undrawn node, so when
 * everything is drawn it only walks drawn nodes.
 */
export function hasUndrawn(
  s: Snapshot,
  ix: GraphIndex,
  id: string,
  dir: "parents" | "children",
  deep: boolean,
  f: RelationFilter,
  drawn: ReadonlySet<string>,
  only?: EdgeKinds,
): boolean {
  const seen = new Set([id]);
  let frontier = [id];
  while (frontier.length) {
    const next: string[] = [];
    for (const cur of frontier) {
      const edges = dir === "children" ? childEdges(s, ix, cur, f, only) : parentEdges(s, ix, cur, f, only);
      for (const e of edges) {
        const other = dir === "children" ? e.to : e.from;
        if (seen.has(other)) continue;
        seen.add(other);
        if (!drawn.has(other)) return true;
        next.push(other);
      }
    }
    if (!deep) return false;
    frontier = next;
  }
  return false;
}

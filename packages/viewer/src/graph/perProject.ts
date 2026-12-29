import type { GraphNode, Snapshot } from "@pervidere/schema";

/*
 * What is worked out from a whole project, worked out once per snapshot: a dozen places ask for the same
 * things as a project comes on screen, and each walk over a big one takes the window's time. A snapshot
 * is complete before it's shown (lib/snapshotLoad.ts) and never changed after.
 */

/** `make`'s answer kept for each object it's asked about, as long as that object lives. */
export function perProject<K extends object, T>(make: (of: K) => T): (of: K) => T {
  const kept = new WeakMap<K, { value: T }>();
  return (of) => {
    let k = kept.get(of);
    if (!k) kept.set(of, (k = { value: make(of) }));
    return k.value;
  };
}

type Nodes = Record<string, GraphNode>;

/** Every element of a project, in the snapshot's order. */
export const nodesOf: (nodes: Nodes) => readonly GraphNode[] = perProject((nodes: Nodes) => Object.values(nodes));

const byKind = perProject((nodes: Nodes) => {
  const m = new Map<GraphNode["kind"], GraphNode[]>();
  for (const n of nodesOf(nodes)) {
    const list = m.get(n.kind);
    if (list) list.push(n);
    else m.set(n.kind, [n]);
  }
  return m;
});
const NONE: readonly GraphNode[] = [];
/** The project's elements of one kind. */
export const nodesOfKind = (s: Pick<Snapshot, "nodes">, kind: GraphNode["kind"]): readonly GraphNode[] => byKind(s.nodes).get(kind) ?? NONE;

import type { Connector, ConnectorPlace, GraphNode, Snapshot } from "@pervidere/schema";

/*
 * Backend connectors (`.pervidere/connectors.json`): what a request is where the code can't tell. A connector
 * hangs on a function (`from`) and stands for the request another one sends (`sends`), on every way that goes
 * through `from`. Pure: tested in test/connectors.test.ts.
 */

/** A step of the way to a request: an element, or a class's method. */
export interface WayStep {
  id: string;
  member?: string;
}

/** A function as a connector names it: its file and its name, a class's method as `Class.method`. */
export const placeOf = (n: Pick<GraphNode, "filePath" | "name">, member?: string): ConnectorPlace => ({ file: n.filePath, name: member ? `${n.name}.${member}` : n.name });
export const placeKey = (p: ConnectorPlace) => `${p.file}#${p.name}`;
/** As scanner/src/connectors.ts `connectorKey`: one connector a function and a sender. */
export const connectorKey = (c: Pick<Connector, "from" | "sends">) => `${placeKey(c.from)} > ${placeKey(c.sends)}`;

/** The project's connectors by the function they hang on. */
export type ConnectorIndex = ReadonlyMap<string, readonly Connector[]>;
const indexes = new WeakMap<readonly Connector[], ConnectorIndex>();
export function indexConnectors(list: readonly Connector[] | undefined): ConnectorIndex | undefined {
  if (!list?.length) return undefined;
  let index = indexes.get(list);
  if (!index) {
    const out = new Map<string, Connector[]>();
    for (const c of list) (out.get(placeKey(c.from)) ?? out.set(placeKey(c.from), []).get(placeKey(c.from))!).push(c);
    indexes.set(list, (index = out));
  }
  return index;
}

/** The node a place names, and its method; undefined: it's gone (renamed, moved, deleted). */
export function nodeAt(s: Snapshot, p: ConnectorPlace): WayStep | undefined {
  const cached = places(s).get(placeKey(p));
  return cached;
}
const placesOf = new WeakMap<Snapshot, Map<string, WayStep>>();
function places(s: Snapshot): Map<string, WayStep> {
  let out = placesOf.get(s);
  if (!out) {
    out = new Map();
    for (const n of Object.values(s.nodes)) {
      if (n.kind === "module" || n.kind === "external" || n.kind === "route" || n.kind === "type") continue;
      out.set(placeKey(placeOf(n)), { id: n.id });
      for (const f of n.functions ?? []) out.set(placeKey(placeOf(n, f.name)), { id: n.id, member: f.name });
    }
    placesOf.set(s, out);
  }
  return out;
}

/** A function's code as the snapshot knows it: changed since a connector was written, the connector may be out of date. */
export function seenOf(s: Snapshot, p: ConnectorPlace): string | undefined {
  const at = nodeAt(s, p);
  const n = at && s.nodes[at.id];
  return n?.hash;
}

/**
 * Where a connector for a request should hang, of the way to it (the outermost first, the sender last): the
 * nearest function above the sender that only one place calls. The ones between are shared by every request
 * (`initialize`, `fetchWithTimeout`), so a connector there would be every request's.
 */
export function suggestFrom(way: readonly WayStep[], callers: (step: WayStep) => number): WayStep | undefined {
  for (let i = way.length - 2; i >= 0; i--) if (callers(way[i]!) <= 1) return way[i];
  return way.at(-2) ?? way.at(-1);
}

/**
 * What's wrong with a connector against the project as read: `gone`, a function it names isn't there (it's
 * never applied); `outdated`, the function it hangs on changed since it was said, or a line it quotes isn't
 * in the code as quoted (`moved`: scanner listConnectors). Shown, never decided: it stays until someone looks.
 */
export type ConnectorIssue = "gone" | "outdated" | "spare";
export function connectorHealth(s: Snapshot, c: Connector, moved?: ReadonlySet<string> | readonly string[]): "gone" | "outdated" | undefined {
  if (!nodeAt(s, c.from) || !nodeAt(s, c.sends)) return "gone";
  const has = (k: string) => (moved instanceof Set ? moved.has(k) : !!(moved as readonly string[] | undefined)?.includes(k));
  return (c.seen && seenOf(s, c.from) !== c.seen) || has(connectorKey(c)) ? "outdated" : undefined;
}
/** A sentence for each. */
export const ISSUE_WORDS: Record<ConnectorIssue, string> = {
  gone: "its function isn't in the code any more",
  outdated: "the code changed since it was said",
  spare: "no longer needed: the code tells this request now",
};

/** What a connector is, in the words beside its request. */
export const connectorWord = (c: Pick<Connector, "by" | "state">, name: (engine: string) => string) => (c.by === "hand" ? "set by hand" : `${c.state === "suggested" ? "suggested" : "told"} by ${name(c.by)}`);

/** The project's connectors, kept with its snapshot: what the call tree and the endpoints of a route read. `n` counts the changes. */
const kept = new WeakMap<Snapshot, { list: readonly Connector[]; n: number }>();
export function setConnectors(s: Snapshot, list: readonly Connector[]): void {
  const was = kept.get(s);
  if (was?.list === list) return;
  kept.set(s, { list, n: (was?.n ?? 0) + 1 });
}
export const connectorsOf = (s: Snapshot): { index?: ConnectorIndex; n: number } => {
  const k = kept.get(s);
  return { index: indexConnectors(k?.list), n: k?.n ?? 0 };
};

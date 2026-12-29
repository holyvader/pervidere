import type { ConnectorPlace, ConnectorWork, Snapshot } from "@pervidere/schema";
import { addressOf } from "./address.ts";
import { type CallRow, callersOf, callTree } from "./callTree.ts";
import { type ConnectorIndex, placeKey, placeOf, type WayStep } from "./connectors.ts";
import type { GraphIndex } from "./relations.ts";

/*
 * The requests the code doesn't tell and no connector does, as an assistant is asked about them
 * (scanner/src/connectorsDraft.ts): each sender once, with the ways that lead to it. Pure: tested in
 * test/connectorsDraft.test.ts.
 */

type Api = Extract<CallRow, { kind: "api" }>;
/** The functions kept of a way, counted back from the sender: further up, a function sends many things. */
const WAY_STEPS = 4;
const WAYS = 400;
export const WORK_MOST = 400;
const STARTS = new Set(["component", "hook", "function", "serverAction"]);

const apis = (rows: readonly CallRow[]): Api[] => rows.flatMap((r) => (r.kind === "api" ? [r] : r.kind === "el" ? apis(r.kids) : []));

/** A request on one way to it, the sender last. */
export interface Open {
  way: readonly WayStep[];
  method: string;
  address: string;
  line: number;
}
const openOf = (r: Api): Open[] => (r.way?.length && !r.connector ? [{ way: r.way, method: r.call.method, address: addressOf(r.call, r.path), line: r.call.line }] : []);

/** Adds these requests to the work, by their sender. */
function add(s: Snapshot, out: Map<string, ConnectorWork & { seen: Set<string> }>, rows: readonly Open[]) {
  for (const r of rows) {
    const steps = r.way.flatMap((w) => {
      const n = s.nodes[w.id];
      return n && n.kind !== "module" ? [placeOf(n, w.member)] : [];
    });
    const sends = steps.at(-1);
    if (!sends) continue;
    const key = `${placeKey(sends)} ${r.line}`;
    let w = out.get(key);
    if (!w) out.set(key, (w = { sends, method: r.method, address: r.address, line: r.line, ways: [], seen: new Set() }));
    const way: ConnectorPlace[] = steps.slice(0, -1).slice(-WAY_STEPS);
    const sig = way.map(placeKey).join(">");
    if (!way.length || w.seen.has(sig) || w.ways.length >= WAYS) continue;
    w.seen.add(sig);
    w.ways.push(way);
  }
}
const done = (out: Map<string, ConnectorWork & { seen: Set<string> }>): ConnectorWork[] => [...out.values()].slice(0, WORK_MOST).map(({ seen: _, ...w }) => w);

/** One request of the call tree, on the way it's shown on. */
export function workOf(s: Snapshot, row: Open): ConnectorWork[] {
  const out = new Map<string, ConnectorWork & { seen: Set<string> }>();
  add(s, out, [row]);
  return done(out);
}

const kept = new WeakMap<Snapshot, { n: unknown; work: ConnectorWork[] }>();
/** Every open request of the project: the call trees of what nothing calls, read to their ends. `n`: what the connectors are now (connectorsOf). */
export function openRequests(s: Snapshot, index: GraphIndex, connectors: ConnectorIndex | undefined, n: unknown = connectors): ConnectorWork[] {
  const was = kept.get(s);
  if (was && was.n === n) return was.work;
  const out = new Map<string, ConnectorWork & { seen: Set<string> }>();
  for (const node of Object.values(s.nodes)) {
    if (!STARTS.has(node.kind) || callersOf(s, index, node.id).length) continue;
    add(s, out, apis(callTree(s, index, node.id, undefined, connectors).rows).flatMap(openOf));
    // (a class nothing calls by name: each of its methods is a start)
    for (const f of node.functions ?? []) add(s, out, apis(callTree(s, index, node.id, f.name, connectors).rows).flatMap(openOf));
  }
  const work = done(out);
  kept.set(s, { n, work });
  return work;
}

/** "3 requests" as a sentence counts them. */
export const requestsWord = (n: number) => (n === 1 ? "1 request" : `${n} requests`);

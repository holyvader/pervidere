import type { Connector, ConnectorPlace, ConnectorWork, Snapshot } from "@pervidere/schema";
import { addressOf, addressOpen } from "./address.ts";
import { type CallRow, callersOf, CALLS, callTree } from "./callTree.ts";
import { type ConnectorIndex, type ConnectorIssue, connectorHealth, connectorKey, indexConnectors, placeKey, placeOf, type WayStep } from "./connectors.ts";
import type { GraphIndex } from "./relations.ts";

/*
 * The requests the code doesn't tell and no connector does, as an assistant is asked about them
 * (scanner/src/connectorsDraft.ts): each sender once, with the ways that lead to it. Pure: tested in
 * test/connectorsDraft.test.ts.
 */

type Api = Extract<CallRow, { kind: "api" }>;
/** The functions kept of a way, counted back from the sender: further up, a function sends many things. */
const WAY_STEPS = 4;
/** As many as the job takes (scanner connectorsDraft.ts WAYS_MAX, WAYS_TOTAL): what is sent is never refused for its size. */
export const WAYS = 400;
export const WAYS_ALL = 4000;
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
function done(out: Map<string, ConnectorWork & { seen: Set<string> }>): ConnectorWork[] {
  let left = WAYS_ALL;
  // (past the job's size the later senders keep fewer ways: they are still asked about)
  return [...out.values()].slice(0, WORK_MOST).map(({ seen: _, ...w }) => {
    const ways = w.ways.slice(0, Math.max(0, left));
    left -= ways.length;
    return { ...w, ways };
  });
}

/** One request of the call tree, on the way it's shown on. */
export function workOf(s: Snapshot, row: Open): ConnectorWork[] {
  const out = new Map<string, ConnectorWork & { seen: Set<string> }>();
  add(s, out, [row]);
  return done(out);
}

const spares = (rows: readonly CallRow[]): Connector[] => rows.flatMap((r) => (r.kind === "api" ? (r.spare ? [r.spare] : []) : r.kind === "el" ? spares(r.kids) : []));

interface Read {
  work: ConnectorWork[];
  /** Connectors on a way where the code tells the request itself: not used there. */
  spare: Connector[];
}
const kept = new WeakMap<Snapshot, { n: unknown; read: Read }>();
/** The elements a call tree goes through to a request that may be untold, or to any request when there are connectors (one may be spare). */
function onTheWay(s: Snapshot, index: GraphIndex, connectors: ConnectorIndex | undefined): Set<string> {
  const on = new Set<string>();
  for (const n of Object.values(s.nodes)) if (n.apiCalls?.some((c) => c.via !== "trpc" && (connectors || addressOpen(addressOf(c))))) on.add(n.id);
  // (a Set goes on over what is added while it's read)
  for (const id of on) for (const e of index.in.get(id) ?? []) if (CALLS[e.kind]) on.add(e.from);
  return on;
}

/**
 * The project's call trees read to their ends, from what nothing calls; the ones that lead to no such request are
 * left out. It takes seconds on a big project: it stops after each tree, so the window can be let go on (inSlices).
 */
export function* readRequests(s: Snapshot, index: GraphIndex, connectors: ConnectorIndex | undefined, n: unknown = connectors): Generator<undefined, Read> {
  const was = kept.get(s);
  if (was && was.n === n) return was.read;
  const on = onTheWay(s, index, connectors);
  const out = new Map<string, ConnectorWork & { seen: Set<string> }>();
  const spare = new Set<Connector>();
  const take = (rows: CallRow[]) => {
    add(s, out, apis(rows).flatMap(openOf));
    if (connectors) for (const c of spares(rows)) spare.add(c);
  };
  for (const node of Object.values(s.nodes)) {
    if (!on.has(node.id) || !STARTS.has(node.kind) || callersOf(s, index, node.id).length) continue;
    take(callTree(s, index, node.id, undefined, connectors).rows);
    yield;
    // (a class nothing calls by name: each of its methods is a start)
    for (const f of node.functions ?? []) {
      take(callTree(s, index, node.id, f.name, connectors).rows);
      yield;
    }
  }
  const read = { work: done(out), spare: [...spare] };
  kept.set(s, { n, read });
  return read;
}
/** The same at once. `n`: what the connectors are now (connectorsOf). */
export function projectRequests(s: Snapshot, index: GraphIndex, connectors: ConnectorIndex | undefined, n: unknown = connectors): Read {
  const steps = readRequests(s, index, connectors, n);
  for (;;) {
    const r = steps.next();
    if (r.done) return r.value;
  }
}
/** Every open request of the project. */
export const openRequests = (s: Snapshot, index: GraphIndex, connectors: ConnectorIndex | undefined, n: unknown = connectors): ConnectorWork[] => projectRequests(s, index, connectors, n).work;

/** The connectors to look at, the gone ones first: gone, out of date, or no longer needed. One that is used somewhere isn't spare. */
export function connectorIssues(s: Snapshot, index: GraphIndex, list: readonly Connector[], moved?: readonly string[]): { c: Connector; issue: ConnectorIssue }[] {
  if (!list.length) return [];
  const spare = new Set(projectRequests(s, index, indexConnectors(list), list).spare.map(connectorKey));
  const order: ConnectorIssue[] = ["gone", "outdated", "spare"];
  return list
    .flatMap((c) => {
      const issue: ConnectorIssue | undefined = connectorHealth(s, c, moved) ?? (spare.has(connectorKey(c)) ? "spare" : undefined);
      return issue ? [{ c, issue }] : [];
    })
    .sort((a, b) => order.indexOf(a.issue) - order.indexOf(b.issue));
}

/** Whether any request of the project may be untold: one whose address, as written, is all names. Cheap: nothing is walked. */
export const mayBeOpen = (s: Snapshot): boolean => Object.values(s.nodes).some((n) => (n.apiCalls ?? []).some((c) => c.via !== "trpc" && addressOpen(addressOf(c))));

/** A way to a sender, as it's told apart from another. */
const wayKeys = (work: readonly ConnectorWork[]) => work.flatMap((w) => (w.ways.length ? w.ways : [[]]).map((way) => `${placeKey(w.sends)} < ${way.map(placeKey).join(">")}`));
/** Of the open requests now, the ones that weren't there before: each sender with only its new ways. */
export function newRequests(before: readonly ConnectorWork[], now: readonly ConnectorWork[]): ConnectorWork[] {
  const had = new Set(wayKeys(before));
  return now.flatMap((w) => {
    if (!w.ways.length) return had.has(`${placeKey(w.sends)} < `) ? [] : [w];
    const ways = w.ways.filter((way) => !had.has(`${placeKey(w.sends)} < ${way.map(placeKey).join(">")}`));
    return ways.length ? [{ ...w, ways }] : [];
  });
}

/** "3 requests" as a sentence counts them. */
export const requestsWord = (n: number) => (n === 1 ? "1 request" : `${n} requests`);

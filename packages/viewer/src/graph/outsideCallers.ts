import type { BackendCaller, Snapshot } from "@pervidere/schema";
import { addressOf, backendFor, matchEndpoint } from "./backendMatch.ts";
import type { LibraryFilter } from "./packages.ts";
import type { GraphIndex } from "./relations.ts";
import { impactOf } from "./impact.ts";
import { servedName } from "./served.ts";
import { allRouteEndpoints, type Endpoint, routeEndpoints } from "./routeEndpoints.ts";

/*
 * The backend's side of a request: which pages and endpoints of another project ask one of this server's
 * endpoints. The other project's own file says which of its requests come here. Pure: tested in
 * test/outsideCallers.test.ts.
 */

export interface OutsideCall {
  /** The page or endpoint it starts from, else the component or function. */
  from: string;
  endpoint: Endpoint;
  /** It could be another endpoint too: the request alone doesn't tell. */
  maybe?: true;
}

const CALLERS = new Set(["component", "function", "hook", "serverAction"]);

/** Everything in `caller` that asks `endpoint` (a route's id) of `server`. */
export function outsideCalls(server: Snapshot, endpoint: string, who: Pick<BackendCaller, "backends" | "as">, caller: Snapshot, index: GraphIndex, filter: LibraryFilter): OutsideCall[] {
  const asks = (from: string, list: Endpoint[]) =>
    list.flatMap((ep): OutsideCall[] => {
      const call = { via: ep.via, method: ep.method, path: ep.url, ...(ep.base ? { base: ep.base } : {}) };
      const address = addressOf(call);
      const a = backendFor(who.backends, call, address);
      if (a?.backend.name !== who.as) return [];
      const m = matchEndpoint(server, call, a, address);
      if (m.kind === "one") return m.endpoint.id === endpoint ? [{ from, endpoint: ep }] : [];
      return m.kind === "several" && m.endpoints.some((e) => e.id === endpoint) ? [{ from, endpoint: ep, maybe: true }] : [];
    });
  const name = (id: string) => caller.nodes[id]?.route?.url ?? caller.nodes[id]?.name ?? id;
  const sorted = (l: OutsideCall[]) => l.sort((a, b) => Number(!!a.maybe) - Number(!!b.maybe) || name(a.from).localeCompare(name(b.from)));
  const routes = [...allRouteEndpoints(caller, index, filter)].flatMap(([id, r]) => asks(id, r.endpoints));
  if (routes.length) return sorted(routes);
  // no route leads there (an app without a router, a script): the components that ask, else the functions
  const found = Object.values(caller.nodes).filter((n) => CALLERS.has(n.kind)).flatMap((n) => asks(n.id, routeEndpoints(caller, index, n.id, filter).endpoints));
  const drawn = found.filter((c) => caller.nodes[c.from]!.kind === "component");
  return sorted(drawn.length ? drawn : found);
}

/** The endpoints a change reaches: its own code, or anything it calls. */
export function endpointsReached(s: Snapshot, index: GraphIndex, changes: Iterable<string>): string[] {
  const nodes = Object.fromEntries([...changes].map((id) => [id, "changed" as const]));
  const reached = impactOf({ ...s, diff: { ...(s.diff ?? { files: [], removed: {} }), nodes } as unknown as Snapshot["diff"] }, index).routes.map((r) => r.id);
  return [...new Set([...Object.keys(nodes), ...reached])].filter((id) => s.nodes[id]?.route?.kind === "api").sort((a, b) => servedName(s.nodes[a], a).localeCompare(servedName(s.nodes[b], b)));
}

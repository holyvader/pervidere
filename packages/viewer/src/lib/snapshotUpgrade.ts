import type { GraphNode, NextNodeInfo, NextRouteInfo, RouteInfo, Snapshot } from "@pervidere/schema";

/** A node as schema v2 / v3 wrote it. */
type OldNode = GraphNode & NextNodeInfo & { nextRole?: GraphNode["role"] };
type OldRoute = RouteInfo & NextRouteInfo;

/**
 * Upgrades older snapshots in place (schema v1 named invokes edges `calls` / `callsAction`; v2 named a
 * file's role `nextRole`; v3 kept Next.js details on the node and route, not under `next`). An outdated snapshot is read again
 * anyway: this keeps it readable until then.
 */
export function upgradeSnapshot(s: Snapshot): Snapshot {
  if ((s.schemaVersion ?? 1) < 2) {
    for (const e of s.edges as { kind: string }[]) {
      if (e.kind === "calls") e.kind = "invokes";
      else if (e.kind === "callsAction") e.kind = "invokesAction";
    }
  }
  const v = s.schemaVersion ?? 1;
  if (v < 4) {
    const upgrade = (n: OldNode) => {
      if (v < 3) {
        if (n.nextRole && !n.role) n.role = n.nextRole;
        delete n.nextRole;
      }
      // v3 kept Next.js details at the top level
      const { dynamicApis, cache, invalidates, middleware } = n;
      if (dynamicApis || cache || invalidates || middleware) n.next = { ...n.next, dynamicApis, cache, invalidates, middleware };
      delete n.dynamicApis;
      delete n.cache;
      delete n.invalidates;
      delete n.middleware;
      const r = n.route as OldRoute | undefined;
      if (r && (r.rendering || r.middleware)) r.next = { ...r.next, rendering: r.rendering, middleware: r.middleware };
      if (r) {
        delete r.rendering;
        delete r.middleware;
      }
    };
    for (const n of Object.values(s.nodes)) upgrade(n);
    for (const n of Object.values(s.diff?.removed ?? {})) upgrade(n);
    for (const n of Object.values(s.diff?.before ?? {})) upgrade(n);
  }
  return s;
}

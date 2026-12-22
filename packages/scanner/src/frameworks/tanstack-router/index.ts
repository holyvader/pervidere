import type { NodeId, SegmentKind } from "@pervidere/schema";
import type { FileExtract } from "../../extract/types.ts";
import type { FrameworkAdapter, GraphContext } from "../types.ts";

/**
 * TanStack Router: file routes (`createFileRoute('/_shell/wiki')({ component })`) as route nodes.
 * Always active: a route is wherever a file route is found (a monorepo may keep the dependency in a
 * package below the folder scanned).
 */
export const tanstackRouterAdapter: FrameworkAdapter<{ declared: boolean }> = {
  id: "tanstack-router",
  name: "TanStack Router",
  version: 1,
  detect: (p) => ({ declared: Object.keys(p.deps).some((d) => /^@tanstack\/(react-|solid-)?(router|start)$/.test(d)) }),
  listed: (f) => !!f.declared,
  graph: (ctx) => addFileRoutes(ctx),
};

/**
 * TanStack Router's file routes (`createFileRoute('/_shell/wiki')({ component })`, the root's
 * `createRootRoute…`): a route node each, by its id — its URL without pathless (`_shell`) and group
 * (`(auth)`) segments, `$param`s as params; its parent the route whose id is the longest prefix of
 * its own (the root else). A route with routes under it holds its component as its layout (they
 * render in its `<Outlet />`), a leaf as its page; pending / error / not-found components by role.
 */
function addFileRoutes({ files, nodes, addEdge, rel, moduleId, resolveRef }: GraphContext) {
  const byId = new Map<string, { files: FileExtract[]; components: Record<string, NodeId>; wrapper?: NodeId }>();
  for (const f of files.values()) {
    const r = f.fileRoute;
    if (!r) continue;
    const entry = byId.get(r.id) ?? { files: [], components: {} };
    // a lazy file (createLazyFileRoute) adds its components to the same route
    if (r.lazy) entry.files.push(f);
    else entry.files.unshift(f);
    for (const [role, local] of Object.entries(r.components)) {
      const target = local ? resolveRef(f, local)?.id : undefined;
      if (target) entry.components[role] = target;
    }
    if (r.wrapper) entry.wrapper = resolveRef(f, r.wrapper)?.id ?? entry.wrapper;
    byId.set(r.id, entry);
  }
  if (!byId.size) return;
  const segsOf = (id: string) => (id === "__root__" ? [] : id.split("/").filter(Boolean));
  const isIndex = (id: string) => id !== "__root__" && id !== "/" && id.endsWith("/");
  const routeIdOf = (id: string) => `route:${id}`;
  const ids = [...byId.keys()];
  // the parent: the longest other id whose segments start this one's (a layout over its index too)
  const parentOf = (id: string): string | undefined => {
    if (id === "__root__") return undefined;
    const mine = segsOf(id);
    let best: string | undefined;
    for (const other of ids) {
      if (other === id || other === "__root__") continue;
      const theirs = segsOf(other);
      const prefix = theirs.length < mine.length || (theirs.length === mine.length && isIndex(id) && !isIndex(other));
      if (!prefix || !theirs.every((s, i) => s === mine[i])) continue;
      if (!best || theirs.length > segsOf(best).length) best = other;
    }
    return best ?? (byId.has("__root__") ? "__root__" : undefined);
  };
  const parents = new Map(ids.map((id) => [id, parentOf(id)]));
  const hasChildren = new Set([...parents.values()].filter((p): p is string => !!p));
  const kindOf = (seg: string): SegmentKind => (seg.startsWith("_") || /^\(.*\)$/.test(seg) ? "group" : seg === "$" ? "catchAll" : seg.startsWith("$") ? "dynamic" : "static");
  for (const [id, entry] of [...byId].sort(([a], [b]) => a.localeCompare(b))) {
    const segs = segsOf(id);
    const urlSegs = segs.filter((s) => kindOf(s) !== "group");
    const url = "/" + urlSegs.join("/");
    const last = segs.at(-1) ?? "";
    const role = hasChildren.has(id) ? "layout" : "page";
    const filesByRole: Record<string, NodeId> = {};
    if (entry.components.component) filesByRole[role] = entry.components.component;
    if (entry.components.pendingComponent) filesByRole.loading = entry.components.pendingComponent;
    if (entry.components.errorComponent) filesByRole.error = entry.components.errorComponent;
    if (entry.components.notFoundComponent) filesByRole["not-found"] = entry.components.notFoundComponent;
    const nodeId = routeIdOf(id);
    const parent = parents.get(id);
    const main = entry.files[0]!;
    nodes[nodeId] = {
      id: nodeId,
      kind: "route",
      name: id === "__root__" ? "__root" : id,
      filePath: rel(main.absPath),
      absPath: main.absPath,
      route: {
        router: "tanstack",
        url,
        segment: id === "__root__" ? "" : isIndex(id) ? "" : last,
        segmentKind: id === "__root__" ? "root" : isIndex(id) ? "static" : kindOf(last),
        params: urlSegs.filter((s) => s.startsWith("$")).map((s) => (s === "$" ? "_splat" : s.slice(1))),
        kind: hasChildren.has(id) || !filesByRole.page ? "segment" : "page",
        files: filesByRole,
        parent: parent ? routeIdOf(parent) : undefined,
        wrapper: entry.wrapper,
      },
    };
    if (parent) addEdge({ from: routeIdOf(parent), to: nodeId, kind: "routeChild" });
    for (const f of entry.files) addEdge({ from: nodeId, to: moduleId(f.absPath), kind: "routeFile" });
  }
}

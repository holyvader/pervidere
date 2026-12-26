import type { NodeId, SegmentKind } from "@pervidere/schema";
import type { FileExtract } from "../../extract/types.ts";
import type { FrameworkAdapter, GraphContext } from "../types.ts";

/**
 * TanStack Router: file routes (`createFileRoute('/_shell/wiki')({ component })`) as route nodes.
 * Routes written in code (`createRoute({ getParentRoute, path, component })`) join them, with the parent
 * they name. Always active: a route is wherever a file route is found (a monorepo may keep the dependency in a
 * package below the folder scanned).
 */
export const tanstackRouterAdapter: FrameworkAdapter<{ declared: boolean }> = {
  id: "tanstack-router",
  name: "TanStack Router",
  version: 2,
  detect: (p) => ({ declared: Object.keys(p.deps).some((d) => /^@tanstack\/(react-|solid-)?(router|start)$/.test(d)) }),
  listed: (f) => !!f.declared,
  graph: (ctx) => addFileRoutes(ctx),
};

interface Entry {
  files: FileExtract[];
  components: Record<string, NodeId>;
  wrapper?: NodeId;
  /** Written in code: where, and whether its component is written in place. */
  loc?: { line: number; col: number };
  inline?: true;
}

/** `lazyRouteComponent(() => import("./About"), "About")`: the component in that file. */
function lazyComponentOf(f: FileExtract, l: { specifier: string; name?: string }, exportOf: GraphContext["exportOf"]): NodeId | undefined {
  const to = f.imports.find((i) => i.specifier === l.specifier && i.resolved?.kind === "local")?.resolved;
  return to?.kind === "local" ? exportOf(to.path, l.name ?? "default") : undefined;
}

/**
 * The routes written in code, by the ids TanStack gives them: the parent's id with their own path (or
 * their `id`, pathless: as a file route's `_name`). Returns each one's parent. Two apps' roots in one
 * folder are told apart by their file.
 */
function addCodeEntries(files: GraphContext["files"], byId: Map<string, Entry>, resolveRef: GraphContext["resolveRef"], originOf: GraphContext["originOf"], exportOf: GraphContext["exportOf"]) {
  const above = new Map<string, string | undefined>();
  const idOf = new Map<string, string>();
  const idFor = (f: FileExtract, local: string, depth = 0): string | undefined => {
    // (its own first: `.lazy(() => import(…))` on it reads as an import by its name)
    const o = Object.hasOwn(f.tanstackRoutes ?? {}, local) ? { f, local } : originOf(f, local);
    // (a file route's `Route` as the parent)
    if (o?.f.fileRoute && o.local === "Route") return o.f.fileRoute.id;
    const r = o?.f.tanstackRoutes && Object.hasOwn(o.f.tanstackRoutes, o.local) ? o.f.tanstackRoutes[o.local]! : undefined;
    if (!o || !r || depth > 40) return undefined;
    const key = `${o.f.absPath}#${o.local}`;
    const known = idOf.get(key);
    if (known) return known;
    const parent = r.root ? undefined : idFor(o.f, r.parent!, depth + 1);
    if (!r.root && parent === undefined) return undefined;
    const base = !parent || parent === "__root__" ? "" : parent.replace(/\/$/, "");
    const part = r.path !== undefined ? r.path.replace(/^\/+/, "") : r.id ? `_${r.id.replace(/^[/_]+/, "")}` : "_layout";
    let id = r.root ? "__root__" : `${base}/${part}`.replace(/(.)\/+$/, "$1") + (part === "" && base ? "/" : "");
    // (two roots: two apps; a route of a second app at a URL the first has)
    // its lazy file (`createLazyRoute("/posts")`) holds its components: one route
    const lazy = byId.get(id);
    const joins = lazy?.files.every((x) => x.fileRoute?.lazy) ? lazy : undefined;
    if (!joins) for (let n = 2, plain = id; byId.has(id); n++) id = r.root ? `__root__${n}` : `${plain}~${n}`;
    idOf.set(key, id);
    above.set(id, parent);
    const components: Entry["components"] = {};
    for (const [role, name] of Object.entries(r.components)) {
      const target = name ? resolveRef(o.f, name)?.id : undefined;
      if (target) components[role] = target;
    }
    const later = r.lazy && lazyComponentOf(o.f, r.lazy, exportOf);
    if (later) components.component = later;
    byId.set(id, { files: [o.f, ...(joins?.files ?? [])], components: { ...components, ...joins?.components }, wrapper: r.wrapper ? resolveRef(o.f, r.wrapper)?.id : undefined, loc: { line: r.line, col: r.col }, inline: r.inline });
    return id;
  };
  for (const f of [...files.values()].sort((a, b) => a.absPath.localeCompare(b.absPath))) for (const local of Object.keys(f.tanstackRoutes ?? {})) idFor(f, local);
  return above;
}

/**
 * TanStack Router's file routes (`createFileRoute('/_shell/wiki')({ component })`, the root's
 * `createRootRoute…`): a route node each, by its id — its URL without pathless (`_shell`) and group
 * (`(auth)`) segments, `$param`s as params; its parent the route whose id is the longest prefix of
 * its own (the root else). A route with routes under it holds its component as its layout (they
 * render in its `<Outlet />`), a leaf as its page; pending / error / not-found components by role.
 */
function addFileRoutes({ files, nodes, addEdge, rel, moduleId, resolveRef, originOf, exportOf }: GraphContext) {
  const byId = new Map<string, Entry>();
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
    const later = r.lazyComponent && lazyComponentOf(f, r.lazyComponent, exportOf);
    if (later) entry.components.component = later;
    if (r.wrapper) entry.wrapper = resolveRef(f, r.wrapper)?.id ?? entry.wrapper;
    byId.set(r.id, entry);
  }
  const above = addCodeEntries(files, byId, resolveRef, originOf, exportOf);
  if (!byId.size) return;
  const segsOf = (id: string) => (id === "__root__" ? [] : id.split("/").filter(Boolean));
  const isIndex = (id: string) => id !== "__root__" && id !== "/" && id.endsWith("/");
  const routeIdOf = (id: string) => `route:${id}`;
  const ids = [...byId.keys()];
  // the parent: the longest other id whose segments start this one's (a layout over its index too)
  const parentOf = (id: string): string | undefined => {
    if (id === "__root__") return undefined;
    if (above.has(id)) return above.get(id);
    const mine = segsOf(id);
    let best: string | undefined;
    for (const other of ids) {
      // (an index route holds nothing: `/`, `/posts/`)
      if (other === id || other === "__root__" || other.endsWith("/")) continue;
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
      ...(entry.loc ? { loc: entry.loc } : {}),
      route: {
        router: "tanstack",
        url,
        segment: id === "__root__" ? "" : isIndex(id) ? "" : last,
        segmentKind: id === "__root__" ? "root" : isIndex(id) ? "static" : kindOf(last),
        params: urlSegs.filter((s) => s.startsWith("$")).map((s) => (s === "$" ? "_splat" : s.slice(1))),
        kind: hasChildren.has(id) || (!filesByRole.page && !entry.inline) ? "segment" : "page",
        files: filesByRole,
        parent: parent ? routeIdOf(parent) : undefined,
        wrapper: entry.wrapper,
      },
    };
    if (parent) addEdge({ from: routeIdOf(parent), to: nodeId, kind: "routeChild" });
    for (const f of entry.files) addEdge({ from: nodeId, to: moduleId(f.absPath), kind: "routeFile" });
  }
}

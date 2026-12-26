import type { NodeId, RouteInfo } from "@pervidere/schema";
import type { CodeRef, CodeRoute, CodeRouteItem, FileExtract } from "../../extract/types.ts";
import { matchNavigations, segmentKindOf } from "../react-router/index.ts";
import type { FrameworkAdapter, GraphContext } from "../types.ts";

/**
 * Routes written in code: React Router as a library (`createBrowserRouter([…])`, `useRoutes([…])`,
 * `<Routes>`, v5's `<Switch>`) and wouter. Always active, like TanStack's: a route is wherever a
 * router is handed one (a monorepo may keep the dependency in a package below the folder scanned).
 * The app still runs in the browser and is still a React app: no label or boundaries of its own.
 */
const adapter = (id: "react-router" | "wouter", name: string, dep: RegExp): FrameworkAdapter<{ declared: boolean }> => ({
  id: id === "wouter" ? "wouter" : "react-router-code",
  name,
  version: 1,
  // (React Router's framework mode and Remix have an adapter of their own, which lists itself)
  detect: (p) => ({ declared: Object.keys(p.deps).some((d) => dep.test(d)) && !Object.keys(p.deps).some((d) => /^(@react-router|@remix-run)\/(dev|react)$/.test(d)) }),
  listed: (f) => f.declared,
  graph: (ctx) => addCodeRoutes(ctx, id),
});

export const codeRouterAdapter = adapter("react-router", "React Router", /^react-router(-dom)?$/);
export const wouterAdapter = adapter("wouter", "wouter", /^wouter(-preact)?$/);

/** A route with its lists filled in: each names things in the file it's written in. */
interface Placed {
  r: CodeRoute;
  f: FileExtract;
  children: Placed[];
}
interface Group {
  f: FileExtract;
  in?: NodeId;
  routes: Placed[];
}
interface Above {
  id: NodeId;
  segs: string[];
  open?: true;
}
/** Whether routes written in its component show below it: `admin/*`, and any v5 route without `exact`. */
const holdsBelow = (p: Placed) => !!p.r.open || p.r.path?.endsWith("*") === true;

export function addCodeRoutes(ctx: GraphContext, router: "react-router" | "wouter" | "angular" | "vue-router" | "solid-router", links?: ReadonlyMap<NodeId, { via: "link"; href: string }[]>) {
  const { files, nodes, addEdge, rel, moduleId, declId } = ctx;
  const groups: Group[] = [];
  // (Angular) routes a module brings (`forChild`): under the route that loads it, else at the top
  const placed = new Set<CodeRouteItem[]>();
  for (const f of [...files.values()].sort((a, b) => a.absPath.localeCompare(b.absPath)))
    for (const u of f.codeRoutes?.used ?? []) {
      if (u.router !== router) continue;
      if (router === "angular" && u.in !== undefined) continue;
      const routes = place(ctx, f, u.routes, new Set(), placed);
      if (routes.length) groups.push({ f, in: u.in === undefined ? undefined : nodes[declId(f.absPath, u.in)] ? declId(f.absPath, u.in) : moduleId(f.absPath), routes });
    }
  if (router === "angular")
    for (const f of files.values())
      for (const u of f.codeRoutes?.used ?? []) {
        if (u.router !== "angular" || u.in === undefined || placed.has(u.routes)) continue;
        placed.add(u.routes);
        const routes = place(ctx, f, u.routes, new Set(), placed);
        if (routes.length) groups.push({ f, routes });
      }
  if (!groups.length) return;

  // `<Route path="admin/*" element={<Admin />}>` whose Admin has <Routes> of its own: those go under it
  const holders = new Map<NodeId, Above>();
  const below = new Set<NodeId>();
  const seek = (list: Placed[]) => {
    for (const p of list) {
      if (holdsBelow(p)) for (const id of componentsOf(ctx, p)) below.add(id);
      seek(p.children);
    }
  };
  for (const g of groups) seek(g.routes);

  const pages: { id: NodeId; segs: string[]; kind: RouteInfo["kind"]; name?: string }[] = [];
  const taken = new Map<string, NodeId | undefined>();
  const add = (p: Placed, g: Group, parent: Above | undefined, depth: number) => {
    if (depth > 40) return;
    const { f } = p;
    // Angular, Vue: `path: ""` is a layout with routes in it, else its parent's own page; a redirect is no place
    const empty = (router === "angular" || router === "vue-router") && p.r.path === "" && (!!parent || router === "angular");
    const r: CodeRoute = empty ? { ...p.r, path: undefined, ...(p.children.length ? {} : { index: true as const }) } : p.r;
    if (r.redirect !== undefined && !p.children.length) return;
    const path = r.path === undefined ? undefined : pathOf(ctx.textOf(f, r.path));
    const own = path ? path.split("/").filter(Boolean) : [];
    // an absolute path is the whole of it; else it goes below the parent's (whose `*` it takes the place of)
    const above = parent?.segs.at(-1) === "*" ? parent.segs.slice(0, -1) : (parent?.segs ?? []);
    const absolute = !!path?.startsWith("/") && (parent?.open || router === "vue-router" || (router === "react-router" ? above.every((s, i) => own[i] === s) : !parent));
    const segs = absolute ? own : [...above, ...own];
    const url = "/" + segs.join("/");
    const components = componentsOf(ctx, p);
    const component = components.at(-1);
    const holdsMore = p.children.length > 0 || (!!component && holdsBelow(p) && groups.some((x) => x.in === component && x !== g));
    const constant = r.path !== undefined && /^(\{[^{}]+\}|\[…\])$/.test(ctx.textOf(f, r.path)) && !components.length && !p.children.length;
    // nothing told about it: neither where it is nor what it shows (a helper that's handed its route)
    if (constant) return;
    const pathless = !r.index && !own.length && path !== "/" && path !== "";
    const label = pathless ? (nodes[component ?? ""]?.name ?? "layout") : r.index && parent ? "index" : undefined;
    const name = pathless ? `${url} (${label})` : url;
    // the same page at the same URL twice (one of two `<Switch>`es shows): one route
    let id: NodeId = `route:${label ? `${url} (${label})` : url}`;
    if (taken.has(id)) {
      if (!p.children.length && taken.get(id) === component) return;
      id = `${id} ${rel(f.absPath)}`;
      for (let n = 2, base = id; taken.has(id); n++) id = `${base}:${n}`;
    }
    taken.set(id, component);
    const at = (ref: CodeRef | undefined) => (ref ? projectNode(ctx, ctx.resolveRef(f, ref.local, ref.member)?.id) : undefined);
    const role = holdsMore ? "layout" : "page";
    const from = lazyFile(ctx, p);
    const exported = (...names: string[]) => (from ? names.filter((n) => from.exports.some((e) => e.exported === n)).map((n) => ctx.exportOf(from.absPath, n)).find(Boolean) : undefined);
    const byRole = {
      [role]: component,
      loading: at(r.loading),
      error: at(r.error) ?? exported("ErrorBoundary"),
      loader: at(r.loader) ?? exported("loader", "clientLoader"),
      action: at(r.action) ?? exported("action", "clientAction"),
      ...Object.fromEntries((r.guards ?? []).map((g, i) => [i ? `guard ${i + 1}` : "guard", at(g)])),
      ...Object.fromEntries((r.resolvers ?? []).map((g, i) => [i ? `resolver ${i + 1}` : "resolver", at(g)])),
    };
    const kind: RouteInfo["kind"] = holdsMore ? "segment" : "page";
    const last = own.at(-1) ?? "";
    nodes[id] = {
      id,
      kind: "route",
      name,
      filePath: rel(f.absPath),
      absPath: f.absPath,
      loc: { line: r.line, col: r.col },
      route: {
        router,
        url,
        segment: pathless ? label! : r.index ? "" : last,
        segmentKind: pathless ? "group" : r.index ? "static" : segmentKindOf(last),
        params: segs.flatMap((s) => (s === "*" ? ["*"] : [...s.matchAll(/:(\w+)/g)].map((m) => m[1]!))),
        kind,
        files: Object.fromEntries(Object.entries(byRole).filter(([, v]) => v)),
        parent: parent?.id,
        wrapper: components.at(-2),
        ...(g.in ? { in: g.in } : {}),
      },
    };
    if (!nodes[id]!.route!.wrapper) delete nodes[id]!.route!.wrapper;
    if (parent) addEdge({ from: parent.id, to: id, kind: "routeChild" });
    const file = component && (nodes[component]!.moduleId ?? component);
    addEdge({ from: id, to: file ?? moduleId(f.absPath), kind: "routeFile" });
    if (kind === "page") pages.push({ id, segs, kind, ...(r.name ? { name: r.name } : {}) });
    if (component && holdsBelow(p) && !holders.has(component)) holders.set(component, { id, segs, open: r.open });
    for (const c of p.children) add(c, g, { id, segs }, depth + 1);
  };
  let waiting = groups;
  while (waiting.length) {
    const ready = waiting.filter((g) => !g.in || !below.has(g.in) || holders.has(g.in));
    // (two that hold each other: as they come)
    for (const g of ready.length ? ready : waiting) for (const p of g.routes) add(p, g, g.in ? holders.get(g.in) : undefined, 0);
    waiting = ready.length ? waiting.filter((g) => !ready.includes(g)) : [];
  }
  matchNavigations(ctx, pages, links);
}

/** Fills in the lists of routes named (`...adminRoutes`), from whichever file they're written in. */
function place(ctx: GraphContext, f: FileExtract, items: CodeRouteItem[], seen: Set<string>, placed: Set<CodeRouteItem[]> = new Set()): Placed[] {
  return items.flatMap((i): Placed[] => {
    if (!("ref" in i)) return [{ r: i, f, children: [...(i.children ? place(ctx, f, i.children, seen, placed) : []), ...(i.below ? placeBelow(ctx, f, i.below, seen, placed) : [])] }];
    const o = ctx.originOf(f, i.ref) ?? defaultList(f, i.ref, ctx);
    const list = o && (own(o.f.codeRoutes?.lists, o.local) ?? undefined);
    const key = o && `${o.f.absPath}#${o.local}`;
    if (!list || seen.has(key!)) return [];
    return place(ctx, o.f, list, new Set([...seen, key!]), placed);
  });
}

/** `loadChildren: () => import("./admin")…`: the list of routes it names, or those of the module (and of its routing module). */
function placeBelow(ctx: GraphContext, f: FileExtract, below: NonNullable<CodeRoute["below"]>, seen: Set<string>, placed: Set<CodeRouteItem[]>): Placed[] {
  const to = f.imports.find((i) => i.specifier === below.specifier && i.resolved?.kind === "local")?.resolved;
  const g = to?.kind === "local" ? ctx.files.get(to.path) : undefined;
  const key = `${to?.kind === "local" ? to.path : ""}#${below.name ?? "default"}`;
  if (!g || seen.has(key)) return [];
  const next = new Set([...seen, key]);
  const e = g.exports.find((x) => x.exported === (below.name ?? "default"));
  const o = e?.local ? { f: g, local: e.local } : e?.from !== undefined ? ctx.originOf({ ...g, imports: [{ ...g.imports[e.from]!, type: "static", names: [{ imported: e.imported ?? "default", local: "x" }] }] }, "x") : undefined;
  const list = own((o?.f ?? g).codeRoutes?.lists, o?.local ?? "default");
  if (list) return place(ctx, o?.f ?? g, list, next, placed);
  // a module: its own `forChild`, and those of the modules it imports from the project
  const out: Placed[] = [];
  const visit = (h: FileExtract, depth: number) => {
    for (const u of h.codeRoutes?.used ?? []) {
      if (u.router !== "angular" || placed.has(u.routes)) continue;
      placed.add(u.routes);
      out.push(...place(ctx, h, u.routes, next, placed));
    }
    if (depth < 3) for (const d of h.decls) for (const name of d.angular?.imports ?? []) {
      const m = ctx.originOf(h, name);
      if (m && m.f !== h && m.f.decls.some((x) => x.local === m.local && x.angular?.type === "module")) visit(m.f, depth + 1);
    }
  };
  visit(o?.f ?? g, 0);
  return out;
}
const own = <T,>(r: Record<string, T> | undefined, key: string): T | undefined => (r && Object.hasOwn(r, key) ? r[key] : undefined);

/** `import adminRoutes from "./routes"` where the file's default export is the list itself (no name to export). */
function defaultList(f: FileExtract, local: string, ctx: GraphContext) {
  const imp = f.imports.find((i) => i.names.some((n) => n.local === local && n.imported === "default"))?.resolved;
  const g = imp?.kind === "local" ? ctx.files.get(imp.path) : undefined;
  return g?.codeRoutes?.lists?.default ? { f: g, local: "default" } : undefined;
}

/** A node that is the project's own code (a library's `<Navigate>`, `<Outlet>`, `<Suspense>` is nobody's page). */
function projectNode(ctx: GraphContext, id: NodeId | undefined): NodeId | undefined {
  const n = id ? ctx.nodes[id] : undefined;
  if (!n || n.kind === "external" || n.asset) return undefined;
  // `export default connect(…)(App)`: the file, as far as names go; the component is the one it wraps
  const f = n.kind === "module" && n.absPath ? ctx.files.get(n.absPath) : undefined;
  if (!f) return id;
  const components = f.decls.filter((d) => d.kind === "component").map((d) => d.local);
  const wrapped = own(f.wraps, "default")?.find((w) => components.includes(w)) ?? (components.length === 1 ? components[0] : undefined);
  return wrapped ? ctx.declId(f.absPath, wrapped) : id;
}

const lazyFile = (ctx: GraphContext, p: Placed): FileExtract | undefined => {
  const to = p.r.lazy && p.f.imports.find((i) => i.specifier === p.r.lazy!.specifier && i.resolved?.kind === "local")?.resolved;
  return to?.kind === "local" ? ctx.files.get(to.path) : undefined;
};

/** A route's components of the project's, from the outermost: what's around the page, then the page. */
function componentsOf(ctx: GraphContext, p: Placed): NodeId[] {
  const g = lazyFile(ctx, p);
  if (g) {
    const names = [p.r.lazy!.name, "Component", "default"].filter((n): n is string => !!n);
    const found = names.filter((n) => g.exports.some((e) => e.exported === n)).map((n) => projectNode(ctx, ctx.exportOf(g.absPath, n))).find(Boolean);
    return [found ?? ctx.moduleId(g.absPath)];
  }
  return (p.r.chain ?? []).flatMap((c) => projectNode(ctx, ctx.resolveRef(p.f, c.local, c.member)?.id) ?? []);
}

/** A path in React Router's syntax: v5's and wouter's own (`:id(\\d+)`, `/*?`) read the same; a constant that couldn't be read is a parameter by its name. */
function pathOf(text: string): string {
  return text
    // Vue's `/:pathMatch(.*)*`: whatever is left; `:ids+`, `:ids*`: a parameter
    .replace(/:\w+\(\.\*\)\*?$/, "*")
    .replace(/(:\w+(?:\([^)]*\))?)[+*](?=\/|$)/g, "$1")
    .replace(/(:\w+)\((?:[^()]|\([^()]*\))*\)/g, "$1")
    .replace(/\*\?$/, "*")
    .replace(/:\{([^{}]+)\}/g, "{$1}")
    .replace(/\{([^{}]+)\}/g, (_, name: string) => `:${name.split(".").at(-1)}`)
    .replaceAll("[…]", ":param");
}

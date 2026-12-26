import { basename, join, relative } from "node:path";
import type { FileRole, NodeId, RouteInfo, SegmentKind } from "@pervidere/schema";
import type { FileExtract, RouteConfigEntry } from "../../extract/types.ts";
import { clientAppBoundaries } from "../boundary.ts";
import type { FrameworkAdapter, GraphContext, ProjectProbe } from "../types.ts";

/**
 * React Router (framework mode, v7+) and Remix (v2): routes from `app/routes.ts` (`route`, `index`,
 * `layout`, `prefix`, `flatRoutes()`) or, with no config (Remix), the file-named routes of
 * `app/routes` — dots nest, `_index`, `$param`, `($optional)`, `$` splat, `_pathless`, `trailing_`
 * escapes nesting, `[.]` escapes, `folder/route.tsx`. Every route sits under `app/root.tsx`. A route
 * module without a default export is a resource route (an API: loader → GET, action → POST).
 * Boundaries: `.server` files on the server, route modules on both sides, the rest in the browser.
 */
export type ReactRouterFeatures = {
  flavor: "react-router" | "remix";
  /** The app directory (`appDirectory`, default app/), absolute. */
  appDir: string;
};

export const reactRouterAdapter: FrameworkAdapter<ReactRouterFeatures> = {
  id: "react-router",
  name: "React Router",
  version: 1,
  detect: detectReactRouter,
  label: (f) => f.flavor,
  boundaries: (ctx, f) => {
    clientAppBoundaries(ctx, (file) => SERVER_FILE.test(file.absPath));
    // a route module holds its loader / action (server) and its component (both): shared
    for (const file of routeModules(ctx, f)) {
      const mid = ctx.moduleId(file.absPath);
      if (SERVER_FILE.test(file.absPath) || CLIENT_FILE.test(file.absPath)) continue;
      ctx.nodes[mid]!.moduleType = "shared";
      for (const d of file.decls) if (ctx.nodes[`${mid}#${d.local}`]) ctx.nodes[`${mid}#${d.local}`]!.moduleType = "shared";
    }
  },
  graph: (ctx, f) => addRoutes(ctx, f),
};

const SERVER_FILE = /\.server\.[cm]?[jt]sx?$/;
const CLIENT_FILE = /\.client\.[cm]?[jt]sx?$/;
const SCRIPT = /\.[cm]?[jt]sx?$/;

function detectReactRouter(p: ProjectProbe): ReactRouterFeatures | undefined {
  const rr = !!p.deps["@react-router/dev"] || p.exists("react-router.config.ts") || p.exists("react-router.config.js");
  const remix = !rr && (!!p.deps["@remix-run/dev"] || !!p.deps["@remix-run/react"]);
  if (!rr && !remix) return undefined;
  let dir = "app";
  for (const name of ["react-router.config.ts", "react-router.config.js", "vite.config.ts", "vite.config.js", "vite.config.mts"]) {
    const m = /appDirectory\s*:\s*["'`]([^"'`]+)["'`]/.exec(p.readText(name) ?? "");
    if (m) {
      dir = m[1]!.replace(/^\.\//, "").replace(/\/$/, "");
      break;
    }
  }
  if (!p.exists(dir)) return undefined;
  return { flavor: rr ? "react-router" : "remix", appDir: join(p.rootDir, dir) };
}

/** A route as the router builds it. */
interface RouteDef {
  /** The router's id: the module path under the app directory without its extension (`routes/concerts.$city`), `root`. */
  id: string;
  file: string;
  /** Its own path below its parent's, as React Router writes it (`concerts/:city`, `*`, `:lang?`); none: pathless. */
  path?: string;
  index?: boolean;
  /** As written, to name a pathless route (`_auth`, a layout file's name). */
  label?: string;
  children: RouteDef[];
}

const fileIn = (ctx: GraphContext, base: string): FileExtract | undefined => {
  for (const ext of [".tsx", ".ts", ".jsx", ".js", ".mts", ".mjs"]) {
    const f = ctx.files.get(base + ext);
    if (f) return f;
  }
  return undefined;
};

/** The route tree: root.tsx over the config's routes (or the file-named ones). */
function routeTree(ctx: GraphContext, f: ReactRouterFeatures): RouteDef[] {
  const idOf = (abs: string) => relative(f.appDir, abs).replace(SCRIPT, "");
  const config = fileIn(ctx, join(f.appDir, "routes"))?.routeConfig;
  const fromConfig = (list: RouteConfigEntry[]): RouteDef[] =>
    list.flatMap((c): RouteDef[] => {
      if (c.kind === "flat") return flatRoutes(ctx, f, c.rootDirectory ?? "routes", c.ignored);
      const abs = join(f.appDir, c.file);
      const id = c.id ?? idOf(abs);
      if (c.kind === "index") return [{ id, file: abs, index: true, path: c.path || undefined, children: [] }];
      return [{ id, file: abs, path: c.kind === "layout" ? undefined : c.path || undefined, label: basename(c.file).replace(SCRIPT, ""), children: c.children ? fromConfig(c.children) : [] }];
    });
  const routes = config ? fromConfig(config) : flatRoutes(ctx, f, "routes");
  const root = fileIn(ctx, join(f.appDir, "root"));
  return root ? [{ id: "root", file: root.absPath, children: routes }] : routes;
}

/** Splits a flat route name at its dots, keeping `[…]` escapes whole. */
function splitName(name: string): string[] {
  const out: string[] = [];
  let cur = "";
  let depth = 0;
  for (const ch of name) {
    if (ch === "[") depth++;
    else if (ch === "]") depth = Math.max(0, depth - 1);
    if (ch === "." && depth === 0) {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  out.push(cur);
  return out;
}

/** A flat-route segment as a URL segment in React Router's syntax; undefined: not in the URL (`_index`, `_pathless`). */
function urlSegment(raw: string): string | undefined {
  if (raw === "_index") return undefined;
  if (raw.startsWith("_") && !raw.startsWith("_[")) return undefined;
  let s = raw.endsWith("_") && !raw.endsWith("[_]") ? raw.slice(0, -1) : raw;
  const optional = /^\((.*)\)$/.exec(s);
  if (optional) s = optional[1]!;
  let seg: string;
  if (s === "$") seg = "*";
  else if (s.startsWith("$")) seg = `:${s.slice(1)}`;
  else seg = s;
  seg = seg.replace(/\[([^\]]*)\]/g, "$1");
  return optional ? `${seg}?` : seg;
}

/** The file-named routes of a folder under the app directory (`routes`), nested by their names. */
function flatRoutes(ctx: GraphContext, f: ReactRouterFeatures, folder: string, ignored?: string[]): RouteDef[] {
  const dir = join(f.appDir, folder);
  const skip = (ignored ?? []).map((g) => new Bun.Glob(g));
  const byName = new Map<string, string>();
  for (const file of ctx.files.values()) {
    if (!file.absPath.startsWith(dir + "/")) continue;
    const rel = file.absPath.slice(dir.length + 1);
    if (skip.some((g) => g.match(rel))) continue;
    const parts = rel.split("/");
    if (parts.length === 1) byName.set(parts[0]!.replace(SCRIPT, ""), file.absPath);
    else if (parts.length === 2 && /^route\.[cm]?[jt]sx?$/.test(parts[1]!)) byName.set(parts[0]!, file.absPath);
  }
  const names = [...byName.keys()].sort();
  const defs = new Map<string, RouteDef>();
  const top: RouteDef[] = [];
  for (const name of names) {
    const segs = splitName(name);
    // the parent: the longest other name that starts this one's segments (`_index` is no parent)
    let parent: string | undefined;
    for (let k = segs.length - 1; k > 0; k--) {
      const p = segs.slice(0, k).join(".");
      if (byName.has(p) && !p.endsWith("_index")) {
        parent = p;
        break;
      }
    }
    const own = segs.slice(parent ? splitName(parent).length : 0);
    const url = own.map(urlSegment).filter((s): s is string => s !== undefined);
    const def: RouteDef = { id: `${folder}/${name}`, file: byName.get(name)!, path: url.length ? url.join("/") : undefined, index: segs.at(-1) === "_index", label: own.at(-1), children: [] };
    defs.set(name, def);
    (parent ? defs.get(parent)!.children : top).push(def);
  }
  return top;
}

/** Every route module of the project (root included). */
function routeModules(ctx: GraphContext, f: ReactRouterFeatures): FileExtract[] {
  const out: FileExtract[] = [];
  const visit = (r: RouteDef) => {
    const file = ctx.files.get(r.file);
    if (file) out.push(file);
    r.children.forEach(visit);
  };
  routeTree(ctx, f).forEach(visit);
  return out;
}

export const segmentKindOf = (seg: string): SegmentKind => (seg === "*" ? "catchAll" : seg.endsWith("?") ? "optional" : seg.startsWith(":") ? "dynamic" : "static");
const paramName = (seg: string) => (seg === "*" ? "*" : seg.startsWith(":") ? seg.slice(1).replace(/\?$/, "") : undefined);

function addRoutes(ctx: GraphContext, f: ReactRouterFeatures) {
  const { nodes, addEdge, moduleId, rel } = ctx;
  const tree = routeTree(ctx, f);
  const pages: { id: NodeId; segs: string[]; kind: RouteInfo["kind"] }[] = [];
  const HTTP: Record<string, string> = { loader: "GET", action: "POST" };
  const setRole = (file: FileExtract, role: FileRole) => {
    const mid = moduleId(file.absPath);
    nodes[mid]!.role = role;
    for (const d of file.decls) {
      const n = nodes[`${mid}#${d.local}`];
      if (n?.exportNames?.includes("default")) n.role = role;
    }
  };
  const visit = (r: RouteDef, parent: { id: NodeId; segs: string[] } | undefined, depth: number) => {
    if (depth > 40) return;
    const file = ctx.files.get(r.file);
    if (!file) return;
    const own = r.path ? r.path.split("/").filter(Boolean) : [];
    const segs = [...(parent?.segs ?? []), ...own];
    const url = "/" + segs.join("/");
    const isRoot = r.id === "root";
    const hasDefault = file.exports.some((e) => e.exported === "default");
    const kind: RouteInfo["kind"] = !hasDefault && !isRoot ? "api" : r.children.length || isRoot ? "segment" : "page";
    const role: FileRole = kind === "api" ? "route" : kind === "page" ? "page" : "layout";
    const last = own.at(-1) ?? "";
    const pathless = !isRoot && !r.index && !own.length;
    const id = `route:${r.id}`;
    const methods = kind === "api" ? file.exports.map((e) => HTTP[e.exported]).filter((m): m is string => !!m) : undefined;
    nodes[id] = {
      id,
      kind: "route",
      name: isRoot ? "root" : pathless ? `${url} (${r.label ?? basename(r.file)})` : url,
      filePath: rel(r.file),
      absPath: r.file,
      route: {
        router: "react-router",
        url,
        segment: isRoot || r.index ? "" : pathless ? (r.label ?? "") : last,
        segmentKind: isRoot ? "root" : pathless ? "group" : r.index ? "static" : segmentKindOf(last),
        params: segs.map(paramName).filter((p): p is string => !!p),
        kind,
        files: { [role]: moduleId(r.file) },
        methods: methods?.length ? methods : undefined,
        parent: parent?.id,
      },
    };
    setRole(file, role);
    if (parent) addEdge({ from: parent.id, to: id, kind: "routeChild" });
    addEdge({ from: id, to: moduleId(r.file), kind: "routeFile" });
    if (kind !== "segment") pages.push({ id, segs, kind });
    for (const c of r.children) visit(c, { id, segs }, depth + 1);
  };
  for (const r of tree) visit(r, undefined, 0);
  if (!pages.length) return;
  matchNavigations(ctx, pages);
}

/** How specific a route is, segment by segment: static over dynamic over optional over splat. */
const score = (segs: string[]) => segs.reduce((n, s) => n + (s === "*" ? 0 : s.endsWith("?") ? 1 : s.startsWith(":") ? 2 : 4), 0);

/** Whether a route's segments take a path (`[…]`: a computed part, fills only dynamic segments). */
function takes(route: string[], path: string[], i = 0, j = 0): boolean {
  if (i === route.length) return j === path.length;
  const seg = route[i]!;
  if (seg === "*") return true;
  if (seg.endsWith("?")) {
    const base = seg.slice(0, -1);
    if (takes(route, path, i + 1, j)) return true;
    if (j >= path.length) return false;
    if (!base.startsWith(":") && base !== path[j]) return false;
    return takes(route, path, i + 1, j + 1);
  }
  if (j >= path.length) return false;
  if (!seg.startsWith(":") && seg !== path[j]) return false;
  return takes(route, path, i + 1, j + 1);
}

/** Every declaration's navigations matched to routes: navigates / fetches / revalidates edges. */
export function matchNavigations(ctx: GraphContext, routes: { id: NodeId; segs: string[]; kind: RouteInfo["kind"]; name?: string }[], more?: ReadonlyMap<NodeId, { via: "link"; href: string }[]>) {
  routes.sort((a, b) => score(b.segs) - score(a.segs) || b.segs.length - a.segs.length);
  const match = (href: string, api: boolean) => {
    // (Vue Router: a link by the route's name)
    if (href.startsWith("name:")) return routes.find((r) => r.name === href.slice(5))?.id;
    const path = href.split("/").filter(Boolean).map((p) => (p.includes("[…]") ? "[…]" : decodeURIComponent(p)));
    return routes.find((r) => (api ? r.kind === "api" : r.kind === "page") && takes(r.segs, path))?.id;
  };
  for (const file of ctx.files.values()) {
    for (const d of file.decls) {
      const did = ctx.declId(file.absPath, d.local);
      const all = [...(d.navigations ?? []), ...(more?.get(did) ?? [])];
      if (!all.length) continue;
      const node = ctx.nodes[did];
      if (!node) continue;
      node.navigations = all.map((n) => {
        // a form or fetcher posts to a route's action: a page's or a resource route's
        const route = n.via === "fetch" ? (match(n.href, true) ?? match(n.href, false)) : (match(n.href, false) ?? match(n.href, true));
        if (route) {
          const kind = n.via === "fetch" ? "fetches" : n.via === "revalidate" ? "revalidates" : "navigates";
          ctx.addEdge({ from: did, to: route, kind, href: n.href, via: n.via }, `${kind}\0${did}\0${route}\0${n.via}`);
        }
        return route ? { ...n, route } : n;
      });
    }
  }
}


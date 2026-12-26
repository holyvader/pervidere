import type { FileRole, NodeId, RouteInfo, SegmentKind } from "@pervidere/schema";
import type { FileExtract } from "../../extract/types.ts";
import { clientAppBoundaries } from "../boundary.ts";
import { matchNavigations } from "../react-router/index.ts";
import type { FrameworkAdapter, GraphContext } from "../types.ts";

/**
 * Expo Router: the files of `app/` (or `src/app/`) are the routes, named as Next.js names them
 * (`[id]`, `[...rest]`, `(tabs)`), a folder's `_layout` around what's in it. `+api` files are
 * endpoints (a method per export) and run on the server, `+not-found` is its folder's not-found page.
 * An app folder is known by a `_layout` that imports expo-router, so one inside a monorepo is found too.
 */
export const expoRouterAdapter: FrameworkAdapter<{ declared: boolean }> = {
  id: "expo-router",
  name: "Expo Router",
  version: 1,
  detect: (p) => ({ declared: !!p.deps["expo-router"] }),
  listed: (f) => f.declared,
  label: (f) => (f.declared ? "expo" : undefined),
  boundaries: (ctx) => {
    const apps = appDirs(ctx.files);
    clientAppBoundaries(ctx, (f) => API.test(f.absPath) && apps.some((a) => f.absPath.startsWith(`${a}/`)));
  },
  graph: (ctx) => {
    const apps = appDirs(ctx.files);
    for (const dir of apps) addExpoRoutes(ctx, dir, apps.length > 1);
  },
};

const SCRIPT = /\.[cm]?[jt]sx?$/;
const API = /\+api\.[cm]?[jt]sx?$/;
const PLATFORM = /\.(web|ios|android|native)$/;
const METHODS = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/;

function appDirs(files: Map<string, FileExtract>): string[] {
  const dirs = new Set<string>();
  for (const f of files.values()) {
    if (!/\/_layout(\.\w+)?\.[cm]?[jt]sx?$/.test(f.absPath) || !f.imports.some((i) => /^expo-router(\/|$)/.test(i.specifier))) continue;
    // the outermost: a (group)'s layout sits in the same app folder
    const parts = f.absPath.split("/");
    const at = parts.lastIndexOf("app", parts.length - 2);
    if (at > 0) dirs.add(parts.slice(0, at + 1).join("/"));
  }
  return [...dirs].filter((d) => ![...dirs].some((o) => o !== d && d.startsWith(`${o}/`))).sort();
}

const kindOf = (seg: string): SegmentKind => (/^\(.*\)$/.test(seg) ? "group" : /^\[\.\.\./.test(seg) ? "catchAll" : /^\[/.test(seg) ? "dynamic" : "static");

function addExpoRoutes(ctx: GraphContext, dir: string, many: boolean) {
  const { files, nodes, addEdge, moduleId, rel } = ctx;
  // one route a name: `index.web.tsx` stands in for `index.tsx` on the web
  const byName = new Map<string, FileExtract>();
  for (const f of files.values()) {
    if (!f.absPath.startsWith(`${dir}/`)) continue;
    const name = f.absPath.slice(dir.length + 1).replace(SCRIPT, "");
    const base = name.replace(PLATFORM, "");
    if (name === base || !byName.has(base)) byName.set(base, f);
  }
  const names = [...byName.keys()].sort();
  const layouts = new Set(names.filter((n) => /(^|\/)_layout$/.test(n)).map((n) => n.replace(/\/?_layout$/, "")));
  const idOf = (path: string) => `route:${many ? `${rel(dir)}/` : "/"}${path}`;
  const around = (folder: string): string | undefined => {
    for (let d: string | undefined = folder; d !== undefined; d = d === "" ? undefined : d.includes("/") ? d.slice(0, d.lastIndexOf("/")) : "") if (layouts.has(d)) return d;
    return undefined;
  };
  const above = (folder: string) => (folder === "" ? undefined : around(folder.includes("/") ? folder.slice(0, folder.lastIndexOf("/")) : ""));
  const setRole = (f: FileExtract, role: FileRole) => {
    nodes[moduleId(f.absPath)]!.role = role;
    for (const d of f.decls) {
      const n = nodes[`${moduleId(f.absPath)}#${d.local}`];
      if (n?.exportNames?.includes("default")) n.role = role;
    }
  };
  const put = (id: NodeId, f: FileExtract, segs: string[], parent: string | undefined, info: Pick<RouteInfo, "kind" | "files" | "methods">, index: boolean, folder: string) => {
    const shown = segs.filter((s) => kindOf(s) !== "group");
    const url = "/" + shown.join("/");
    const last = segs.at(-1) ?? "";
    const group = !index && kindOf(last) === "group";
    nodes[id] = {
      id,
      kind: "route",
      name: folder === "" && info.kind === "segment" ? "root" : group ? `${url} ${last}` : url,
      filePath: rel(f.absPath),
      absPath: f.absPath,
      route: {
        router: "expo",
        url,
        segment: index ? "" : last,
        segmentKind: folder === "" && info.kind === "segment" ? "root" : index ? "static" : kindOf(last),
        params: shown.flatMap((s) => /^\[(?:\.\.\.)?(.+)\]$/.exec(s)?.[1] ?? []),
        ...info,
        parent: parent === undefined ? undefined : idOf(parent ? `${parent}/_layout` : "_layout"),
      },
    };
    if (parent !== undefined) addEdge({ from: idOf(parent ? `${parent}/_layout` : "_layout"), to: id, kind: "routeChild" });
    addEdge({ from: id, to: moduleId(f.absPath), kind: "routeFile" });
  };
  const pages: { id: NodeId; segs: string[]; kind: RouteInfo["kind"] }[] = [];
  // the layouts first: what's in their folders goes under them
  for (const name of names) {
    if (!/(^|\/)_layout$/.test(name)) continue;
    const folder = name.replace(/\/?_layout$/, "");
    const f = byName.get(name)!;
    setRole(f, "layout");
    put(idOf(name), f, folder.split("/").filter(Boolean), above(folder), { kind: "segment", files: { layout: moduleId(f.absPath) } }, false, folder);
  }
  for (const name of names) {
    const parts = name.split("/");
    const file = parts.at(-1)!;
    const folder = parts.slice(0, -1).join("/");
    const f = byName.get(name)!;
    if (file === "_layout") continue;
    const parent = around(folder);
    if (file === "+not-found") {
      const at = parent === undefined ? undefined : nodes[idOf(parent ? `${parent}/_layout` : "_layout")]?.route;
      if (at) at.files["not-found"] = moduleId(f.absPath);
      setRole(f, "not-found");
      continue;
    }
    const api = file.endsWith("+api");
    // (`+html`, `+middleware`, `+native-intent`: settings, not places)
    if (!api && file.startsWith("+")) continue;
    if (!api && !f.exports.some((e) => e.exported === "default")) continue;
    const own = file.replace(/\+api$/, "");
    const segs = [...parts.slice(0, -1), ...(own === "index" ? [] : [own])];
    const methods = api ? f.exports.map((e) => e.exported).filter((e) => METHODS.test(e)) : undefined;
    const role: FileRole = api ? "route" : "page";
    setRole(f, role);
    put(idOf(name), f, segs, api ? undefined : parent, { kind: api ? "api" : "page", files: { [role]: moduleId(f.absPath) }, ...(methods?.length ? { methods } : {}) }, own === "index", folder);
    pages.push({ id: idOf(name), segs: segs.filter((s) => kindOf(s) !== "group").map((s) => s.replace(/^\[\.\.\..*\]$/, "*").replace(/^\[(.+)\]$/, ":$1")), kind: api ? "api" : "page" });
  }
  if (pages.length) matchNavigations(ctx, pages);
}

import type { ApiCall, NodeId, RouteInfo } from "@pervidere/schema";
import type { CodeRef, FileExtract, RawServerCall, ServerHandler, ServerTarget } from "../../extract/types.ts";
import { markModuleTypes } from "../boundary.ts";
import { segmentKindOf } from "../react-router/index.ts";
import type { FrameworkAdapter, GraphContext } from "../types.ts";

/**
 * Express, Fastify, Hono, Koa (and routers shaped like them): every endpoint is an API route with its
 * method, its full path (through `app.use("/api", router)`, plugins' prefixes, `basePath`), its handler
 * and the middlewares in front of it. Always active, like the code routers: a monorepo may keep the
 * dependency below the folder scanned.
 */
const LIBS = [
  ["express", "Express", /^express$/],
  ["fastify", "Fastify", /^fastify$/],
  ["hono", "Hono", /^hono$/],
  ["koa", "Koa", /^koa$/],
  ["elysia", "Elysia", /^elysia$/],
] as const;
const UI = /^(react|vue|svelte|@angular\/core|solid-js|preact|next|nuxt)$/;

const adapterOf = ([id, name, dep]: (typeof LIBS)[number]): FrameworkAdapter<{ declared: boolean; only: boolean }> => ({
  id,
  name,
  version: 1,
  detect: (p) => {
    const deps = Object.keys(p.deps);
    return deps.some((d) => dep.test(d)) ? { declared: true, only: !deps.some((d) => UI.test(d)) } : undefined;
  },
  label: (f) => (f.only ? id : undefined),
});
/** One per library, for what the project is said to be; the endpoints are `backendAdapter`'s. */
export const backendLibraries = LIBS.map(adapterOf);

export const backendAdapter: FrameworkAdapter<{ only: boolean }> = {
  id: "backend",
  name: "Backend",
  version: 1,
  detect: (p) => ({ only: Object.keys(p.deps).some((d) => LIBS.some(([, , dep]) => dep.test(d))) && !Object.keys(p.deps).some((d) => UI.test(d)) }),
  listed: () => false,
  serverFile: (f, _features, ctx) => {
    const s = f.server;
    return !!s && !isTest(ctx.rel(f.absPath)) && Object.values(s.routers).some((r) => r.lib || r.serves);
  },
  graph: (ctx, features) => {
    // nothing here runs in a browser
    if (features.only) markModuleTypes(ctx, new Set(ctx.files.keys()), new Set());
    addEndpoints(ctx);
  },
};

const isTest = (path: string) => /\.(test|spec|e2e)\.[cm]?[jt]sx?$|(^|\/)(__tests__|__mocks__|tests?|e2e)\//.test(path);
const own = <T,>(r: Record<string, T> | undefined, key: string): T | undefined => (r && Object.hasOwn(r, key) ? r[key] : undefined);

interface Router {
  f: FileExtract;
  key: string;
  lib?: string;
  prefix?: string;
  serves: boolean;
  /** A maker's (`createRouter()`): what the maker put on it comes first. */
  made?: Router;
  calls: { f: FileExtract; c: RawServerCall; at: string }[];
}
type Found = { router: Router } | { fn: FileExtract; name: string } | undefined;
interface Use {
  segs: string[];
  id: NodeId;
}

const segsOf = (path: string) => path.split("/").filter(Boolean);
/** A path the way routes are written here: `:id`, `*`. */
export const pathOf = (text: string): string =>
  text
    .replace(/\{\*?\w*\}$|\*\w+$|\(\.\*\)$|\/\*\w*\??$/, (m) => (/^\{\w+\}$/.test(m) ? m : m.startsWith("/") ? "/*" : "*"))
    .replace(/(:\w+)(?:\{[^/]*\}|\((?:[^()]|\([^()]*\))*\))/g, "$1")
    .replace(/(:\w+)[+*]/g, "$1")
    .replace(/\{\/(:\w+)\}/g, "/$1?")
    .replace(/\{([^{}]+)\}/g, (_, name: string) => `:${name.split(".").at(-1)}`)
    .replaceAll("[…]", ":param");

function addEndpoints(ctx: GraphContext) {
  const { files, nodes, addEdge, rel, moduleId } = ctx;
  const list = [...files.values()].filter((f) => f.server && !isTest(rel(f.absPath))).sort((a, b) => a.absPath.localeCompare(b.absPath));
  if (!list.length) {
    if (ctx.endpoints.length) linkRequests(ctx, ctx.endpoints);
    return;
  }

  const routers = new Map<string, Router | undefined>();
  /** A name in a file → the router or the function it is. */
  const find = (f: FileExtract, ref: CodeRef, depth = 0): Found => {
    const name = ref.member ? `${ref.local}.${ref.member}` : ref.local;
    const here = foundAt(f, name, depth);
    if (here) return here;
    const o = ctx.originOf(f, ref.local, ref.member) ?? undefined;
    if (o && !o.ns && (o.f !== f || o.local !== name)) return foundAt(o.f, o.local, depth);
    // a class's, written elsewhere (`new App().app`, `Users.register`)
    const c = ref.member ? ctx.originOf(f, ref.local) : undefined;
    return c && !c.ns ? foundAt(c.f, `${c.local}.${ref.member}`, depth) : undefined;
  };
  const foundAt = (f: FileExtract, name: string, depth: number): Found => {
    const key = own(f.server?.vars, name);
    const router = key === undefined ? undefined : routerAt(f, key, depth + 1);
    if (router) return { router };
    if (own(f.server?.params, name) || own(f.server?.returns, name) || f.decls.some((d) => d.local === name && d.kind !== "type")) return { fn: f, name };
    return undefined;
  };
  const routerAt = (f: FileExtract, key: string, depth = 0): Router | undefined => {
    const id = `${f.absPath}\0${key}`;
    if (routers.has(id)) return routers.get(id);
    const raw = f.server?.routers[key];
    if (!raw || depth > 20) return undefined;
    routers.set(id, undefined);
    let r: Router | undefined;
    if (raw.on !== undefined) r = routerAt(f, raw.on, depth + 1);
    else if (raw.from) {
      const to = find(f, raw.from, depth + 1);
      if (to && "router" in to) r = raw.made ? undefined : to.router;
      else if (to && raw.made) {
        const back = own(to.fn.server?.returns, to.name);
        const made = back === undefined ? undefined : routerAt(to.fn, back, depth + 1);
        // a function handed its router hands the same one back
        if (made) r = { f, key, lib: made.lib, serves: made.serves, made, calls: [], ...(raw.prefix ? { prefix: raw.prefix } : {}) };
      }
    } else r = { f, key, ...(raw.lib ? { lib: raw.lib } : {}), serves: !!raw.serves, calls: [] };
    // a constant's own prefix, set wherever it's written
    if (r && raw.prefix !== undefined && r.f === f && r.key === key) r.prefix = ctx.textOf(f, raw.prefix);
    routers.set(id, r);
    return r;
  };
  /** A sub-router's path within its own. */
  const under = (f: FileExtract, key: string): string => {
    const raw = f.server!.routers[key];
    return raw?.on !== undefined ? join(under(f, raw.on), ctx.textOf(f, raw.at ?? "")) : "";
  };
  for (const f of list) for (const key of Object.keys(f.server!.routers)) routerAt(f, key);
  for (const f of list)
    for (const c of f.server!.calls) {
      const r = routerAt(f, c.on);
      if (!r) continue;
      r.calls.push({ f, c, at: under(f, c.on) });
      if (f.server!.routers[c.on]!.serves) r.serves = true;
    }

  /** What's put on a router: another one (`own`: with a prefix of its own), or its own calls made by a function it's handed to. */
  const targetOf = (f: FileExtract, t: ServerTarget): Router | undefined => {
    if (t.key !== undefined) {
      const r = routerAt(f, t.key);
      if (r) return r;
    }
    let to = t.ref ? find(f, t.ref) : undefined;
    if (t.file) {
      const at = f.imports.find((i) => i.specifier === t.file && i.resolved?.kind === "local")?.resolved;
      const g = at?.kind === "local" ? files.get(at.path) : undefined;
      const e = g?.exports.find((x) => x.exported === "default")?.local;
      to = g && e ? foundAt(g, e, 0) : undefined;
    }
    if (!to) return undefined;
    if ("router" in to) return to.router;
    const key = own(to.fn.server?.params, to.name)?.[t.arg ?? 0];
    return key === undefined ? undefined : routerAt(to.fn, key);
  };

  /** A handler or a middleware → the project's own code it is, and the method when it's a class's. */
  const handlerOf = (f: FileExtract, h: ServerHandler | undefined): { id: NodeId; member?: string } | undefined => {
    for (const ref of h?.refs ?? []) {
      const t = ctx.resolveRef(f, ref.local, ref.member);
      const n = t && nodes[t.id];
      if (!n || n.kind === "external" || n.kind === "type" || n.asset) continue;
      const o = ref.member ? ctx.originOf(f, ref.local, ref.member) : undefined;
      const direct = o && !o.ns ? nodes[ctx.declId(o.f.absPath, o.local)] : undefined;
      if (n.kind === "module") {
        if (direct && direct.kind !== "type") return { id: direct.id };
        continue;
      }
      const owner = ref.member ? ctx.methodOwner(n.id, ref.member) : undefined;
      if (owner) return { id: owner, member: ref.member };
      if (direct && direct.kind !== "type") return { id: direct.id };
      if (!ref.member || n.name === ref.member || n.exportNames?.includes(ref.member)) return { id: n.id };
    }
    return undefined;
  };

  // Fastify's autoload: a file of a `routes` folder is a plugin, its folders the prefix
  const autoload = list.some((f) => f.imports.some((i) => i.specifier === "@fastify/autoload" || i.specifier === "fastify-autoload"));
  const autoPrefix = (f: FileExtract): string | undefined => {
    const said = own(f.consts, "autoPrefix");
    if (autoload && said) return said;
    const m = autoload ? /(?:^|\/)routes\/(.*)$/.exec(rel(f.absPath)) : null;
    return m ? "/" + m[1]!.split("/").slice(0, -1).map((s) => s.replace(/^_/, ":")).join("/") : undefined;
  };

  const placed = new Set<Router>();
  const mark = (r: Router, from: Router, seen = new Set<Router>()) => {
    if (r === from || seen.has(r)) return;
    placed.add(r);
  };
  for (const r of new Set(routers.values())) {
    if (!r) continue;
    if (r.made) placed.add(r.made);
    for (const { f, c } of r.calls) {
      const to = c.mount && targetOf(f, c.mount);
      if (to) mark(to, r);
    }
  }

  const taken = new Set<NodeId>();
  const { endpoints } = ctx;
  const put = (f: FileExtract, c: RawServerCall, router: Router, methods: string[], segs: string[], uses: NodeId[]) => {
    const url = "/" + segs.join("/");
    const how = methods.join(", ");
    let id: NodeId = `route:${how} ${url}`;
    if (taken.has(id)) {
      // the same one through another way (a function called twice)
      if (nodes[id]!.absPath === f.absPath && nodes[id]!.loc!.line === c.line) return;
      id = `${id} ${rel(f.absPath)}`;
      for (let n = 2, base = id; taken.has(id); n++) id = `${base}:${n}`;
    }
    taken.add(id);
    const own = (c.handlers ?? []).map((h) => handlerOf(f, h));
    const handler = own.at(-1);
    const before = [...new Set([...uses, ...own.slice(0, -1).flatMap((h) => h?.id ?? [])])].filter((x) => x !== handler?.id);
    const last = segs.at(-1) ?? "";
    const route: RouteInfo = {
      router: router.lib ?? "express",
      url,
      segment: last,
      segmentKind: segmentKindOf(last),
      params: segs.flatMap((s) => (s === "*" ? ["*"] : [...s.matchAll(/:(\w+)/g)].map((m) => m[1]!))),
      kind: "api",
      files: { ...(handler ? { route: handler.id } : {}), ...Object.fromEntries(before.map((m, i) => [i ? `middleware ${i + 1}` : "middleware", m])) },
      methods,
      ...(handler?.member ? { member: handler.member } : {}),
    };
    nodes[id] = { id, kind: "route", name: `${how} ${url}`, filePath: rel(f.absPath), absPath: f.absPath, loc: { line: c.line, col: c.col }, route };
    addEdge({ from: id, to: handler ? (nodes[handler.id]!.moduleId ?? handler.id) : moduleId(f.absPath), kind: "routeFile" });
    for (const method of methods) endpoints.push({ id, method, segs });
  };

  const emit = (r: Router, base: string[], uses: Use[], stack: Router[]) => {
    if (stack.includes(r) || stack.length > 30) return;
    const deeper = [...stack, r];
    const at = [...base, ...segsOf(pathOf(r.prefix ?? ""))];
    const before = [...uses];
    const read = (x: Router) => {
      if (x.made) read(x.made);
      for (const { f, c, at: sub } of x.calls) {
        const paths = (c.paths.length ? c.paths : [""]).map((p) => [...at, ...segsOf(pathOf(join(sub, ctx.textOf(f, p))))]);
        if (c.methods) {
          const spec = c.spec && specOf(ctx, f, c.spec);
          if (c.spec && !spec) continue;
          const all = spec ? [[...at, ...segsOf(pathOf(join(sub, spec.path)))]] : paths;
          for (const segs of all) put(f, c, r, spec?.methods ?? c.methods, segs, before.filter((u) => u.segs.every((s, i) => s === "*" || segs[i] === s)).map((u) => u.id));
          continue;
        }
        const to = c.mount && targetOf(f, c.mount);
        if (to && to !== x) {
          for (const segs of paths) emit(to, segs, before, deeper);
          continue;
        }
        const h = handlerOf(f, c.uses);
        // (four parameters: what runs when a request fails)
        if (h && (h.member || nodes[h.id]!.signature?.params.length !== 4)) for (const segs of paths) before.push({ segs: segs.at(-1) === "*" ? segs.slice(0, -1) : segs, id: h.id });
      }
    };
    read(r);
  };
  for (const r of new Set(routers.values())) {
    if (!r || placed.has(r)) continue;
    const auto = r.f.server!.routers[r.key]?.param !== undefined ? autoPrefix(r.f) : undefined;
    if (!r.lib && !r.serves) continue;
    emit(r, segsOf(auto ?? ""), [], []);
  }
  if (endpoints.length) linkRequests(ctx, endpoints);
}

const join = (a: string, b: string) => (!a ? b : !b ? a : `${a.replace(/\/$/, "")}/${b.replace(/^\//, "")}`);

/** `openapi(routes.list, handler)`: the route written elsewhere. */
function specOf(ctx: GraphContext, f: FileExtract, ref: CodeRef) {
  const o = ctx.originOf(f, ref.local, ref.member);
  return o && !o.ns ? own(o.f.server?.specs, o.local) : undefined;
}

/** The project's own requests → the endpoint that answers: a front end and its server in one repository. */
function linkRequests(ctx: GraphContext, endpoints: { id: NodeId; method: string; segs: string[] }[]) {
  const dynamic = (s: string) => s.startsWith(":") || s === "*";
  const sorted = endpoints.toSorted((a, b) => a.segs.filter(dynamic).length - b.segs.filter(dynamic).length);
  const match = (c: ApiCall): NodeId | undefined => {
    // (another server's: `https://api.stripe.com/…`)
    if (/^https?:/.test(c.path) && !/^https?:\/\/(localhost|127\.)/.test(c.path)) return undefined;
    // (what its client puts before: `axios.create({ baseURL: "/api" })`)
    const full = c.base && /^[/{]/.test(c.base) && !/^(https?:|\{)/.test(c.path) ? join(c.base, c.path) : c.path;
    const path = full.replace(/^https?:\/\/[^/]+/, "").replace(/[?#].*$/, "");
    const based = /^\{[^}]*\}/.test(path);
    const segs = segsOf(path.replace(/^\{[^}]*\}/, ""));
    if (!segs.length) return undefined;
    const fits = (r: string[]) => r.length === segs.length && r.every((s, i) => s === segs[i] || (dynamic(s) && /[{[]/.test(segs[i]!)) || (dynamic(s) && s !== "*"));
    const ok = sorted.filter((e) => e.method === c.method.toUpperCase() || e.method === "ALL");
    const exact = ok.find((e) => fits(e.segs));
    if (exact || !(based || !path.startsWith("/api"))) return exact?.id;
    // (behind a base address: the end of the path, when only one endpoint has it)
    const ends = segs.some((s) => !/[{[]/.test(s)) ? ok.filter((e) => e.segs.length > segs.length && e.segs.length - segs.length < 4 && fits(e.segs.slice(e.segs.length - segs.length)) && !dynamic(e.segs[e.segs.length - segs.length]!)) : [];
    return ends.length === 1 ? ends[0]!.id : undefined;
  };
  for (const n of Object.values(ctx.nodes)) {
    if (n.kind === "route") continue;
    for (const c of n.apiCalls ?? []) {
      const to = match(c);
      if (to) ctx.addEdge({ from: n.id, to, kind: "fetches", href: c.path, via: "fetch" }, `fetches\0${n.id}\0${to}`);
    }
  }
}

import type { NodeId, RouteInfo } from "@pervidere/schema";
import type { CodeRef, FileExtract } from "../../extract/types.ts";
import { pathOf } from "../backend/index.ts";
import { markModuleTypes } from "../boundary.ts";
import { segmentKindOf } from "../react-router/index.ts";
import type { FrameworkAdapter, GraphContext } from "../types.ts";

/**
 * NestJS: what each method of a controller, a resolver or a gateway answers is an API route, with its
 * whole path (the app's prefix and version, the module's and the controller's path), the method that
 * handles it, and what runs before it: the module's middlewares, then guards, interceptors and pipes
 * (the app's, the class's, the method's).
 */
const UI = /^(react|vue|svelte|@angular\/core|solid-js|next|nuxt)$/;
export const nestAdapter: FrameworkAdapter<{ declared: boolean; only: boolean }> = {
  id: "nestjs",
  name: "NestJS",
  version: 1,
  detect: (p) => ({ declared: !!p.deps["@nestjs/core"] || !!p.deps["@nestjs/common"], only: !Object.keys(p.deps).some((d) => UI.test(d)) }),
  listed: (f) => f.declared,
  label: (f) => (f.declared && f.only ? "nestjs" : undefined),
  serverFile: (f) => !!f.nestApp || f.decls.some((d) => d.nest),
  graph: (ctx, features) => {
    if (features.declared && features.only) markModuleTypes(ctx, new Set(ctx.files.keys()), new Set());
    addNestRoutes(ctx);
  },
};

const isTest = (path: string) => /\.(test|spec|e2e-spec)\.[cm]?[jt]s$/.test(path);
const segsOf = (path: string) => path.split("/").filter(Boolean);
interface Use {
  ref: CodeRef;
  f: FileExtract;
}

function addNestRoutes(ctx: GraphContext) {
  const { files, nodes, rel, declId, addEdge } = ctx;
  const classes = [...files.values()].filter((f) => !isTest(rel(f.absPath))).sort((a, b) => a.absPath.localeCompare(b.absPath)).flatMap((f) => f.decls.flatMap((d) => (d.nest ? [{ f, local: d.local, id: declId(f.absPath, d.local), nest: d.nest }] : [])));
  if (!classes.some((c) => c.nest.endpoints.length)) return;
  const idOf = (u: Use): NodeId | undefined => {
    const t = ctx.resolveRef(u.f, u.ref.local, u.ref.member);
    const n = t && nodes[t.id];
    return n && n.kind !== "external" && n.kind !== "module" && n.kind !== "type" ? n.id : undefined;
  };
  const text = (f: FileExtract, t: string) => pathOf(ctx.textOf(f, t));

  // the app a file belongs to: the closest `main.ts` above it (a monorepo has several)
  const apps = [...files.values()].filter((f) => f.nestApp && (f.nestApp.prefix !== undefined || f.nestApp.versioned !== undefined || f.nestApp.global) && !isTest(rel(f.absPath)));
  const near = (a: string, b: string) => {
    const [x, y] = [a.split("/"), b.split("/")];
    let i = 0;
    while (i < x.length && x[i] === y[i]) i++;
    return i;
  };
  const appsOf = (f: FileExtract) => {
    const best = Math.max(0, ...apps.map((a) => near(a.absPath, f.absPath)));
    return apps.filter((a) => near(a.absPath, f.absPath) === best);
  };

  const modules = classes.filter((c) => c.nest.type === "module");
  // `RouterModule.register([{ path: "admin", module: AdminModule }])`
  const under = new Map<NodeId, string>();
  for (const f of files.values()) for (const m of f.nestApp?.modules ?? []) {
    const id = idOf({ ref: { local: m.module }, f });
    if (id) under.set(id, text(f, m.path));
  }
  const holder = new Map<NodeId, NodeId>();
  const held = (f: FileExtract, refs: CodeRef[], depth = 0): NodeId[] =>
    refs.flatMap((ref) => {
      if (!ref.all) return idOf({ ref, f }) ?? [];
      const o = ctx.originOf(f, ref.local, ref.member);
      const list = o?.f.nestLists && Object.hasOwn(o.f.nestLists, o.local) ? o.f.nestLists[o.local] : undefined;
      return list && depth < 5 ? held(o!.f, list, depth + 1) : [];
    });
  for (const m of modules) for (const id of held(m.f, m.nest.controllers ?? [])) holder.set(id, m.id);
  // app-wide guards a module provides: its own controllers', and those of modules that provide none
  const globalsOf = (id: NodeId): Use[] => {
    const own = modules.find((m) => m.id === holder.get(id));
    return (own?.nest.global ? [own] : modules.filter((m) => ![...holder.values()].includes(m.id) || !m.nest.global || modules.filter((x) => x.nest.global).length === 1)).flatMap((m) => (m.nest.global ?? []).map((ref) => ({ ref, f: m.f })));
  };
  const middlewares = modules.flatMap((m) =>
    (m.nest.middlewares ?? []).map((x) => ({
      uses: x.uses.map((ref) => ({ ref, f: m.f })),
      exclude: (x.exclude ?? []).map((p) => segsOf(text(m.f, p))),
      routes: x.routes.map((r) => ("controller" in r ? { id: idOf({ ref: { local: r.controller }, f: m.f }) } : { segs: segsOf(text(m.f, r.path)), method: r.method })),
    })),
  );
  const covers = (want: string[], have: string[]) => want.every((s, i) => (s === "*" ? true : s === have[i] || (s.startsWith(":") && have[i]?.startsWith(":")))) && (want.at(-1) === "*" || want.length === have.length);

  const taken = new Set<NodeId>();
  for (const c of classes) {
    const { nest, f } = c;
    if (nest.type === "module") continue;
    const app = appsOf(f);
    const prefix = app.find((a) => a.nestApp!.prefix !== undefined);
    const version = app.find((a) => a.nestApp!.versioned !== undefined);
    for (const e of nest.endpoints) {
      const http = nest.type === "controller" && !/^(MESSAGE|EVENT)$/.test(e.methods[0]!);
      const bases = http && nest.paths?.length ? nest.paths : [""];
      const versions = http && version ? (e.versions ?? nest.versions ?? version.nestApp!.version ?? []).filter((v) => !v.startsWith("{VERSION_NEUTRAL")) : [];
      for (const base of bases)
        for (const path of e.paths.length ? e.paths : [""])
          for (const v of versions.length ? versions : [undefined]) {
            const local = http ? [...segsOf(under.get(holder.get(c.id) ?? "") ?? ""), ...segsOf(text(f, base)), ...segsOf(text(f, path))] : [];
            const before = prefix && !(prefix.nestApp!.exclude ?? []).some((x) => covers(segsOf(pathOf(x)), local)) ? segsOf(text(prefix, prefix.nestApp!.prefix!)) : [];
            const segs = http ? [...before, ...(v !== undefined ? [`${version!.nestApp!.versioned}${v}`] : []), ...local] : [];
            const name = ctx.textOf(f, path);
            const url = http ? "/" + segs.join("/") : nest.of && e.methods[0] === "FIELD" ? `${nest.of}.${name}` : name;
            const how = e.methods.join(", ");
            let id: NodeId = `route:${how} ${url}`;
            if (taken.has(id)) {
              id = `${id} ${rel(f.absPath)}`;
              for (let n = 2, b = id; taken.has(id); n++) id = `${b}:${n}`;
            }
            taken.add(id);
            const mw = !http ? [] : middlewares.filter((m) => !m.exclude.some((x) => covers(x, local)) && m.routes.some((r) => ("segs" in r ? (r.method === undefined || r.method === e.methods[0]) && covers(r.segs!, local) : r.id === c.id))).flatMap((m) => m.uses);
            const all: Use[] = [...mw, ...app.flatMap((a) => (a.nestApp!.global ?? []).map((ref) => ({ ref, f: a }))), ...globalsOf(c.id), ...(nest.uses ?? []).map((ref) => ({ ref, f })), ...(e.uses ?? []).map((ref) => ({ ref, f }))];
            const runs = [...new Set(all.flatMap((u) => idOf(u) ?? []))];
            const last = segs.at(-1) ?? "";
            const route: RouteInfo = {
              router: "nestjs",
              url,
              segment: http ? last : url,
              segmentKind: segmentKindOf(last),
              params: segs.flatMap((s) => (s === "*" ? ["*"] : [...s.matchAll(/:(\w+)/g)].map((m) => m[1]!))),
              kind: "api",
              files: { route: c.id, ...Object.fromEntries(runs.map((m, i) => [i ? `middleware ${i + 1}` : "middleware", m])) },
              methods: e.methods,
              member: e.member,
            };
            nodes[id] = { id, kind: "route", name: `${how} ${url}`, filePath: rel(f.absPath), absPath: f.absPath, loc: { line: e.line, col: e.col }, route };
            addEdge({ from: id, to: nodes[c.id]!.moduleId ?? c.id, kind: "routeFile" });
            if (http) ctx.endpoints.push({ id, method: e.methods[0]!, segs });
          }
    }
  }
}

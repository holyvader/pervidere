import { basename, dirname, join } from "node:path";
import type { Edge, NodeId, RouteInfo, SegmentKind } from "@pervidere/schema";
import type { FileExtract } from "../../extract/types.ts";
import type { GraphContext } from "../types.ts";
import { seconds } from "./cache.ts";
import { matcherRegex, samplePaths } from "./matcher.ts";
import { nextRoleOf, type NextFeatures } from "./project.ts";

/**
 * The App Router as nodes: one route per app/ directory holding special files (page, layout,
 * loading, error, not-found, template, default, route), nested by directory. Then every
 * declaration's navigations are matched to routes: navigates / fetches / revalidates edges.
 */
export function addAppRoutes(ctx: GraphContext, features: NextFeatures) {
  const { files, nodes, edges, addEdge, moduleId, declId, rel } = ctx;
  const appDir = features.appDir!;
  const cacheComponents = !!features.cacheComponents;
  const HTTP = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]);
  const byDir = new Map<string, { files: Record<string, NodeId>; methods: string[] }>();
  for (const f of files.values()) {
    if (!f.absPath.startsWith(appDir + "/")) continue;
    const role = nextRoleOf(f.absPath, features, ctx.project);
    if (!role) continue;
    const dir = dirname(f.absPath).slice(appDir.length).replace(/^\//, "");
    const entry = byDir.get(dir) ?? { files: {}, methods: [] };
    const base = basename(f.absPath).replace(/\.[^.]+$/, "");
    entry.files[base === "global-error" ? "global-error" : role] = moduleId(f.absPath);
    if (role === "route") entry.methods.push(...f.exports.map((e) => e.exported).filter((n) => HTTP.has(n)));
    byDir.set(dir, entry);
  }
  if (!byDir.size) return;

  const segmentKind = (seg: string): SegmentKind =>
    seg === ""
      ? "root"
      : seg.startsWith("@")
        ? "slot"
        : /^\((\.{1,3}|\.\.\)\(\.\.)\)/.test(seg)
          ? "intercept"
          : seg.startsWith("(") && seg.endsWith(")")
            ? "group"
            : seg.startsWith("[[...")
              ? "optionalCatchAll"
              : seg.startsWith("[...")
                ? "catchAll"
                : seg.startsWith("[")
                  ? "dynamic"
                  : "static";
  const routeId = (dir: string) => `route:/${dir}`;
  const urlSegments = (dir: string) =>
    dir
      .split("/")
      .filter(Boolean)
      .filter((seg) => !["group", "slot"].includes(segmentKind(seg)))
      .map((seg) => (segmentKind(seg) === "intercept" ? seg.replace(/^(\((\.{1,3})\))+/, "") : seg));

  const routes: { id: NodeId; segs: string[]; kind: RouteInfo["kind"] }[] = [];
  const intercepting: typeof routes = [];
  const interceptingAndOthers = () => intercepting;
  for (const [dir, entry] of [...byDir].sort(([a], [b]) => a.localeCompare(b))) {
    const segs = urlSegments(dir);
    const url = "/" + segs.join("/");
    const last = dir.split("/").pop() ?? "";
    // intercepting: a "(.)" / "(..)" / "(...)" segment on the way (it may sit on a parent folder)
    const interceptAt = dir.split("/").filter((seg) => !["group", "slot"].includes(segmentKind(seg))).findIndex((seg) => segmentKind(seg) === "intercept");
    const kindOfSeg = interceptAt >= 0 ? "intercept" : segmentKind(dir === "" ? "" : last);
    // named as Next prints it: the URL with the interception marker kept (`/(.)photos/[id]`)
    const display = interceptAt >= 0 ? "/" + dir.split("/").filter((seg) => !["group", "slot"].includes(segmentKind(seg))).join("/") : url;
    const kind: RouteInfo["kind"] = entry.files.page ? "page" : entry.files.route ? "api" : "segment";
    // parent: the nearest enclosing directory that is a route too
    let parent: NodeId | undefined;
    for (let up = dir; up !== ""; ) {
      up = up.includes("/") ? up.slice(0, up.lastIndexOf("/")) : "";
      if (byDir.has(up)) {
        parent = routeId(up);
        break;
      }
    }
    const id = routeId(dir);
    nodes[id] = {
      id,
      kind: "route",
      // groups and slots share their parent's URL: name them by their segment too
      name: kindOfSeg === "group" || kindOfSeg === "slot" ? `${url} ${last}` : display,
      filePath: rel(join(appDir, dir)) || ".",
      absPath: join(appDir, dir),
      route: {
        url,
        segment: last,
        segmentKind: kindOfSeg,
        params: segs.filter((s) => s.startsWith("[")).map((s) => s.replace(/^\[+(\.\.\.)?|\]+$/g, "")),
        kind,
        files: entry.files,
        methods: entry.methods.length ? [...new Set(entry.methods)] : undefined,
        parent,
      },
    };
    if (parent) addEdge({ from: parent, to: id, kind: "routeChild" });
    for (const mid of Object.values(entry.files)) if (mid) addEdge({ from: id, to: mid, kind: "routeFile" });
    // links go to the real route (Next does the intercepting), so intercepting routes aren't targets
    if (kind !== "segment" && kindOfSeg !== "intercept") routes.push({ id, segs, kind });
    else if (kind !== "segment") intercepting.push({ id, segs, kind });
  }

  /**
   * Static or dynamic, as `next build` would label it — decided from the code: segment config
   * (`dynamic`, `revalidate`) of the route and its layouts, dynamic segments without
   * `generateStaticParams`, route handlers (dynamic by default), and request-time APIs
   * (`cookies()`, `headers()`, `searchParams`, `fetch … no-store`…) anywhere its page, layouts and
   * what they render / invoke / use reach. Server actions don't count: they run on submit.
   */
  function addRendering(list: { id: NodeId; segs: string[]; kind: RouteInfo["kind"] }[]) {
    const fileOf = new Map([...files.values()].map((f) => [moduleId(f.absPath), f]));
    const next = new Map<NodeId, NodeId[]>();
    for (const e of edges) if (e.kind === "renders" || e.kind === "invokes" || e.kind === "usesHook") (next.get(e.from) ?? next.set(e.from, []).get(e.from)!).push(e.to);
    if (cacheComponents) return addCacheComponentsRendering(list, fileOf);
    for (const r of list) {
      const info = nodes[r.id]!.route!;
      const chain: RouteInfo[] = [];
      for (let cur: RouteInfo | undefined = info; cur; cur = cur.parent ? nodes[cur.parent]?.route : undefined) chain.unshift(cur);
      const own = info.files.page ?? info.files.route;
      const shared = chain.flatMap((c) => [c.files.layout, c.files.template]).filter((x): x is NodeId => !!x);
      const fileIds = [...shared, ...(own ? [own] : [])];
      // segment config: layouts first, the route's own file last (the innermost wins)
      const config: { dynamic?: string; revalidate?: number | false } = {};
      for (const id of fileIds) Object.assign(config, fileOf.get(id)?.segmentConfig);
      const staticParams = fileIds.some((id) => fileOf.get(id)?.exports.some((e) => e.exported === "generateStaticParams"));
      const reasons: string[] = [];
      let mode: "static" | "ssg" | "dynamic" = "static";
      const where = (id: NodeId) => nodes[id]?.filePath ?? id;
      if (config.dynamic === "force-dynamic") {
        mode = "dynamic";
        reasons.push(`export const dynamic = "force-dynamic"`);
      } else if (config.dynamic === "force-static" || config.dynamic === "error") {
        reasons.push(`export const dynamic = "${config.dynamic}"`);
      } else if (config.revalidate === 0) {
        mode = "dynamic";
        reasons.push("export const revalidate = 0");
      } else {
        if (r.kind === "api") {
          mode = "dynamic";
          reasons.push("route handlers run on every request by default");
        }
        const dynamicSegs = r.segs.filter((seg) => seg.startsWith("["));
        if (dynamicSegs.length && staticParams) {
          if (mode === "static") mode = "ssg";
          reasons.push(`prerendered for generateStaticParams (${dynamicSegs.join(", ")})`);
        } else if (dynamicSegs.length) {
          mode = "dynamic";
          reasons.push(`${dynamicSegs.join(", ")} without generateStaticParams`);
        }
        // request-time APIs anywhere the route's files reach
        const seen = new Set<NodeId>();
        const queue: NodeId[] = fileIds.flatMap((id) => (fileOf.get(id)?.decls ?? []).filter((d) => d.kind !== "type").map((d) => declId(fileOf.get(id)!.absPath, d.local)));
        while (queue.length) {
          const id = queue.shift()!;
          if (seen.has(id)) continue;
          seen.add(id);
          const n = nodes[id];
          if (!n || n.kind === "serverAction" || n.moduleType === "client") continue;
          // (a plain fetch() is cached by default outside Cache Components)
          for (const api of (n.next?.dynamicApis ?? []).filter((a) => a !== "fetch()")) {
            if (reasons.length < 6) reasons.push(`${api} in ${n.name} (${where(id)})`);
            mode = "dynamic";
          }
          for (const to of next.get(id) ?? []) if (!seen.has(to)) queue.push(to);
        }
      }
      const revalidate = typeof config.revalidate === "number" && config.revalidate > 0 ? config.revalidate : undefined;
      if (revalidate && mode !== "dynamic") reasons.push(`revalidates every ${revalidate}s (ISR)`);
      if (!reasons.length) reasons.push("no request-time data: prerendered at build");
      (info.next ??= {}).rendering = { mode, revalidate, reasons };
    }
  }

  /**
   * Rendering with Cache Components (Next 16), as `next build` decides it: routes prerender by
   * default; request-time data (`cookies()`, `headers()`, `connection()`, `searchParams`, uncached
   * `fetch()`, `params` without generateStaticParams) streams in when it sits inside <Suspense> or a
   * loading.tsx boundary (◐ Partial Prerender) and fails the build outside one (blocking), unless
   * the route opts out with `export const instant = false` (ƒ). "use cache" scopes are static
   * and aren't looked into; their cacheLife sets the route's revalidate / expire.
   */
  function addCacheComponentsRendering(list: { id: NodeId; segs: string[]; kind: RouteInfo["kind"] }[], fileOf: Map<NodeId, FileExtract>) {
    const out = new Map<NodeId, Edge[]>();
    for (const e of edges) if (e.kind === "renders" || e.kind === "invokes" || e.kind === "usesHook") (out.get(e.from) ?? out.set(e.from, []).get(e.from)!).push(e);
    // a route file is entered through its exports (the page, the layout…); helpers are reached from them
    const declsOf = (fileId: NodeId) => {
      const f = fileOf.get(fileId);
      const all = (f?.decls ?? []).filter((d) => d.kind !== "type").map((d) => declId(f!.absPath, d.local));
      const exported = all.filter((id) => nodes[id]?.exported);
      return exported.length ? exported : all;
    };
    for (const r of list) {
      const info = nodes[r.id]!.route!;
      const chain: RouteInfo[] = [];
      for (let cur: RouteInfo | undefined = info; cur; cur = cur.parent ? nodes[cur.parent]?.route : undefined) chain.unshift(cur);
      const own = info.files.page ?? info.files.route;
      const fileIds = [...chain.flatMap((c) => [c.files.layout, c.files.template]), own].filter((x): x is NodeId => !!x);
      const reasons: string[] = [];
      const config = Object.assign({}, ...fileIds.map((id) => fileOf.get(id)?.segmentConfig ?? {})) as { dynamic?: string; revalidate?: number | false; instant?: boolean };
      if (config.dynamic || config.revalidate !== undefined) reasons.push("export const dynamic / revalidate don't apply with Cache Components");

      if (r.kind === "api") {
        const cached = declsOf(own!).some((id) => nodes[id]?.next?.cache);
        (info.next ??= {}).rendering = { mode: cached ? "static" : "dynamic", reasons: [cached ? `"use cache" handler: prerendered` : "route handlers run on every request unless cached (\"use cache\")", ...reasons] };
        continue;
      }

      // start points, each with whether a boundary already wraps it
      const loadingUpTo = (i: number) => chain.slice(0, i).some((c) => !!c.files.loading);
      const starts: { id: NodeId; covered: boolean; via: string }[] = [];
      chain.forEach((c, i) => {
        for (const f of [c.files.layout, c.files.template]) if (f) for (const id of declsOf(f)) starts.push({ id, covered: loadingUpTo(i), via: "a loading.tsx above it" });
      });
      if (own) for (const id of declsOf(own)) starts.push({ id, covered: loadingUpTo(chain.length), via: "loading.tsx" });

      const covered: string[] = [];
      const blocking: string[] = [];
      let revalidate: number | undefined;
      let expire: number | undefined;
      const staticParams = fileIds.some((id) => fileOf.get(id)?.exports.some((e) => e.exported === "generateStaticParams"));
      const dynamicSegs = r.segs.filter((seg) => seg.startsWith("["));
      if (dynamicSegs.length && !staticParams) {
        const pageCovered = loadingUpTo(chain.length);
        (pageCovered ? covered : blocking).push(`params (${dynamicSegs.join(", ")}) at request time${pageCovered ? " — inside loading.tsx" : ""}`);
      }
      const seen = new Set<string>();
      const queue = starts.map((s) => ({ ...s }));
      while (queue.length) {
        const { id, covered: inside, via } = queue.shift()!;
        const key = `${id}\0${inside}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const n = nodes[id];
        // server actions run on submit; client components run in the browser (and only render client code)
        if (!n || n.kind === "serverAction" || n.moduleType === "client") continue;
        if (n.next?.cache) {
          // cached: static, and its cacheLife bounds the route's
          if (n.next.cache.revalidate !== undefined) revalidate = Math.min(revalidate ?? Infinity, n.next.cache.revalidate);
          if (n.next.cache.expire !== undefined) expire = Math.min(expire ?? Infinity, n.next.cache.expire);
          continue;
        }
        for (const api of n.next?.dynamicApis ?? []) {
          const label = api === "fetch (no-store)" ? "fetch()" : api;
          (inside ? covered : blocking).push(`${label} in ${n.name}${inside ? ` — streamed inside ${via}` : " — outside <Suspense>"}`);
        }
        for (const e of out.get(id) ?? []) {
          const suspense = e.kind === "renders" && e.conditions?.some((c) => c.kind === "suspense");
          queue.push({ id: e.to, covered: inside || !!suspense, via: suspense ? `<Suspense> (${n.name})` : via });
        }
      }

      const limit = (list: string[]) => [...new Set(list)].slice(0, 6);
      let mode: "static" | "ssg" | "ppr" | "dynamic" = "static";
      let blocks: boolean | undefined;
      if (blocking.length && config.instant === false) {
        mode = "dynamic";
        reasons.unshift("export const instant = false: renders on every request", ...limit(blocking));
      } else if (blocking.length) {
        mode = "dynamic";
        blocks = true;
        reasons.unshift(...limit(blocking), "next build fails: wrap it in <Suspense>, cache it with \"use cache\", or set export const instant = false");
      } else if (covered.length) {
        mode = "ppr";
        reasons.unshift("static shell prerendered; these stream in:", ...limit(covered));
      } else {
        if (dynamicSegs.length && staticParams) mode = "ssg";
        reasons.unshift(mode === "ssg" ? `prerendered for generateStaticParams (${dynamicSegs.join(", ")})` : "no request-time data outside cached scopes: prerendered");
      }
      if (revalidate !== undefined && Number.isFinite(revalidate) && mode !== "dynamic") reasons.push(`cached data revalidates every ${seconds(revalidate)}`);
      (info.next ??= {}).rendering = {
        mode,
        revalidate: revalidate !== undefined && Number.isFinite(revalidate) ? revalidate : undefined,
        expire: expire !== undefined && Number.isFinite(expire) ? expire : undefined,
        blocking: blocks,
        reasons: [...reasons, "Cache Components is on"],
      };
    }
  }

  // most specific first: more static segments, then fewer catch-alls
  const score = (segs: string[]) => segs.reduce((n, s) => n + (s.startsWith("[[") ? 0 : s.startsWith("[...") ? 1 : s.startsWith("[") ? 2 : 4), 0);
  routes.sort((a, b) => score(b.segs) - score(a.segs) || b.segs.length - a.segs.length);
  const matches = (segs: string[], path: string[]) => {
    let i = 0;
    for (const seg of segs) {
      if (seg.startsWith("[[...")) return true;
      if (seg.startsWith("[...")) return i < path.length;
      if (i >= path.length) return false;
      // a static segment needs that exact text; a template part ("[…]") only fills dynamic segments
      if (!seg.startsWith("[") && seg !== path[i]) return false;
      i++;
    }
    return i === path.length;
  };
  const match = (href: string, api: boolean) => {
    const path = href.split("/").filter(Boolean).map((p) => (p.includes("[…]") ? "[…]" : decodeURIComponent(p)));
    return routes.find((r) => (api ? r.kind === "api" : r.kind === "page") && matches(r.segs, path))?.id;
  };

  addRendering([...routes, ...intercepting]);

  // Middleware (middleware.ts / proxy.ts): which page and API routes its matcher selects.
  for (const f of files.values()) {
    if (nextRoleOf(f.absPath, features, ctx.project) !== "middleware") continue;
    const mid = moduleId(f.absPath);
    const matchers = f.matcher ?? [];
    (nodes[mid]!.next ??= {}).middleware = { matchers };
    const tests = matchers.map((m) => ({ m, re: matcherRegex(m.source) }));
    for (const r of [...routes, ...interceptingAndOthers()]) {
      const samples = samplePaths(r.segs);
      // no matcher: it runs on every route
      const hit = tests.length ? tests.find((t) => t.re && samples.some((p) => t.re!.test(p))) : { m: undefined };
      if (!hit) continue;
      const conditions = hit.m ? [...(hit.m.has ?? []).map((c) => `has ${c}`), ...(hit.m.missing ?? []).map((c) => `missing ${c}`)] : [];
      (nodes[r.id]!.route!.next ??= {}).middleware = { id: mid, matcher: hit.m?.source, conditions: conditions.length ? conditions : undefined };
      addEdge({ from: mid, to: r.id, kind: "runsBefore" });
    }
  }

  for (const f of files.values()) {
    for (const d of f.decls) {
      if (!d.navigations?.length) continue;
      const did = declId(f.absPath, d.local);
      const node = nodes[did];
      if (!node) continue;
      node.navigations = d.navigations.map((n) => {
        // fetch targets API routes; links, router calls, redirects and revalidatePath pages, falling back to APIs (<Link href="/rss.xml">)
        const route = n.via === "fetch" ? match(n.href, true) : (match(n.href, false) ?? match(n.href, true));
        if (route) {
          const kind = n.via === "fetch" ? "fetches" : n.via === "revalidate" ? "revalidates" : "navigates";
          addEdge({ from: did, to: route, kind, href: n.href, via: n.via }, `${kind}\0${did}\0${route}\0${n.via}`);
        }
        return route ? { ...n, route } : n;
      });
    }
  }
}

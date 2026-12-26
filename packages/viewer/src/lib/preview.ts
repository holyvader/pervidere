import type { GraphNode, JsxNode, PreviewItem, PreviewMark, PreviewSite, Snapshot } from "@pervidere/schema";
import { changeOf } from "./diff.ts";

/*
 * The live preview's matching: the components the page reports (name + where their JSX was written)
 * → the snapshot's components. Best first:
 * 1. the JSX site: the file and line the page's source maps gave → the snapshot's JSX element at that
 *    line in that file (its `renderTree`), whose target has that name — exact even for two components
 *    of the same name;
 * 2. the site's file without a line (webpack's eval'd modules), or only its owner (the component
 *    that wrote it): a JSX element there whose target has that name;
 * 3. the name alone, when one component has it; several → the one in the site's file or one it
 *    imports, else the one belonging to the route on screen (a Next page / layout).
 * Library components (and anything else not in the snapshot) match nothing and aren't marked.
 */

interface Index {
  modules: GraphNode[];
  byName: Map<string, GraphNode[]>;
  /** File path → the declarations in it that render JSX. */
  renderersIn: Map<string, GraphNode[]>;
  fileCache: Map<string, GraphNode | null>;
}
const indexes = new WeakMap<Snapshot, Index>();

function indexOf(s: Snapshot): Index {
  let ix = indexes.get(s);
  if (ix) return ix;
  ix = { modules: [], byName: new Map(), renderersIn: new Map(), fileCache: new Map() };
  for (const n of Object.values(s.nodes)) {
    if (s.diff?.nodes[n.id] === "removed") continue; // a diff's ghosts aren't on screen
    if (n.kind === "module" && !n.asset && !n.missing) ix.modules.push(n);
    if (n.kind === "component") {
      const list = ix.byName.get(n.name);
      if (list) list.push(n);
      else ix.byName.set(n.name, [n]);
    }
    if (n.renderTree?.length && n.kind !== "external") {
      const list = ix.renderersIn.get(n.filePath);
      if (list) list.push(n);
      else ix.renderersIn.set(n.filePath, [n]);
    }
  }
  indexes.set(s, ix);
  return ix;
}

/** A path from the page (`/src/App.tsx`, `app/page.tsx`, an absolute one) → the project's file path, or undefined. */
export function projectFile(s: Snapshot, path: string): string | undefined {
  const ix = indexOf(s);
  const hit = ix.fileCache.get(path);
  if (hit !== undefined) return hit?.filePath;
  const p = path.replace(/^\/+/, "");
  let best: GraphNode | null = null;
  for (const m of ix.modules) {
    const f = m.filePath;
    const ok = f === p || p.endsWith(`/${f}`) || f.endsWith(`/${p}`);
    // the longest file path wins (`src/App.tsx` over `App.tsx`), then the shortest overhang
    if (ok && (!best || f.length > best.filePath.length)) best = m;
  }
  ix.fileCache.set(path, best);
  return best?.filePath;
}

const isComponent = (n: GraphNode | undefined): n is GraphNode => !!n && n.kind === "component";

/** The JSX elements written in a file (optionally by one owner) whose target is a component named `name`. */
function sitesIn(s: Snapshot, file: string | undefined, owner: string | undefined, name: string): { line: number; target: GraphNode }[] {
  const ix = indexOf(s);
  let renderers: GraphNode[] = [];
  if (file) renderers = ix.renderersIn.get(file) ?? [];
  if (owner) {
    const own = renderers.filter((r) => r.name === owner);
    if (own.length) renderers = own;
    else if (!file) renderers = ix.byName.get(owner) ?? [];
  }
  const out: { line: number; target: GraphNode }[] = [];
  const walk = (nodes: JsxNode[]) => {
    for (const j of nodes) {
      const t = j.targetId ? s.nodes[j.targetId] : undefined;
      if (isComponent(t) && t.name === name) out.push({ line: j.loc.line, target: t });
      walk(j.children);
    }
  };
  for (const r of renderers) walk(r.renderTree ?? []);
  return out;
}

/**
 * A route pattern holding a pathname: Next.js (`/blog/[slug]`, `/docs/[...all]`, `/[[...opt]]`),
 * TanStack Router (`/docs/$id`, `/files/$`) or React Router (`/concerts/:city`, `/files/*`, an optional
 * `:lang?` or `edit?`; a parameter in a segment, `@:name`).
 */
export function routeMatches(pattern: string, pathname: string): boolean {
  const want = pattern.split("/").filter(Boolean);
  const have = pathname.split("/").filter(Boolean);
  const from = (i: number, j: number): boolean => {
    if (i === want.length) return j === have.length;
    const w = want[i]!;
    if (/^\[\[\.\.\..+\]\]$/.test(w) || w === "*") return true;
    if (/^\[\.\.\..+\]$/.test(w)) return have.length > j;
    // React Router: an optional segment may be left out
    if (w.endsWith("?") && w.length > 1) {
      if (from(i + 1, j)) return true;
      const base = w.slice(0, -1);
      if (j >= have.length || (!base.startsWith(":") && decodeURIComponent(have[j]!) !== base)) return false;
      return from(i + 1, j + 1);
    }
    if (j >= have.length) return false;
    // `/@:username`: the segment's own text around its parameter
    const around = /^[^:]+:\w+/.test(w) ? w.split(/:\w+/) : undefined;
    if (around) {
      const h = decodeURIComponent(have[j]!);
      return h.length > around.join("").length && h.startsWith(around[0]!) && h.endsWith(around.at(-1)!) && from(i + 1, j + 1);
    }
    if (!(/^\[.+\]$/.test(w) || /^\$/.test(w) || /^:/.test(w)) && decodeURIComponent(have[j]!) !== w) return false;
    return from(i + 1, j + 1);
  };
  return from(0, 0);
}

/** The files of the route on screen and of the routes around it (layouts, templates…). */
function routeFiles(s: Snapshot, href: string, ctx?: RouteContext): Set<string> {
  let pathname = "/";
  try {
    pathname = new URL(href).pathname;
  } catch {
    /* "/" */
  }
  const out = new Set<string>();
  const addChain = (n: GraphNode) => {
    for (let r: GraphNode | undefined = n; r?.route; r = r.route.parent ? s.nodes[r.route.parent] : undefined)
      for (const id of Object.values(r.route.files)) if (id && s.nodes[id]) out.add(s.nodes[id]!.filePath);
  };
  for (const n of Object.values(s.nodes)) {
    if (n.kind !== "route" || !n.route || n.route.kind !== "page" || !routeMatches(n.route.url, pathname)) continue;
    addChain(n);
  }
  // the route a proxy-filled segment hides (no route takes the path as written, or one is declared)
  const hit = resolveRoute(s, pathname, ctx);
  if (hit) addChain(hit.route);
  return out;
}

function closest(sites: { line: number; target: GraphNode }[], line: number | undefined): GraphNode | undefined {
  if (!sites.length) return undefined;
  if (line === undefined) return new Set(sites.map((x) => x.target.id)).size === 1 ? sites[0]!.target : undefined;
  let best = sites[0]!;
  for (const x of sites) if (Math.abs(x.line - line) < Math.abs(best.line - line)) best = x;
  return best.target;
}

/** One instance → a snapshot component, or undefined. */
export function matchItem(s: Snapshot, item: Pick<PreviewItem, "name" | "at">, href: string, routes?: () => Set<string>): GraphNode | undefined {
  const at: PreviewSite | undefined = item.at;
  const file = at ? projectFile(s, at.file) : undefined;
  // 1 + 2: the JSX that rendered it
  if (file || at?.owner) {
    const hit = closest(sitesIn(s, file, at?.owner, item.name), at?.line);
    if (hit) return hit;
  }
  // 3: by name
  const named = indexOf(s).byName.get(item.name) ?? [];
  if (named.length <= 1) return named[0];
  if (file) {
    const here = named.filter((n) => n.filePath === file);
    if (here.length === 1) return here[0];
    const imported = new Set(s.edges.filter((e) => e.kind === "imports" && s.nodes[e.from]?.filePath === file).map((e) => s.nodes[e.to]?.filePath));
    const near = named.filter((n) => imported.has(n.filePath));
    if (near.length === 1) return near[0];
  }
  const files = (routes ?? (() => routeFiles(s, href)))();
  const onRoute = named.filter((n) => files.has(n.filePath));
  return onRoute.length === 1 ? onRoute[0] : undefined;
}

/** Every instance matched: instance id → node id. */
export function matchItems(s: Snapshot, items: PreviewItem[], href: string, ctx?: RouteContext): Map<number, string> {
  let routes: Set<string> | undefined;
  const lazyRoutes = () => (routes ??= routeFiles(s, href, ctx));
  const out = new Map<number, string>();
  for (const it of items) {
    const n = matchItem(s, it, href, lazyRoutes);
    if (n) out.set(it.id, n.id);
  }
  return out;
}

/** What the page marks: every matched instance (hover / pick), changed ones with their change. */
export function marksOf(s: Snapshot, matched: Map<number, string>): PreviewMark[] {
  const out: PreviewMark[] = [];
  for (const [id, nodeId] of matched) {
    const n = s.nodes[nodeId];
    if (!n) continue;
    const c = changeOf(s, nodeId);
    out.push({ id, label: n.name, change: c === "added" || c === "changed" ? c : undefined });
  }
  return out;
}

/*
 * The route on screen and the breadcrumb over the live preview: the route's segments (root first),
 * then the components from the outermost on screen down to the element shown in the details (only the
 * project's; the page's component when nothing on screen is shown). Each crumb opens its details.
 */

/** How specific a pattern is, segment by segment: static over dynamic over catch-all over optional catch-all. */
function specificity(pattern: string): number[] {
  return pattern
    .split("/")
    .filter(Boolean)
    .map((w) =>
      /^\[\[\.\.\..+\]\]$/.test(w) ? 0 : /^\[\.\.\..+\]$/.test(w) || w === "$" || w === "*" ? 1 : w.endsWith("?") ? 1.5 : /^\[.+\]$/.test(w) || w.startsWith("$") || w.startsWith(":") ? 2 : 3,
    );
}

function moreSpecific(a: number[], b: number[]): boolean {
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i]! > b[i]!;
  return a.length > b.length;
}

/*
 * Hidden segments: a proxy / middleware may fill a route's parameter in that the URL doesn't show
 * (`/something/test` rewritten to `/something/en/test`, served by `/[var1]/[lang]/test`). Such a
 * parameter is dropped from the pattern before matching:
 * - declared ones (the user's, per project: name → value, "" when the value isn't known) are always
 *   dropped where a route has them, so a route under `[lang]` serves the path over one that would take
 *   it as written;
 * - otherwise, when no route takes the path as written, the fewest single dynamic segments are dropped
 *   (a locale's name first): an inferred hidden parameter. A route taking it as written only by giving
 *   a locale parameter a value no locale has (`/acme/test` as `/[var1]/[lang]`) counts as none.
 * A hidden parameter's value: the declared one, else for a locale's name the page's `<html lang>`.
 */

/** What the route on screen is matched with: the user's hidden parameters, the page's language. */
export interface RouteContext {
  /** Parameters the proxy fills in, name → value ("": not known). */
  hidden?: Record<string, string>;
  /** The page's `<html lang>`. */
  lang?: string;
}

export interface RouteParam {
  name: string;
  value: string;
  /** Not in the URL: `set` by the user, or `inferred` (no route takes the path as written). */
  hidden?: "set" | "inferred";
}

export interface RouteHit {
  route: GraphNode;
  params: RouteParam[];
}

/** Names a locale parameter goes by. */
const LOCALE_NAME = /^(lang|language|locale|lng|lc|loc|i18n|hl)$/i;
export const isLocaleParam = (name: string) => LOCALE_NAME.test(name);
/** A value a locale parameter could have: `en`, `pt-BR`, `zh_Hant`. */
const looksLikeLocale = (v: string) => /^[a-z]{2,3}([-_][a-z0-9]{2,4})?$/i.test(v);

/** A segment's single parameter (`[lang]`, `$lang`, `:lang`, `:lang?`), none for catch-alls and static ones. */
function paramOf(seg: string): string | undefined {
  if (/^\[\[?\.\.\./.test(seg) || seg === "$" || seg === "*") return undefined;
  return /^\[(.+)\]$/.exec(seg)?.[1] ?? /^\$(.+)$/.exec(seg)?.[1] ?? /^:(.+?)\??$/.exec(seg)?.[1];
}

/**
 * A pattern matched against a pathname with some of its single parameters left out of the URL:
 * `must` are always left out (where the pattern has them), up to `may` more may be. The fewest left
 * out wins (locale names first); undefined when it can't match.
 */
export function hiddenMatch(pattern: string, pathname: string, must: ReadonlySet<string> = new Set(), may = 0): string[] | undefined {
  const want = pattern.split("/").filter(Boolean);
  const forced = want.filter((w) => {
    const p = paramOf(w);
    return p !== undefined && must.has(p);
  });
  const rest = want.filter((w) => !forced.includes(w));
  const visible = (drop: string[]) => `/${rest.filter((w) => !drop.includes(w)).join("/")}`;
  const names = (segs: string[]) => segs.map((w) => paramOf(w)!);
  if (routeMatches(visible([]), pathname)) return names(forced);
  if (may <= 0) return undefined;
  // single parameters that may be dropped, a locale's first
  const optional = rest.filter((w) => paramOf(w) !== undefined).sort((a, b) => Number(LOCALE_NAME.test(paramOf(b)!)) - Number(LOCALE_NAME.test(paramOf(a)!)));
  let best: string[] | undefined;
  const pick = (from: number, chosen: string[]) => {
    if (chosen.length && routeMatches(visible(chosen), pathname) && (!best || chosen.length < best.length)) best = [...chosen];
    if (chosen.length >= may || (best && chosen.length >= best.length)) return;
    for (let i = from; i < optional.length; i++) pick(i + 1, [...chosen, optional[i]!]);
  };
  pick(0, []);
  return best ? [...names(forced), ...names(best)] : undefined;
}

/** The pattern without its hidden parameters' segments. */
function visiblePattern(pattern: string, hidden: readonly string[]): string {
  return `/${pattern
    .split("/")
    .filter(Boolean)
    .filter((w) => {
      const p = paramOf(w);
      return p === undefined || !hidden.includes(p);
    })
    .join("/")}`;
}

/** Inferred hidden parameters: at most this many per route. */
const MAX_INFERRED = 2;

/** The page route serving a pathname: the most specific of those matching it (as the routers pick). */
export function routeAt(s: Snapshot, pathname: string, ctx: RouteContext = {}): GraphNode | undefined {
  return resolveRoute(s, pathname, ctx)?.route;
}

/** The page route serving a pathname and its parameters' values, hidden ones included. */
export function resolveRoute(s: Snapshot, pathname: string, ctx: RouteContext = {}): RouteHit | undefined {
  const declared = new Set(Object.keys(ctx.hidden ?? {}));
  const pages = Object.values(s.nodes).filter((n) => n.kind === "route" && n.route?.kind === "page" && s.diff?.nodes[n.id] !== "removed");
  const none = new Set<string>();
  // as written, a locale parameter taking a value no locale has (`/acme/test` as /[var1]/[lang]) is
  // doubtful: a proxy more likely filled the locale in
  const plausible = (url: string, hidden: string[]) =>
    routeParams(visiblePattern(url, hidden), pathname).every(([k, v]) => !isLocaleParam(k) || looksLikeLocale(v) || v === ctx.lang);
  const pickBest = (must: ReadonlySet<string>, may: number, strict = false) => {
    let best: { n: GraphNode; spec: number[]; hidden: string[] } | undefined;
    for (const n of pages) {
      const hidden = hiddenMatch(n.route!.url, pathname, must, may);
      if (!hidden || (strict && !plausible(n.route!.url, hidden))) continue;
      // specificity of what the URL shows; then fewer inferred drops, then the main route over a parallel slot
      const spec = specificity(visiblePattern(n.route!.url, hidden));
      const inferred = hidden.filter((h) => !declared.has(h)).length;
      const better =
        !best ||
        moreSpecific(spec, best.spec) ||
        (spec.join() === best.spec.join() &&
          (inferred < best.hidden.filter((h) => !declared.has(h)).length ||
            (best.n.route?.segmentKind === "slot" && n.route!.segmentKind !== "slot")));
      if (better) best = { n, spec, hidden };
    }
    return best;
  };
  // declared ones left out; else the URL as written (it may show a declared one: `/x/de/test`); else
  // inferred; else as written after all
  const best = pickBest(declared, 0, true) ?? pickBest(none, 0, true) ?? pickBest(declared, MAX_INFERRED) ?? pickBest(none, 0);
  if (!best) return undefined;
  const url = best.n.route!.url;
  const shown = new Map(routeParams(visiblePattern(url, best.hidden), pathname));
  const params: RouteParam[] = [];
  for (const w of url.split("/").filter(Boolean)) {
    const rest = /^\[\[?\.\.\.(.+?)\]\]?$/.exec(w);
    const name = rest ? rest[1]! : w === "$" ? "_splat" : w === "*" ? "*" : paramOf(w);
    if (!name) continue;
    if (best.hidden.includes(name)) {
      const set = ctx.hidden?.[name];
      const value = set || (LOCALE_NAME.test(name) && ctx.lang ? ctx.lang : "");
      params.push({ name, value, hidden: declared.has(name) ? "set" : "inferred" });
    } else if (shown.has(name)) params.push({ name, value: shown.get(name)! });
  }
  return { route: best.n, params };
}

/** Every dynamic parameter name the project's page routes use (for declaring hidden ones). */
export function routeParamNames(s: Snapshot): string[] {
  const out = new Set<string>();
  for (const n of Object.values(s.nodes)) {
    if (n.kind !== "route" || n.route?.kind !== "page") continue;
    for (const w of n.route.url.split("/")) {
      const p = paramOf(w);
      if (p) out.add(p);
    }
  }
  return [...out].sort();
}

/** A route and the routes around it, the root first. */
export function routeChain(s: Snapshot, route: GraphNode): GraphNode[] {
  const out: GraphNode[] = [];
  const seen = new Set<string>();
  for (let r: GraphNode | undefined = route; r?.route && !seen.has(r.id); r = r.route.parent ? s.nodes[r.route.parent] : undefined) {
    seen.add(r.id);
    out.unshift(r);
  }
  return out;
}

/**
 * React Router's optional segments (`/:lang?/about`) decided for a pathname: each kept (without its
 * `?`) or left out, the first way that takes the pathname. Other patterns as they are.
 */
function withOptionals(pattern: string, pathname: string): string {
  const segs = pattern.split("/").filter(Boolean);
  const opt = segs.flatMap((w, i) => (w.endsWith("?") && w.length > 1 ? [i] : []));
  if (!opt.length || opt.length > 6) return pattern;
  for (let mask = (1 << opt.length) - 1; mask >= 0; mask--) {
    const cand = "/" + segs.flatMap((w, i) => { const k = opt.indexOf(i); return k < 0 ? [w] : mask & (1 << k) ? [w.slice(0, -1)] : []; }).join("/");
    if (routeMatches(cand, pathname)) return cand;
  }
  return pattern;
}

/** A pattern's parameters with their values in a pathname (`/blog/[slug]`, `/blog/hi` → slug = hi). */
export function routeParams(pattern: string, pathname: string): [string, string][] {
  const want = withOptionals(pattern, pathname).split("/").filter(Boolean);
  const have = pathname.split("/").filter(Boolean).map((p) => {
    try {
      return decodeURIComponent(p);
    } catch {
      return p;
    }
  });
  const out: [string, string][] = [];
  for (let i = 0; i < want.length; i++) {
    const w = want[i]!;
    const rest = /^\[\[?\.\.\.(.+?)\]\]?$/.exec(w);
    if (rest || w === "$" || w === "*") {
      out.push([rest ? rest[1]! : w === "*" ? "*" : "_splat", have.slice(i).join("/")]);
      break;
    }
    const one = /^\[(.+)\]$/.exec(w) ?? /^\$(.+)$/.exec(w) ?? /^:(.+?)\??$/.exec(w);
    if (one && have[i] !== undefined) out.push([one[1]!, have[i]!]);
  }
  return out;
}

/** A route's page as a component: TanStack names the component, Next the page file (its default export). */
export function pageComponent(s: Snapshot, route: GraphNode): GraphNode | undefined {
  const id = route.route?.files.page;
  const n = id ? s.nodes[id] : undefined;
  if (!n || n.kind !== "module") return n;
  const inFile = Object.values(s.nodes).filter((d) => d.moduleId === n.id && d.kind === "component");
  return inFile.find((d) => d.exportNames?.includes("default")) ?? (inFile.length === 1 ? inFile[0] : n);
}

/**
 * A route's crumb: its folders below the enclosing route's as written (`(shop)/products/[id]`: folders
 * without special files are no routes of their own), the root as `/`; TanStack: its id below the parent's;
 * React Router: its URL below the parent's.
 */
export function routeLabel(s: Snapshot, route: GraphNode): string {
  const r = route.route;
  if (!r) return route.name;
  if (r.segmentKind === "root") return "/";
  const parent = r.parent ? s.nodes[r.parent] : undefined;
  if (r.router === "tanstack") {
    const own = route.name.replace(/\/$/, "");
    const above = parent && parent.name !== "__root" ? parent.name.replace(/\/$/, "") : "";
    const rest = own.startsWith(above) ? own.slice(above.length).replace(/^\/+/, "") : own;
    return rest || (route.name.endsWith("/") ? "index" : route.name);
  }
  // React Router, wouter, Expo: its URL below its parent's, an index route as "index", a pathless one by its name
  if (r.router === "react-router" || r.router === "wouter" || r.router === "angular" || r.router === "expo") {
    const above = parent?.route?.url ?? "/";
    const rest = (r.url.startsWith(above) ? r.url.slice(above.length) : r.url).replace(/^\/+/, "");
    return rest || (r.segmentKind === "group" ? r.segment || route.name : "index");
  }
  // (the app folder itself opened as the project: its root route is ".")
  if (parent?.filePath === ".") return route.filePath;
  if (parent && route.filePath.startsWith(`${parent.filePath}/`)) return route.filePath.slice(parent.filePath.length + 1);
  return r.segment || route.name;
}

export interface Crumb {
  id: string;
  label: string;
  kind: "route" | "element";
}

/**
 * The breadcrumb: the route's segments, then the project's components on screen from the outermost
 * down to `shown` (its first instance; a file shown: its first component on screen). Nothing of it on
 * screen: down to the page's component, else the route alone. Repeats in a row (a component rendering
 * itself through a library) are one crumb.
 */
export function crumbsOf(s: Snapshot, items: PreviewItem[], matched: Map<number, string>, href: string, shown?: string, ctx?: RouteContext): Crumb[] {
  let pathname = "/";
  try {
    pathname = new URL(href).pathname;
  } catch {
    /* "/" */
  }
  const route = routeAt(s, pathname, ctx);
  const out: Crumb[] = route ? routeChain(s, route).map((r) => ({ id: r.id, label: routeLabel(s, r), kind: "route" as const })) : [];
  const page = route ? pageComponent(s, route) : undefined;
  const byId = new Map(items.map((it) => [it.id, it]));
  const holds = (nodeId: string, want: string) => nodeId === want || s.nodes[nodeId]?.moduleId === want;
  const pick = (want: string | undefined) => (want ? items.find((it) => matched.has(it.id) && holds(matched.get(it.id)!, want)) : undefined);
  const start = pick(shown) ?? pick(page?.id);
  if (!start) {
    if (page) out.push({ id: page.id, label: page.name, kind: "element" });
    return out;
  }
  const chain: string[] = [];
  const seen = new Set<number>();
  for (let it: PreviewItem | undefined = start; it && !seen.has(it.id); it = it.parent === undefined ? undefined : byId.get(it.parent)) {
    seen.add(it.id);
    const n = matched.get(it.id);
    if (n && chain[0] !== n) chain.unshift(n);
  }
  for (const id of chain) out.push({ id, label: s.nodes[id]?.name ?? id, kind: "element" });
  return out;
}

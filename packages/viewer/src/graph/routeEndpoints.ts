import { templateOf } from "./address.ts";
import type { ApiCall, Connector, DbCall, RouteInfo, GraphNode, Snapshot } from "@pervidere/schema";
import { displayName } from "../lib/displayName.ts";
import { type CallRow, callTree } from "./callTree.ts";
import { connectorsOf } from "./connectors.ts";
import { isServed, runsFor } from "./served.ts";
import type { LibraryFilter } from "./packages.ts";
import type { GraphIndex } from "./relations.ts";
import { cached, renderStack, type StackNode } from "./renderStack.ts";
import { nodesOfKind } from "./perProject.ts";

/**
 * The endpoints a route reaches (Bart, 2026-12-21: "all called endpoints for the selected route, so I
 * know how many requests go to the backend for each route"): its layouts and page, everything they
 * render, and what each of those calls — hooks, functions, services' methods, server actions — down to
 * the API calls (graph/callTree.ts). API routes and route modules' loaders / actions start there too.
 * Deduped by method + URL template; each call site keeps the paths back to it, where it runs (the
 * server: a server component, a server action, a loader; the browser: under a client component) and
 * when (on load: render, effects, queries; on an event: a handler, a mutation, a server action).
 * Pure: tested in test/routeEndpoints.test.ts.
 */
export type Side = "server" | "client";
export type When = "load" | "event";

/** One step of the way to a call: an element (a class's method: `member`); `line`: where, in its file, it renders or calls the next step (or makes the API call). */
export interface PathStep {
  id: string;
  member?: string;
  line?: number;
  via: "route" | "renders" | "hook" | "call" | "action" | "handler";
}

/** One place that makes the call: its owner (where the API call is written) and line, where and when it runs, the ways there. */
export interface EndpointSite {
  owner: string;
  line: number;
  side: Side;
  when: When;
  /** The ways from the route to it (the first `MAX_PATHS`), route first, the owner last. */
  paths: PathStep[][];
}

export interface Endpoint {
  /** `GET /trips/{}`: method + URL template with the parameters' names dropped (what dedupes). */
  key: string;
  method: string;
  /** The URL template: `{name}` where a parameter or a value goes (`{…}` for a computed part). */
  url: string;
  via: ApiCall["via"];
  client?: string;
  /** What the client puts before it (ApiCall.base). */
  base?: string;
  /** The code doesn't tell it: this connector does. */
  connector?: Connector;
  sites: EndpointSite[];
  /** Where it runs: server, client, or both (some sites each). */
  side: Side | "both";
  /** On load when any site fires on load, else on an event. */
  when: When;
}

/** A call to the database a route (or an element) reaches, and the first way there. */
export interface DbTouch {
  call: DbCall;
  owner: string;
  path: PathStep[];
  when: When;
}

export interface RouteEndpoints {
  route: string;
  /** Its calls to the database (graph/dbUse.ts says them by table). */
  db: DbTouch[];
  endpoints: Endpoint[];
  /** Endpoints fired on load / only on events; run on the server / in the browser (an endpoint called from both counts in both). */
  load: number;
  event: number;
  server: number;
  client: number;
  /** Call sites in all. */
  sites: number;
}

/** Ways kept per call site. */
export const MAX_PATHS = 12;
export const DEFAULT_FILTER: LibraryFilter = { excluded: new Set(), hideAll: false, showAssets: false } as LibraryFilter;

/** What dedupes endpoints: the method and the template with the parameters' names dropped (`/trips/{id}` = `/trips/{tripId}`). */
export function endpointKey(method: string, url: string): string {
  return `${method.toUpperCase()} ${templateOf(url).replace(/\{[^}]*\}/g, "{}")}`;
}

/** A tRPC mutation or a data-changing method fires on an action in a client app more often than not, but only the scan's `event` says so; MUTATION is always one. */
const isMutationCall = (c: ApiCall) => c.method === "MUTATION";

interface Leaf {
  call: ApiCall | DbCall;
  db?: true;
  path?: string;
  connector?: Connector;
  owner: string;
  /** The steps from the start element (excluded) to the owner. */
  steps: PathStep[];
  /** A server action on the way: runs on the server. */
  server: boolean;
  event: boolean;
  /** Where the start element makes its first call on the way (or the API call itself). */
  startLine?: number;
}

/** The API calls under an element (its call tree), each with the way there from it. */
function leavesOf(s: Snapshot, index: GraphIndex, id: string, memo: Map<string, Leaf[]>, member?: string): Leaf[] {
  const key = `${id}.${member ?? ""}`;
  const known = memo.get(key);
  if (known) return known;
  const out: Leaf[] = [];
  const walk = (rows: CallRow[], steps: PathStep[], server: boolean, event: boolean, startLine?: number) => {
    for (const row of rows) {
      if (row.kind === "api") {
        // (the owner's own step points at the API call's line)
        const last = steps.length ? { ...steps[steps.length - 1]!, line: row.call.line } : undefined;
        out.push({ call: row.call, ...(row.path ? { path: row.path } : {}), ...(row.connector ? { connector: row.connector } : {}), owner: row.owner, steps: last ? [...steps.slice(0, -1), last] : [], server, event: event || !!row.call.event || isMutationCall(row.call), startLine: startLine ?? row.call.line });
      } else if (row.kind === "db") {
        const last = steps.length ? { ...steps[steps.length - 1]!, line: row.call.line } : undefined;
        out.push({ call: row.call, db: true, owner: row.owner, steps: last ? [...steps.slice(0, -1), last] : [], server: true, event: event || !!row.call.event, startLine: startLine ?? row.call.line });
      } else if (row.kind === "el") {
        const action = row.via === "action" || s.nodes[row.id]?.kind === "serverAction";
        // the caller's step points at this call's line
        const prev = steps.length ? [...steps.slice(0, -1), { ...steps[steps.length - 1]!, line: row.site?.from === steps[steps.length - 1]!.id ? row.site.line : undefined }] : [];
        walk(row.kids, [...prev, { id: row.id, ...(row.member ? { member: row.member } : {}), via: action ? "action" : row.via }], server || action, event || !!row.event || action, startLine ?? row.site?.line);
      }
    }
  };
  walk(callTree(s, index, id, member, connectorsOf(s).index).rows, [], false, false);
  memo.set(key, out);
  return out;
}

/** Route modules' own server / client entry points (React Router / Remix): loader, action, clientLoader, clientAction. */
const ROUTE_EXPORTS: Record<string, { side: Side; when: When }> = {
  loader: { side: "server", when: "load" },
  action: { side: "server", when: "event" },
  clientLoader: { side: "client", when: "load" },
  clientAction: { side: "client", when: "event" },
  generateMetadata: { side: "server", when: "load" },
};
/** API route handlers (Next's route.ts): each runs per request, on the server. */
const HANDLERS = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|loader|action)$/;

/** The declarations a file holds (or the file itself, merged). */
function declsOf(s: Snapshot, index: GraphIndex, fileId: string | undefined): GraphNode[] {
  const n = fileId ? s.nodes[fileId] : undefined;
  if (!n) return [];
  if (n.kind !== "module") return [n];
  return (index.out.get(n.id) ?? []).filter((e) => e.kind === "declares").map((e) => s.nodes[e.to]).filter((d): d is GraphNode => !!d);
}

const nameOf = (d: GraphNode) => d.exportNames?.find((x) => x !== "default") ?? d.name;

/** The page or API route whose file this is (the Call tree / Render tree of a route file show its endpoints). */
export function routeOfFile(s: Snapshot | undefined, file: string | undefined): string | undefined {
  if (!s || !file) return undefined;
  for (const n of nodesOfKind(s, "route")) {
    if (!n.route || isServed(n)) continue;
    for (const role of ["page", "route", "loader (server)", "loader"] as const) {
      const f = n.route.files[role];
      if (f && s.nodes[f]?.filePath === file) return n.id;
    }
  }
  return undefined;
}

/** The endpoints a route reaches. */
export function routeEndpoints(s: Snapshot, index: GraphIndex, routeId: string, filter: LibraryFilter = DEFAULT_FILTER): RouteEndpoints {
  // (the project's connectors tell some of them: worked out again when they change)
  return cached(s, `endpoints|${routeId}|${connectorsOf(s).n}`, filter, () => computeRouteEndpoints(s, index, routeId, filter));
}

function computeRouteEndpoints(s: Snapshot, index: GraphIndex, routeId: string, filter: LibraryFilter): RouteEndpoints {
  const route = s.nodes[routeId];
  const byKey = new Map<string, Endpoint>();
  const memo = new Map<string, Leaf[]>();
  const routeStep: PathStep = { id: routeId, via: "route" };
  const db = new Map<DbCall, DbTouch>();
  const add = (leaf: Leaf, prefix: PathStep[], side: Side, when: When) => {
    if (leaf.db) {
      const call = leaf.call as DbCall;
      const known = db.get(call);
      const touch: When = leaf.event || when === "event" ? "event" : "load";
      if (known && touch === "load") known.when = "load";
      if (!known) db.set(call, { call, owner: leaf.owner, path: [...prefix, ...leaf.steps], when: touch });
      return;
    }
    addApi(leaf as Leaf & { call: ApiCall }, prefix, side, when);
  };
  const addApi = (leaf: Leaf & { call: ApiCall }, prefix: PathStep[], side: Side, when: When) => {
    const url = templateOf(leaf.path ?? leaf.call.path);
    const key = endpointKey(leaf.call.method, url);
    let ep = byKey.get(key);
    if (!ep) byKey.set(key, (ep = { key, method: leaf.call.method.toUpperCase(), url, via: leaf.call.via, ...(leaf.call.client ? { client: leaf.call.client } : {}), ...(leaf.call.base ? { base: leaf.call.base } : {}), ...(leaf.connector ? { connector: leaf.connector } : {}), sites: [], side, when }));
    const siteSide: Side = leaf.server ? "server" : side;
    const siteWhen: When = leaf.event || when === "event" ? "event" : "load";
    // the start element's step points at its first call (or the API call it makes itself)
    const head = prefix.length ? prefix[prefix.length - 1]! : undefined;
    const path = [...prefix.slice(0, -1), ...(head ? [{ ...head, line: leaf.startLine }] : []), ...leaf.steps];
    let site = ep.sites.find((x) => x.owner === leaf.owner && x.line === leaf.call.line && x.side === siteSide && x.when === siteWhen);
    if (!site) ep.sites.push((site = { owner: leaf.owner, line: leaf.call.line, side: siteSide, when: siteWhen, paths: [] }));
    const sig = path.map((p) => `${p.id}.${p.member ?? ""}`).join(">");
    if (site.paths.length < MAX_PATHS && !site.paths.some((p) => p.map((x) => `${x.id}.${x.member ?? ""}`).join(">") === sig)) site.paths.push(path);
  };
  const visit = (start: GraphNode, prefix: PathStep[], side: Side, when: When, member?: string) => {
    for (const leaf of leavesOf(s, index, start.id, memo, member)) add(leaf, prefix, side, when);
  };

  if (route?.route) {
    const r = route.route;
    // the page's render tree, its layouts around it: each element runs where its boundary says
    if (r.files.page) {
      const tree = renderStack(s, index, routeId, filter).tree;
      const seenAt = new Set<string>();
      const walk = (n: StackNode, prefix: PathStep[], parentSide: Side) => {
        if (n.via === "calls") return; // a server action: its caller's call tree has it
        const node = s.nodes[n.id];
        if (!node || node.kind === "external" || node.kind === "module") {
          n.kids.forEach((k) => walk(k, prefix, parentSide));
          return;
        }
        const side: Side = parentSide === "client" || node.moduleType === "client" ? "client" : "server";
        // (the page under its layouts: its way starts at the route again, not through every layout)
        const base = n.via === "children" ? [routeStep] : prefix;
        const prev = base.length > 1 ? [...base.slice(0, -1), { ...base[base.length - 1]!, line: n.sites?.[0]?.line }] : base;
        const here: PathStep[] = [...prev, { id: n.id, via: "renders" }];
        // the same element at the same place twice (a list) once
        const sig = `${n.id}|${side}|${base.map((p) => p.id).join(">")}`;
        if (!seenAt.has(sig)) {
          seenAt.add(sig);
          visit(node, here, side, "load");
        }
        n.kids.forEach((k) => walk(k, here, side));
      };
      walk(tree, [routeStep], startSide(s, index, r.files.page));
    }
    // an endpoint written in code: its middlewares, then its handler
    if (isServed(route)) for (const x of runsFor(s, route)) if (s.nodes[x.id]) visit(s.nodes[x.id]!, [routeStep, { id: x.id, ...(x.member ? { member: x.member } : {}), via: "handler" }], s.nodes[x.id]!.moduleType === "client" ? "client" : "server", "load", x.member);
    // route modules' loaders / actions, API route handlers
    for (const role of ["page", "layout", "route"] as const) {
      if (isServed(route)) break;
      for (const d of declsOf(s, index, r.files[role])) {
        const name = nameOf(d);
        const entry = ROUTE_EXPORTS[name] ?? (role === "route" && (HANDLERS.test(name) || d.exportNames?.includes("default")) ? { side: "server" as const, when: "load" as const } : undefined);
        if (entry && d.kind !== "component") visit(d, [routeStep, { id: d.id, via: "handler" }], entry.side, entry.when);
      }
    }
    // a route object's own (`loader: usersLoader`): they run in the browser
    // (SvelteKit's `load`: the server's where its file is; a layout's runs for every page in it)
    const above: (RouteInfo | undefined)[] = [];
    for (let up = r.parent; up && above.length < 40; up = s.nodes[up]?.route?.parent) above.push(s.nodes[up]?.route);
    for (const [info, only] of [[r, /^(layout )?loader|^action$|^resolver/], ...above.map((x) => [x, /^layout loader|^loader$|^resolver/] as const)] as const)
      for (const [role, id] of Object.entries(info?.files ?? {})) {
        const d = id && only.test(role) ? s.nodes[id] : undefined;
        if (d) visit(d, [routeStep, { id: d.id, via: "handler" }], d.moduleType === "server" ? "server" : "client", role === "action" ? "event" : "load");
      }
  } else if (route) {
    // not a route (a component, a file): its own tree
    visit(route, [{ id: route.id, via: "renders" }], route.moduleType === "server" ? "server" : "client", "load");
  }

  const endpoints = [...byKey.values()];
  for (const ep of endpoints) {
    const sides = new Set(ep.sites.map((x) => x.side));
    ep.side = sides.size > 1 ? "both" : [...sides][0]!;
    ep.when = ep.sites.some((x) => x.when === "load") ? "load" : "event";
    ep.sites.sort((a, b) => (a.when === b.when ? 0 : a.when === "load" ? -1 : 1));
  }
  // on load first, then by URL
  endpoints.sort((a, b) => (a.when === b.when ? a.url.localeCompare(b.url) || a.method.localeCompare(b.method) : a.when === "load" ? -1 : 1));
  return {
    route: routeId,
    endpoints,
    db: [...db.values()],
    load: endpoints.filter((e) => e.when === "load").length,
    event: endpoints.filter((e) => e.when === "event").length,
    server: endpoints.filter((e) => e.side !== "client").length,
    client: endpoints.filter((e) => e.side !== "server").length,
    sites: endpoints.reduce((n, e) => n + e.sites.length, 0),
  };
}

/** Where a route's tree starts: its page file's boundary (a Next page is a server component unless "use client"). */
function startSide(s: Snapshot, index: GraphIndex, pageFile: string | undefined): Side {
  const decls = declsOf(s, index, pageFile);
  const file = pageFile ? s.nodes[pageFile] : undefined;
  const t = file?.moduleType ?? decls[0]?.moduleType;
  return t === "client" ? "client" : "server";
}

/** Every route's endpoints (the routes list's "N requests", Find usages). Cached. */
export function allRouteEndpoints(s: Snapshot, index: GraphIndex, filter: LibraryFilter = DEFAULT_FILTER): Map<string, RouteEndpoints> {
  return cached(s, `endpoints|all|${connectorsOf(s).n}`, filter, () => new Map(callingRoutes(s).map((n) => [n.id, routeEndpoints(s, index, n.id, filter)])));
}
const callingRoutes = (s: Snapshot) => nodesOfKind(s, "route").filter((n) => n.route?.kind === "page" || n.route?.kind === "api");

/** The same a route at a time, so the window can be let go on (lib/inSlices.ts): a big project's take seconds. */
export function* routeEndpointsWork(s: Snapshot, index: GraphIndex): Generator<void, Map<string, RouteEndpoints>> {
  for (const n of callingRoutes(s)) {
    routeEndpoints(s, index, n.id);
    yield;
  }
  return allRouteEndpoints(s, index);
}

/** The routes that call an endpoint (by key), each with how many call sites. */
export function routesCalling(s: Snapshot, index: GraphIndex, key: string, filter: LibraryFilter = DEFAULT_FILTER): { route: string; sites: number }[] {
  const out: { route: string; sites: number }[] = [];
  for (const [route, r] of allRouteEndpoints(s, index, filter)) {
    const ep = r.endpoints.find((e) => e.key === key);
    if (ep) out.push({ route, sites: ep.sites.length });
  }
  return out.sort((a, b) => (s.nodes[a.route]?.route?.url ?? a.route).localeCompare(s.nodes[b.route]?.route?.url ?? b.route));
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The headline: "6 backend requests (4 on load, 2 on actions) · 3 server, 4 client". */
export function summaryLine(r: RouteEndpoints): string {
  const n = r.endpoints.length;
  if (!n) return "No backend requests found";
  const parts = [r.load && `${r.load} on load`, r.event && `${r.event} on ${r.event === 1 ? "an action" : "actions"}`].filter(Boolean).join(", ");
  const sides = [r.server && `${r.server} server`, r.client && `${r.client} client`].filter(Boolean).join(", ");
  return `${plural(n, "backend request")} (${parts}) · ${sides}`;
}

/** Short words for the route tree (the headline in its tooltip): "6 req". */
export function countLabel(r: RouteEndpoints | undefined, served = false): string {
  if (!r) return "";
  // (a server's endpoint: the tables behind it say more than the requests it doesn't send)
  const tables = new Set(r.db.flatMap((t) => (t.call.table ? [t.call.table] : []))).size;
  if (served && !r.endpoints.length) return tables ? plural(tables, "table") : "";
  return `${r.endpoints.length} req`;
}

export const sideWord = (side: Endpoint["side"]) => (side === "both" ? "server + client" : side);
export const whenWord = (when: When) => (when === "load" ? "on load" : "on action");

/** The step as written in a path: `<Page />`, `useReviews()`, `TripService.get()`, the route's URL. */
export function stepLabel(s: Snapshot, step: PathStep): string {
  const n = s.nodes[step.id];
  if (!n) return step.id;
  if (n.kind === "route") return n.route?.url ?? n.name;
  const name = displayName(n);
  if (step.member) return `${name}.${step.member}()`;
  if (n.kind === "component") return `<${name} />`;
  if (n.kind === "hook" || n.kind === "function" || n.kind === "serverAction") return `${name}()`;
  return name;
}

/** One line under an endpoint: the calls from the component that starts them to the request. */
export interface EndpointWay {
  key: string;
  site: EndpointSite;
  /** The whole way, route first (the first one, when several places render the start component). */
  path: PathStep[];
  /** The start component, then each call; the last one sends the request. */
  steps: PathStep[];
}

/** An endpoint's ways that start in the same component (or loader, API handler). */
export interface EndpointGroup {
  start: PathStep;
  /** What's around the start component, outermost first: one list per place that renders it. */
  around: PathStep[][];
  ways: EndpointWay[];
}

const stepSig = (p: PathStep) => `${p.id}.${p.member ?? ""}:${p.line ?? ""}`;

/**
 * An endpoint's call paths without what they share (Bart, 2026-12-23: the paths in full were "a blob of
 * components"): grouped by the component that starts them, the components around it apart, and the same
 * calls from a component rendered in several places once.
 */
export function endpointGroups(ep: Endpoint): EndpointGroup[] {
  const groups = new Map<string, EndpointGroup>();
  for (const site of ep.sites)
    for (const path of site.paths) {
      let at = 0;
      while (at + 1 < path.length && (path[at + 1]!.via === "renders" || path[at + 1]!.via === "handler")) at++;
      const start = path[at]!;
      const around = path.slice(0, at).filter((p) => p.via !== "route");
      let group = groups.get(start.id);
      if (!group) groups.set(start.id, (group = { start, around: [], ways: [] }));
      const places = around.map((p) => p.id).join(">");
      if (!group.around.some((a) => a.map((p) => p.id).join(">") === places)) group.around.push(around);
      const steps = path.slice(at);
      const key = `${site.side}|${site.when}|${steps.map(stepSig).join(">")}`;
      if (!group.ways.some((w) => w.key === key)) group.ways.push({ key, site, path, steps });
    }
  return [...groups.values()];
}

/** Where an endpoint's calls start, for its row: "from AuthProvider", "from AuthProvider and 2 more". */
export function fromLabel(s: Snapshot, groups: EndpointGroup[]): string {
  const names = groups.map((g) => stepName(s, g.start));
  return names.length ? `from ${names[0]}${names.length > 1 ? ` and ${names.length - 1} more` : ""}` : "";
}

const stepName = (s: Snapshot, step: PathStep) => (s.nodes[step.id] ? displayName(s.nodes[step.id]!) : step.id);

/** What the start component is in: "inside 5 components", "rendered in 3 places"; nothing at the top. */
export function aroundLabel(g: EndpointGroup): string {
  if (g.around.length > 1) return `rendered in ${g.around.length} places`;
  const n = g.around[0]?.length ?? 0;
  return n ? `inside ${plural(n, "component")}` : "";
}

/** A step's file and line, short: `AutoAuth.tsx:28`; an index file with its folder: `AutoAuth/index.ts:28`. */
export function stepPlace(s: Snapshot, step: PathStep): string {
  const parts = (s.nodes[step.id]?.filePath ?? "").split("/");
  const file = parts.slice(/^index\./.test(parts.at(-1)!) ? -2 : -1).join("/");
  return file && step.line ? `${file}:${step.line}` : file;
}

/** A path as text: "/trips/[id] → <TripPage /> → TripService.get() → GET /trips/{id}". */
export function pathText(s: Snapshot, path: PathStep[], ep: Endpoint): string {
  return [...path.map((p) => stepLabel(s, p)), `${ep.method} ${ep.url}`].join(" → ");
}

/** The headline and the endpoints as a Markdown table. */
export function summaryMarkdown(s: Snapshot, r: RouteEndpoints): string {
  const route = s.nodes[r.route];
  const title = route?.route?.url ?? (route ? displayName(route) : r.route);
  const rows = r.endpoints.map((e) => `| ${e.method} | \`${e.url}\` | ${e.sites.length} | ${sideWord(e.side)} | ${whenWord(e.when)} |`);
  return [`**${title}**: ${summaryLine(r)}`, "", "| Method | URL | Call sites | Runs on | When |", "| --- | --- | --- | --- | --- |", ...rows].join("\n");
}

/** The headline and one line per endpoint, plain text. */
export function summaryText(s: Snapshot, r: RouteEndpoints): string {
  const route = s.nodes[r.route];
  const title = route?.route?.url ?? (route ? displayName(route) : r.route);
  return [`${title}: ${summaryLine(r)}`, ...r.endpoints.map((e) => `${e.method} ${e.url}  ×${e.sites.length}  ${sideWord(e.side)}, ${whenWord(e.when)}`)].join("\n");
}

/** A curl command for it, placeholders as shell variables: `curl -X POST "$API_URL/trips/$id/bookings"`. */
export function curlTemplate(e: Endpoint): string {
  if (e.via === "trpc") return `curl -X ${e.method === "MUTATION" ? "POST" : "GET"} "$BASE_URL/trpc/${e.url}"`;
  const url = e.url.replace(/\{…\}/g, "$VALUE").replace(/\{([A-Za-z_$][\w$]*)(?:\.[\w$.]+)?\}/g, (_, name: string) => `$${name}`);
  const full = /^(https?:\/\/|\$)/.test(url) ? url : `$BASE_URL${url}`;
  const body = ["POST", "PUT", "PATCH"].includes(e.method) ? ` -H "Content-Type: application/json" -d '{}'` : "";
  return `curl -X ${e.method} "${full}"${body}`;
}

/** One route's line in "Requests per route": its URL and counts. */
export interface RouteRequestRow {
  route: string;
  url: string;
  requests: number;
  load: number;
  event: number;
  server: number;
  client: number;
}
export type RequestSort = "url" | "requests" | "load" | "event" | "server" | "client";

/** Every route's counts, filtered by a text in its URL or an endpoint's (`"/trips"`, `"POST"`), sorted (by URL, or by a count, most first). */
export function routeRequestRows(s: Snapshot, all: Map<string, RouteEndpoints>, query = "", by: RequestSort = "requests", descending = by !== "url"): RouteRequestRow[] {
  const q = query.trim().toLowerCase();
  const rows: RouteRequestRow[] = [];
  for (const [route, r] of all) {
    // (gone since the requests were read)
    if (!s.nodes[route]) continue;
    const url = s.nodes[route].route?.url ?? route;
    if (q && !url.toLowerCase().includes(q) && !r.endpoints.some((e) => `${e.method} ${e.url}`.toLowerCase().includes(q))) continue;
    rows.push({ route, url, requests: r.endpoints.length, load: r.load, event: r.event, server: r.server, client: r.client });
  }
  const sign = descending ? -1 : 1;
  return rows.sort((a, b) => (by === "url" ? a.url.localeCompare(b.url) : a[by] - b[by]) * sign || a.url.localeCompare(b.url));
}

/** A method chip's colour (theme keys httpRead / httpWrite / httpDelete). */
export const methodTone = (method: string): "read" | "write" | "delete" => (method === "DELETE" ? "delete" : /^(GET|HEAD|OPTIONS|QUERY|FIELD|SUBSCRIPTION|INVOKE|EVENT)$/.test(method) ? "read" : "write");

export { templateOf } from "./address.ts";

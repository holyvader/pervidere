import { beforeAll, describe, expect, test } from "bun:test";
import { cpSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Snapshot } from "@pervidere/schema";
import { scan } from "../../scanner/src/scan.ts";
import { buildIndex } from "../src/graph/relations.ts";
import type { MenuEntry } from "@pervidere/design-system";
import { endpointEntries, endpointPaths, headlineEntries, routeRequestsEntries, stepOwnEntries, wayEntries } from "../src/components/views/endpointsMenu.tsx";
import { requestsAreaEntries, requestsMarkdown } from "../src/components/explorer/routesRequestsMenu.tsx";
import { allRouteEndpoints, aroundLabel, type Endpoint, endpointGroups, fromLabel, type PathStep, stepLabel, stepPlace, methodTone, routeRequestRows, curlTemplate, endpointKey, pathText, routeEndpoints, routeEndpointsWork, routesCalling, summaryLine, summaryMarkdown, templateOf } from "../src/graph/routeEndpoints.ts";

/**
 * Endpoints per route (CT1): packages/fixtures/endpoints-app's /trips/[id] reaches six endpoints through
 * its layout, page, components, hooks, a service class and a server action — on the server and in the
 * browser, on load and on clicks.
 */
let s: Snapshot;
beforeAll(async () => {
  const dir = mkdtempSync(join(tmpdir(), "pv-endpoints-"));
  cpSync(resolve(import.meta.dir, "../../fixtures/endpoints-app"), dir, { recursive: true, filter: (p) => !p.includes(".explorer") });
  s = await scan(dir, { cache: false, types: false, mergeSingleExport: false });
});

const rows = (id: string) =>
  routeEndpoints(s, buildIndex(s), id).endpoints.map((e) => `${e.method} ${e.url} ×${e.sites.length} ${e.side} ${e.when}`);

describe("routeEndpoints", () => {
  test("the endpoint set of a route (snapshot)", () => {
    expect(rows("route:/trips/[id]")).toEqual([
      "GET /api/session ×1 client load",
      "GET /trips/{id} ×2 both load",
      "GET /trips/{tripId}/reviews ×1 client load",
      "GET https://weather.example.com/v1/forecast ×1 server load",
      "DELETE {API_URL}/trips/{tripId} ×1 server event",
      "POST /trips/{id}/bookings ×1 client event",
    ]);
    expect(summaryLine(routeEndpoints(s, buildIndex(s), "route:/trips/[id]"))).toBe("6 backend requests (4 on load, 2 on actions) · 3 server, 4 client");
  });
});

describe("paths, other routes, helpers", () => {
  test("every path back to a call site, each step with its line", () => {
    const r = routeEndpoints(s, buildIndex(s), "route:/trips/[id]");
    const byId = r.endpoints.find((e) => e.key === "GET /trips/{}")!;
    expect(byId.sites.map((x) => `${x.side} ${x.when}`)).toEqual(["server load", "client event"]);
    expect(byId.sites.flatMap((x) => x.paths.map((p) => pathText(s, p, byId)))).toEqual([
      "/trips/[id] → <TripPage /> → TripService.get() → GET /trips/{id}",
      "/trips/[id] → <TripPage /> → <BookingPanel /> → TripService.get() → GET /trips/{id}",
    ]);
    const [path] = byId.sites[1]!.paths;
    expect(path!.map((p) => p.line)).toEqual([undefined, 10, 10, 10]);
    const session = r.endpoints.find((e) => e.url === "/api/session")!;
    expect(pathText(s, session.sites[0]!.paths[0]!, session)).toBe("/trips/[id] → <RootLayout /> → <NavBar /> → useSession() → GET /api/session");
    const del = r.endpoints.find((e) => e.method === "DELETE")!;
    expect(pathText(s, del.sites[0]!.paths[0]!, del)).toBe("/trips/[id] → <TripPage /> → <BookingPanel /> → cancelTrip() → DELETE {API_URL}/trips/{tripId}");
    expect(del.sites[0]!.paths[0]!.at(-1)!.via).toBe("action");
  });

  test("the home route, an API route, routes calling an endpoint", () => {
    expect(rows("route:/")).toEqual(["GET /api/session ×1 client load", "GET /trips ×1 server load"]);
    expect(rows("route:/api/session")).toEqual(["GET {API_URL}/me ×1 server load"]);
    // IDE-88 a route at a time for the lists of all routes, stopping after each
    const work = routeEndpointsWork(s, buildIndex(s));
    for (let i = 0; i < 3; i++) expect(work.next().done).toBe(false);
    const all = allRouteEndpoints(s, buildIndex(s));
    expect(work.next()).toEqual({ done: true, value: all });
    expect([...all.keys()].sort()).toEqual(["route:/", "route:/api/session", "route:/trips/[id]"]);
    expect(routesCalling(s, buildIndex(s), "GET /api/session")).toEqual([
      { route: "route:/", sites: 1 },
      { route: "route:/trips/[id]", sites: 1 },
    ]);
  });

  test("templates, keys, curl, summaries", () => {
    expect(templateOf("/users/:id/[…]?page=2")).toBe("/users/{id}/{…}");
    expect(endpointKey("get", "/trips/{id}")).toBe(endpointKey("GET", "/trips/{tripId}"));
    expect(endpointKey("GET", "/trips/{id}")).not.toBe(endpointKey("POST", "/trips/{id}"));
    const r = routeEndpoints(s, buildIndex(s), "route:/trips/[id]");
    const post = r.endpoints.find((e) => e.method === "POST")!;
    expect(curlTemplate(post)).toBe(`curl -X POST "$BASE_URL/trips/$id/bookings" -H "Content-Type: application/json" -d '{}'`);
    const del = r.endpoints.find((e) => e.method === "DELETE")!;
    expect(curlTemplate(del)).toBe(`curl -X DELETE "$API_URL/trips/$tripId"`);
    const md = summaryMarkdown(s, r);
    expect(md.split("\n").slice(0, 4)).toEqual(["**/trips/[id]**: 6 backend requests (4 on load, 2 on actions) · 3 server, 4 client", "", "| Method | URL | Call sites | Runs on | When |", "| --- | --- | --- | --- | --- |"]);
    expect(md).toContain("| GET | `/trips/{id}` | 2 | server + client | on load |");
  });
});

describe("endpointGroups: one line per call, what the paths share said once", () => {
  test("by the component that starts the calls; what's around it apart", () => {
    const r = routeEndpoints(s, buildIndex(s), "route:/trips/[id]");
    const ep = r.endpoints.find((e) => e.key === "GET /trips/{}")!;
    const groups = endpointGroups(ep);
    expect(groups.map((g) => [stepLabel(s, g.start), aroundLabel(g), g.ways.map((w) => w.steps.map((x) => stepLabel(s, x)))])).toEqual([
      ["<TripPage />", "", [["<TripPage />", "TripService.get()"]]],
      ["<BookingPanel />", "inside 1 component", [["<BookingPanel />", "TripService.get()"]]],
    ]);
    expect(fromLabel(s, groups)).toBe("from TripPage and 1 more");
  });

  const step = (id: string, via: PathStep["via"], line?: number): PathStep => ({ id, via, ...(line ? { line } : {}) });
  const route = step("route:/", "route");
  const end = [step("A", "renders", 5), step("load", "call", 9)];
  const ep = (paths: PathStep[][]) => ({ sites: [{ owner: "load", line: 9, side: "client", when: "load", paths }] }) as unknown as Endpoint;

  test("the same calls from a component rendered in two places are one line", () => {
    const [g, ...rest] = endpointGroups(ep([[route, step("X", "renders", 1), ...end], [route, step("Y", "renders", 2), ...end]]));
    expect(rest).toEqual([]);
    expect(g!.ways).toHaveLength(1);
    expect(aroundLabel(g!)).toBe("rendered in 2 places");
  });

  test("two calls of the same function from different lines stay two lines; a component that sends it itself", () => {
    const [g] = endpointGroups(ep([[route, ...end], [route, step("A", "renders", 7), step("load", "call", 9)], [route, step("A", "renders", 11)]]));
    expect(g!.ways.map((w) => w.steps.map((x) => x.line))).toEqual([[5, 9], [7, 9], [11]]);
    expect(aroundLabel(g!)).toBe("");
  });

  test("an index file is named with its folder", () => {
    const at = { nodes: { a: { filePath: "src/AutoAuth/index.ts" }, b: { filePath: "src/client.ts" } } } as unknown as Snapshot;
    expect(stepPlace(at, step("a", "call", 28))).toBe("AutoAuth/index.ts:28");
    expect(stepPlace(at, step("b", "call", 3))).toBe("client.ts:3");
  });
});

const labels = (es: MenuEntry[]) => es.map((e) => (e.type === "separator" ? "|" : String(e.label)));
const sub = (es: MenuEntry[], value: string) => {
  const e = es.find((x) => "value" in x && x.value === value);
  return e?.type === "submenu" ? e.entries : [];
};

describe("the menus", () => {
  const noop = { showSites: () => {}, openSite: () => {}, findUsages: () => {} };
  test("an endpoint row: navigate · Find usages · Copy ▸ · Ask Claude", () => {
    const r = routeEndpoints(s, buildIndex(s), "route:/trips/[id]");
    const ep = r.endpoints.find((e) => e.key === "GET /trips/{}")!;
    const calls: string[] = [];
    const es = endpointEntries(s, r, ep, { showSites: () => calls.push("sites"), openSite: () => calls.push("open"), findUsages: () => calls.push("usages") });
    expect(labels(es)).toEqual(["Show call sites (2)", "Open the call", "|", "Find usages of this endpoint across routes", "|", "Copy", "|", "Ask Claude about this endpoint"]);
    expect(labels(sub(es, "copy"))).toEqual(["URL", "Method and URL", "As curl template", "Call paths"]);
    for (const e of es) if (e.type === "item" && ["sites", "open", "usages"].includes(e.value)) e.onSelect?.();
    expect(calls).toEqual(["sites", "open", "usages"]);
    expect(endpointPaths(s, ep).split("\n")).toHaveLength(2);
    void noop;
  });

  test("a call's line: steps · open · Copy · Ask Claude", () => {
    const ep = routeEndpoints(s, buildIndex(s), "route:/trips/[id]").endpoints.find((e) => e.key === "GET /trips/{}")!;
    const way = endpointGroups(ep)[1]!.ways[0]!;
    const calls: string[] = [];
    const es = wayEntries(s, way, ep, { open: false, toggle: () => calls.push("toggle"), openRequest: () => calls.push("open") });
    expect(labels(es)).toEqual(["Show the steps", "Open the call", "|", "Copy call path", "|", "Ask Claude about this call"]);
    for (const e of es) if (e.type === "item" && ["steps", "open"].includes(e.value)) e.onSelect?.();
    expect(calls).toEqual(["toggle", "open"]);
    expect(labels(wayEntries(s, way, ep, { open: true, toggle: () => {}, openRequest: () => {} }))[0]).toBe("Hide the steps");
  });

  test("a path step, the headline, the details' line, Requests per route", () => {
    const r = routeEndpoints(s, buildIndex(s), "route:/trips/[id]");
    const ep = r.endpoints[0]!;
    const path = ep.sites[0]!.paths[0]!;
    const step = path.at(-1)!;
    const es = stepOwnEntries(s, step, path, ep, () => {});
    expect(labels(es)).toEqual(["Open at this call", "Copy path"]);
    expect(labels(sub(es, "copy-step"))).toEqual(["Call path", "hooks/useSession.ts:6", "useSession()"]);
    expect(labels(stepOwnEntries(s, path[0]!, path, ep, () => {}))).toEqual(["Open", "Copy path"]);
    expect(labels(headlineEntries(s, r, { expandAll: () => {}, collapseAll: () => {}, showRoute: () => {} }))).toEqual([
      "Show the route's details",
      "|",
      "Show all call sites",
      "Collapse all",
      "|",
      "Copy summary as text",
      "Copy summary as Markdown table",
      "|",
      "Ask Claude about these requests",
    ]);
    // CONN-12: the project's untold requests, all at once, from where requests are listed; then what the assistant is at, or proposed
    const withOffer = (offer: { kind: "working" | "review" | "connect"; n: number }) => labels(headlineEntries(s, r, { expandAll: () => {}, collapseAll: () => {}, connect: { offer, run: () => {} } })).slice(-2);
    expect(withOffer({ kind: "connect", n: 3 })).toEqual(["Ask Claude about these requests", "Connect the project's 3 untold requests with Claude"]);
    expect(withOffer({ kind: "review", n: 2 })).toEqual(["Ask Claude about these requests", "Review the 2 proposals for untold requests…"]);
    expect(withOffer({ kind: "working", n: 3 })).toEqual(["Ask Claude about these requests", "Show the requests being connected…"]);
    expect(labels(routeRequestsEntries(s, r, () => {}))).toEqual(["Show endpoints (6)", "|", "Copy summary as text", "Copy summary as Markdown table", "|", "Ask Claude about these requests"]);
    const rows = routeRequestRows(s, allRouteEndpoints(s, buildIndex(s)));
    expect(rows.map((x) => `${x.url} ${x.requests}`)).toEqual(["/trips/[id] 6", "/ 2", "/api/session 1"]);
    expect(routeRequestRows(s, allRouteEndpoints(s, buildIndex(s)), "post").map((x) => x.url)).toEqual(["/trips/[id]"]);
    expect(routeRequestRows(s, allRouteEndpoints(s, buildIndex(s)), "", "url").map((x) => x.url)).toEqual(["/", "/api/session", "/trips/[id]"]);
    expect(labels(requestsAreaEntries(rows, () => {}, "requests"))).toEqual(["Sort by", "|", "Copy as Markdown table"]);
    expect(requestsMarkdown(rows).split("\n")[2]).toBe("| /trips/[id] | 6 | 4 | 2 | 3 | 4 |");
    expect([methodTone("GET"), methodTone("POST"), methodTone("DELETE"), methodTone("QUERY"), methodTone("MUTATION")]).toEqual(["read", "write", "delete", "read", "write"]);
  });
});

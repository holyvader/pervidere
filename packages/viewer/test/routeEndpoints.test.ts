import { beforeAll, describe, expect, test } from "bun:test";
import { cpSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Snapshot } from "@rae/schema";
import { scan } from "../../scanner/src/scan.ts";
import { buildIndex } from "../src/graph/relations.ts";
import { allRouteEndpoints, curlTemplate, endpointKey, pathText, routeEndpoints, routesCalling, summaryLine, summaryMarkdown, templateOf } from "../src/graph/routeEndpoints.ts";

/**
 * Endpoints per route (CT1): packages/fixtures/endpoints-app's /trips/[id] reaches six endpoints through
 * its layout, page, components, hooks, a service class and a server action — on the server and in the
 * browser, on load and on clicks.
 */
let s: Snapshot;
beforeAll(async () => {
  const dir = mkdtempSync(join(tmpdir(), "rae-endpoints-"));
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
    const all = allRouteEndpoints(s, buildIndex(s));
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

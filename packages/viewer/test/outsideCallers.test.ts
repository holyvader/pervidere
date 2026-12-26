import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Backend, Snapshot } from "@pervidere/schema";
import { scan } from "../../scanner/src/scan.ts";
import { API, BILLING, WEB } from "../e2e/backendsFixture.ts";
import { DEFAULT_FILTER } from "../src/graph/routeEndpoints.ts";
import { endpointsReached, outsideCalls } from "../src/graph/outsideCallers.ts";
import { buildIndex } from "../src/graph/relations.ts";

const read = async (files: Record<string, string>): Promise<Snapshot> => {
  const dir = mkdtempSync(join(tmpdir(), "pv-outside-"));
  for (const [p, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), text);
  }
  try {
    return await scan(dir, { cache: false, types: false, mergeSingleExport: false });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};
const shop: Backend = { name: "shop-api", git: "g", answers: ["{API_URL}"] };
const ask = (server: Snapshot, url: string, caller: Snapshot, b: Backend) => {
  const id = Object.values(server.nodes).find((n) => n.route?.url === url)!.id;
  return outsideCalls(server, id, { backends: [b], as: b.name }, caller, buildIndex(caller), DEFAULT_FILTER).map((c) => `${caller.nodes[c.from]!.route?.url ?? caller.nodes[c.from]!.name}: ${c.endpoint.method} ${c.endpoint.url}${c.maybe ? " (maybe)" : ""}`);
};

describe("who asks an endpoint from another repository", () => {
  test("BACK-8 pages and endpoints that ask it, one that may told apart, and nothing by a project that names another", async () => {
    const [web, api, billing] = await Promise.all([read(WEB), read(API), read(BILLING)]);
    expect(ask(api, "/articles/:slug", web, shop)).toEqual(["/article/:slug: GET {API_URL}/articles/{slug}"]);
    expect(ask(api, "/v1/orders/:id", web, shop)).toEqual(["/article/:slug: GET {API_URL}/orders/{id} (maybe)"]);
    expect(ask(api, "/v1/orders/:id", web, { ...shop, picks: { "GET {API_URL}/orders/{id}": "GET /v2/orders/:id" } })).toEqual([]);
    expect(ask(api, "/articles/:slug", web, { ...shop, answers: ["{OTHER}"] })).toEqual([]);
    expect(ask(api, "/articles/:slug", billing, { ...shop, answers: ["{SHOP}"] })).toEqual(["/prices/:slug: GET {SHOP}/articles/{req.params.slug}"]);
  });
  test("what a change reaches: the endpoints whose code calls it", async () => {
    const api = await read(API);
    expect(endpointsReached(api, buildIndex(api), ["src/articles.js#findArticle"]).map((id) => api.nodes[id]!.route!.url)).toEqual(["/articles/:slug"]);
    expect(endpointsReached(api, buildIndex(api), [])).toEqual([]);
  });
  test("an app without routes: its components", async () => {
    const { "src/router.tsx": _router, ...rest } = WEB;
    const [web, api] = await Promise.all([read(rest), read(API)]);
    expect(ask(api, "/articles/:slug", web, shop)).toEqual(["Article: GET {API_URL}/articles/{slug}"]);
  });
});

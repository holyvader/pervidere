import { describe, expect, test } from "bun:test";
import type { ApiCall, Backend, Snapshot } from "@pervidere/schema";
import { addressOf, addressUnknown, backendFor, endpointKey, matchEndpoint, requestKey, restAfter, startOf, startsOf } from "../src/graph/backendMatch.ts";

const server = (...list: string[]) =>
  ({
    nodes: Object.fromEntries(
      list.map((x) => {
        const [m, url] = x.split(" ") as [string, string];
        return [x, { id: x, kind: "route", name: url, filePath: "a.ts", route: { kind: "api", url, methods: [m], files: {} } }];
      }),
    ),
    edges: [],
  }) as unknown as Snapshot;
const call = (method: string, path: string, more: Partial<ApiCall> = {}): ApiCall => ({ via: "fetch", method, path, line: 1, ...more });
const shop: Backend = { name: "shop", git: "g", answers: ["{API_URL}", "https://api.shop.pl", "/api"] };
const users: Backend = { name: "users", git: "g", answers: ["{API_URL}/users"] };
const found = (s: Snapshot, c: ApiCall, b: Backend = shop) => {
  const address = addressOf(c);
  const a = backendFor([b], c, address);
  if (!a) return "no backend";
  const m = matchEndpoint(s, c, a, address);
  return m.kind === "one" ? endpointKey(m.endpoint) : m.kind === "several" ? m.endpoints.map(endpointKey) : "none";
};

describe("which backend and endpoint answer a request", () => {
  const s = server("GET /articles", "GET /articles/feed", "GET /articles/:slug", "POST /articles", "GET /v1/orders/:id", "GET /files/*");
  test("BACK-1 by what the address starts with, the longest first", () => {
    expect(restAfter("/apiary/x", "/api")).toBeUndefined();
    expect(restAfter("/api/x", "/api")).toBe("/x");
    expect(restAfter("/x", "/")).toBe("/x");
    expect(restAfter("https://a.pl/x", "/")).toBeUndefined();
    const c = call("GET", "{API_URL}/users/1");
    expect(backendFor([shop, users], c, addressOf(c))?.backend.name).toBe("users");
    expect(found(s, call("GET", "https://other.pl/articles"))).toBe("no backend");
  });
  test("BACK-1 one that says no start gets what no other takes, but no other server's", () => {
    const rest: Backend = { name: "rest", answers: ["*"] };
    const to = (address: string, list = [rest, users]) => backendFor(list, { via: "fetch" }, address);
    expect(to("{API_URL}/users/1")?.backend.name).toBe("users");
    expect(to("{API_URL}/articles/x")).toMatchObject({ backend: { name: "rest" }, start: "{API_URL}", rest: "/articles/x" });
    expect(to("/")?.backend.name).toBe("rest");
    expect(to("https://api.stripe.com/v1")).toBeUndefined();
    expect(found(s, call("GET", "{API_URL}/articles/feed"), rest)).toBe("GET /articles/feed");
    expect(found(s, call("GET", "/api/articles"), rest)).toBe("GET /articles");
    expect(found(s, call("GET", "/articles"), rest)).toBe("GET /articles");
    expect(found(s, call("GET", "{input}"), rest)).toBe("none");
    expect([startOf("{input}"), startOf("{API_URL}/x"), startOf("https://a.pl/x")]).toEqual([undefined, "{API_URL}", "https://a.pl"]);
    expect([addressUnknown("{input}"), addressUnknown("{API_URL}"), addressUnknown("{url}/x")]).toEqual([true, false, false]);
  });
  test("a client's base goes before the path", () => {
    expect(addressOf(call("GET", "/articles?limit=1", { base: "{API_URL}" }))).toBe("{API_URL}/articles");
    expect(found(s, call("GET", "/articles", { base: "https://api.shop.pl/" }))).toBe("GET /articles");
  });
  test("a word before a parameter, the method, a part before the path, the rest of a path", () => {
    expect(found(s, call("GET", "{API_URL}/articles/feed"))).toBe("GET /articles/feed");
    expect(found(s, call("GET", "{API_URL}/articles/{id}"))).toBe("GET /articles/:slug");
    expect(found(s, call("POST", "/api/articles"))).toBe("POST /articles");
    expect(found(s, call("GET", "{API_URL}/orders/{id}"))).toBe("GET /v1/orders/:id");
    expect(found(s, call("GET", "{API_URL}/files/a/b.png"))).toBe("GET /files/*");
    expect(found(s, call("DELETE", "{API_URL}/articles"))).toBe("none");
    expect(found(server("GET /api/articles", "GET /articles"), call("GET", "/api/articles"))).toBe("GET /api/articles");
  });
  test("BACK-2 several that fit are all given, until one is picked", () => {
    const c = call("GET", "{API_URL}/articles/[…]");
    const two = server("GET /v1/orders/:id", "GET /v2/orders/:id");
    const o = call("GET", "{API_URL}/orders/{id}");
    expect(found(two, o)).toEqual(["GET /v1/orders/:id", "GET /v2/orders/:id"]);
    expect(found(server("GET /articles", "GET /orders"), call("GET", "{API_URL}/{kind}"))).toEqual(["GET /articles", "GET /orders"]);
    expect(found(s, c)).toBe("GET /articles/:slug");
    expect(found(two, o, { ...shop, picks: { [requestKey("GET", addressOf(o))]: "GET /v2/orders/:id" } })).toBe("GET /v2/orders/:id");
    // the endpoint picked is gone: asked again
    expect(found(two, o, { ...shop, picks: { [requestKey("GET", addressOf(o))]: "GET /v3/orders/:id" } })).toEqual(["GET /v1/orders/:id", "GET /v2/orders/:id"]);
  });
  test("what a project's addresses start with, the most used first", () => {
    const web = { nodes: { a: { apiCalls: [call("GET", "{API_URL}/x"), call("GET", "/y", { base: "{API_URL}" }), call("GET", "https://api.stripe.com/v1/x"), call("GET", "/api/z"), call("GET", "{url}")] } } } as unknown as Snapshot;
    expect(startsOf(web)).toEqual([{ start: "{API_URL}", requests: 2 }, { start: "/api", requests: 1 }, { start: "https://api.stripe.com", requests: 1 }]);
  });
});

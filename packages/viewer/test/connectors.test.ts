import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { MenuEntry } from "@pervidere/design-system";
import type { Backend, Connector, GraphNode, Snapshot } from "@pervidere/schema";
import { scan } from "../../scanner/src/scan.ts";
import { connectorEntries, requestEntries } from "../src/components/backends/backendMenus.tsx";
import type { At } from "../src/components/backends/useAnswer.ts";
import { addressOf, addressOpen, backendFor, connectorBackend, connectorEndpoint } from "../src/graph/backendMatch.ts";
import { type CallRow, callTree } from "../src/graph/callTree.ts";
import { connectorWord, indexConnectors, nodeAt, seenOf, setConnectors, suggestFrom } from "../src/graph/connectors.ts";
import { buildIndex } from "../src/graph/relations.ts";
import { routeEndpoints } from "../src/graph/routeEndpoints.ts";
import { useConnectors, withConnector, withoutConnector } from "../src/lib/connectors.ts";
import { CONNECTOR_FILES } from "./connectorFixture.ts";

const getBooking: Connector = { from: { file: "src/api/bookings.ts", name: "getBooking" }, sends: { file: "src/api/send.ts", name: "send" }, request: { method: "GET", path: "/bookings/{id}" }, by: "hand", state: "confirmed" };
// (on a function whose request the code tells: never used)
const known: Connector = { from: { file: "src/api/known.ts", name: "known" }, sends: { file: "src/api/send.ts", name: "send" }, request: { method: "POST", path: "/wrong" }, by: "claude", state: "suggested" };

let dir: string;
const snaps: Snapshot[] = [];
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "pv-connectors-"));
  for (const [p, text] of Object.entries(CONNECTOR_FILES)) {
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), text);
  }
  for (const mergeSingleExport of [true, false]) snaps.push(await scan(dir, { cache: false, types: false, mergeSingleExport }));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

type Api = Extract<CallRow, { kind: "api" }>;
const find = (s: Snapshot, file: string, name: string) => Object.values(s.nodes).find((n) => n.filePath === file && n.name === name && n.kind !== "module")!.id;
const apis = (rows: CallRow[]): Api[] => rows.flatMap((r) => (r.kind === "api" ? [r] : r.kind === "el" ? apis(r.kids) : []));
const under = (s: Snapshot, name: string, list: Connector[] = [getBooking, known]) => apis(callTree(s, buildIndex(s), find(s, "src/pages/booking.tsx", name), undefined, indexConnectors(list)).rows);
const said = (r: Api) => `${r.call.method} ${addressOf(r.call, r.path)}`;
const labels = (l: MenuEntry[]) => l.flatMap((e) => (e.type === "item" || e.type === "submenu" ? [String(e.label)] : []));

describe("backend connectors", () => {
  test("the code alone doesn't tell these requests", () => {
    for (const s of snaps) expect(under(s, "Page", []).map(said)).toEqual(["GET {input}"]);
    expect(["{input}", "{def.path}", "{BASE}{path}", "[…]", "{API}/[…]"].map(addressOpen)).toEqual([true, true, true, true, true]);
    // a path written out, and a server's own address, are told
    expect(["/bookings/{id}", "{API_URL}/bookings", "{API_URL}", "https://api.shop.pl"].map(addressOpen)).toEqual([false, false, false, false]);
  });

  test("CONN-1 a connector stands for the request on the ways through its function, and on no other", () => {
    for (const s of snaps) {
      const [page] = under(s, "Page");
      expect(said(page!)).toBe("GET /bookings/{id}");
      expect(page!.connector).toBe(getBooking);
      // the same sender, reached through another function: as the code leaves it
      const [cancel] = under(s, "Cancel");
      expect(said(cancel!)).toBe("GET {input}");
      expect(cancel!.connector).toBeUndefined();
      // (where one can hang: the way there, the sender last)
      expect(cancel!.way!.map((w) => s.nodes[w.id]!.name)).toEqual(["Cancel", "cancelBooking", "call", "send"]);
    }
  });

  test("CONN-1 a route's endpoints take it too, and again when the connectors change", () => {
    const s = snaps[1]!;
    const index = buildIndex(s);
    const page = find(s, "src/pages/booking.tsx", "Page");
    const route = { id: "route:/booking", kind: "route", name: "/booking", filePath: "src/pages/booking.tsx", route: { url: "/booking", segment: "booking", segmentKind: "static", params: [], kind: "page", files: { page } } } as unknown as GraphNode;
    const withRoute = { ...s, nodes: { ...s.nodes, [route.id]: route } } as Snapshot;
    const urls = () => routeEndpoints(withRoute, index, route.id).endpoints.map((e) => `${e.method} ${e.url}${e.connector ? " *" : ""}`);
    expect(urls()).toEqual(["GET {input}"]);
    setConnectors(withRoute, [getBooking]);
    expect(urls()).toEqual(["GET /bookings/{id} *"]);
    setConnectors(withRoute, []);
    expect(urls()).toEqual(["GET {input}"]);
  });

  test("CONN-2 where the code tells the request, a connector isn't used", () => {
    for (const s of snaps) {
      const [row] = under(s, "Known");
      expect(said(row!)).toBe("GET /api/known");
      expect(row!.connector).toBeUndefined();
      // (it's there for nothing: said so, in step 4)
      expect(row!.spare).toBe(known);
    }
  });

  test("CONN-3 a request a connector tells says who said so", () => {
    const name = (e: string) => ({ claude: "Claude", codex: "Codex", gemini: "Gemini" })[e] ?? e;
    expect(connectorWord(getBooking, name)).toBe("set by hand");
    expect(connectorWord(known, name)).toBe("suggested by Claude");
    expect(connectorWord({ by: "gemini", state: "confirmed" }, name)).toBe("told by Gemini");
  });

  test("CONN-4 a connector that names its backend and endpoint goes there, whatever its address", () => {
    const shop: Backend = { name: "shop-api", answers: ["{API_URL}"] };
    const c: Connector = { ...getBooking, backend: "shop-api", endpoint: "GET /v1/bookings/:id" };
    // (by its address it would go nowhere: no backend answers `/`)
    expect(backendFor([shop], { via: "fetch" }, c.request.path)).toBeUndefined();
    expect(connectorBackend([shop], c)).toMatchObject({ backend: shop, rest: "/bookings/{id}" });
    expect(connectorBackend([shop], getBooking)).toBeUndefined();
    const ep = (url: string, methods: string[]) => ({ id: `route:${url}`, kind: "route", name: url, filePath: "src/app.ts", route: { url, kind: "api", methods, files: {} } }) as unknown as GraphNode;
    const api = { rootDir: "/api", nodes: Object.fromEntries([ep("/v1/bookings/:id", ["GET", "DELETE"]), ep("/v1/bookings", ["GET"])].map((n) => [n.id, n])), edges: [] } as unknown as Snapshot;
    expect(connectorEndpoint(api, c)).toMatchObject({ kind: "one", picked: true, endpoint: { method: "GET", url: "/v1/bookings/:id" } });
    // gone from the backend: none answers, rather than another that looks like it
    expect(connectorEndpoint(api, { ...c, endpoint: "GET /v2/bookings/:id" })).toEqual({ kind: "none" });
    expect(connectorEndpoint(api, getBooking)).toBeUndefined();
  });

  test("CONN-5 the menu of a request the code doesn't tell: set it; of one a connector tells: change, why, confirm, and Remove last", () => {
    const s = snaps[1]!;
    const at: At = { root: s.rootDir, snapshot: s, index: buildIndex(s), chain: [] };
    const [cancel] = under(s, "Cancel");
    expect(labels(requestEntries(at, cancel!.call, undefined, "{input}", cancel!.owner, cancel))).toEqual(["Open the call", "Set what this request is…", "Say which backend answers it…", "Copy", "Ask Claude what this request is…", "Ask Claude about this request"]);
    const [page] = under(s, "Page");
    expect(labels(requestEntries(at, page!.call, undefined, "/bookings/{id}", page!.owner, page))).toEqual(["Open the call", "Change what this request is…", "Say which backend answers it…", "Copy", "Ask Claude about this request", "Remove the connector"]);
    const told = { ...page!, connector: { ...known, because: [{ file: "src/api/client.ts", line: 4, text: "const def = registry[name]!;" }] } };
    expect(labels(connectorEntries(at, told).own)).toEqual(["Change what this request is…", "Show why", "Confirm it"]);
    // a request the code tells has none of it; nor one inside a backend, which is its own project's to say
    const [row] = under(s, "Known", []);
    expect(labels(requestEntries(at, row!.call, undefined, "/api/known", row!.owner, row))).toEqual(["Open the call", "Say which backend answers it…", "Copy", "Ask Claude about this request"]);
    expect(connectorEntries({ ...at, chain: [{ name: "shop-api", dir: "/api", endpoint: "e" }] }, cancel!)).toEqual({ own: [], last: [] });
  });

  test("where a connector hangs by default: the nearest function only one place calls", () => {
    const way = ["Page", "getBooking", "call", "send"].map((id) => ({ id }));
    const callers: Record<string, number> = { Page: 0, getBooking: 1, call: 2, send: 2 };
    expect(suggestFrom(way, (w) => callers[w.id]!)).toEqual({ id: "getBooking" });
    // all of them shared: the one right above the sender
    expect(suggestFrom(way, () => 3)).toEqual({ id: "call" });
    expect(suggestFrom([{ id: "send" }], () => 3)).toEqual({ id: "send" });
  });

  test("a connector's function is found again by its file and name; gone, it isn't", () => {
    for (const s of snaps) {
      expect(s.nodes[nodeAt(s, getBooking.from)!.id]!.name).toBe("getBooking");
      expect(seenOf(s, getBooking.from)).toBeString();
      expect(nodeAt(s, { file: "src/api/bookings.ts", name: "renamed" })).toBeUndefined();
    }
  });

  test("one connector a function and a sender: a new one takes the old one's place", () => {
    const next = { ...getBooking, request: { method: "GET", path: "/v2/bookings/{id}" } };
    expect(withConnector([getBooking, known], next)).toEqual([known, next]);
    // moved to another function: the one it was goes
    const moved = { ...getBooking, from: { file: "src/pages/booking.tsx", name: "Page" } };
    expect(withConnector([getBooking, known], moved, getBooking)).toEqual([known, moved]);
    expect(withoutConnector([getBooking, known], getBooking)).toEqual([known]);
    expect(useConnectors.getState().lists).toEqual({});
  });
});

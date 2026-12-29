import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Snapshot } from "@pervidere/schema";
import { scan } from "../../scanner/src/scan.ts";
import { addressOf, backendFor } from "../src/graph/backendMatch.ts";
import { type CallRow, callTree } from "../src/graph/callTree.ts";
import { buildIndex } from "../src/graph/relations.ts";
import { GENERATED_CLIENT_FILES } from "./generatedClientFixture.ts";

/**
 * Bart, 2026-12-29: behind `CustomerAccountApiService.getBooking` the call tree ended in `GET '{input}'`
 * (fetchWithTimeout): the client is made by openapi-generator, whose methods hand `{ path, method }` to a
 * runtime that sends it with a fetch function from a configuration object.
 */
const EXTRA: Record<string, string> = {
  // other generators' shapes, and a function of the project's own that is read to send what it's given
  "src/other.ts": [
    "const send = (o: { url: string; method: string }) => (globalThis as any).http(o);",
    "export async function orval() { return send({ url: `/pets`, method: 'GET' }); }",
    "export async function heyApi(options: any) { return (options.client ?? (globalThis as any).client).delete({ url: '/pets/{petId}', ...options }); }",
    "export async function notOne() { return send({ url: 'pets', method: 'GET' }); }",
    "async function own({ path, method }: { path: string; method: string }) { return fetch(`https://api.example.com${path}`, { method }); }",
    "export async function read() { return own({ path: '/read', method: 'PUT' }); }",
  ].join("\n"),
};

let dir: string;
const snaps: Snapshot[] = [];
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "pv-generated-"));
  for (const [p, text] of Object.entries({ ...GENERATED_CLIENT_FILES, ...EXTRA })) {
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), text);
  }
  for (const mergeSingleExport of [true, false]) snaps.push(await scan(dir, { cache: false, types: false, mergeSingleExport }));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const find = (s: Snapshot, file: string, name: string) => Object.values(s.nodes).find((n) => n.filePath === file && n.name === name && n.kind !== "module")!.id;
/** Every request under an element, with the way there. */
const requests = (s: Snapshot, rows: CallRow[], way: string[] = []): string[] =>
  rows.flatMap((r) => (r.kind === "api" ? [`${way.join(" > ")} | ${r.call.method} ${addressOf(r.call, r.path)}`] : r.kind === "el" ? requests(s, r.kids, [...way, s.nodes[r.id]!.name + (r.member ? `.${r.member}` : "")]) : []));
const under = (s: Snapshot, file: string, name: string) => requests(s, callTree(s, buildIndex(s), find(s, file, name)).rows);

describe("requests of a generated client", () => {
  test("REQ-4 a method's request is told with its method, path and the base its client is made with", () => {
    for (const s of snaps) {
      expect(under(s, "src/pages/booking.tsx", "Page")).toContain("fetchBooking > CustomerAccountApiService.getBooking > BookingApi.getBooking > BookingApi.getBookingRaw | GET {CUSTOMER_ACCOUNT_API_URL}/bookings/{id}");
      expect(under(s, "src/pages/booking.tsx", "Cancel")).toContain("cancelBooking > CustomerAccountApiService.cancel > BookingApi.cancelBooking > BookingApi.cancelBookingRaw | POST {CUSTOMER_ACCOUNT_API_URL}/bookings/{id}/cancel");
    }
  });

  test("REQ-4 the request says what it was handed to, and a backend that answers the base takes it", () => {
    const s = snaps[1]!;
    const call = s.nodes[find(s, "src/services/customer/generated/apis/BookingApi.ts", "BookingApi")]!.apiCalls!.find((a) => a.method === "GET")!;
    expect(call).toMatchObject({ via: "http", through: "request", path: "/bookings/{id}", base: "{CUSTOMER_ACCOUNT_API_URL}" });
    const backend = { name: "customer", answers: ["{CUSTOMER_ACCOUNT_API_URL}"] };
    expect(backendFor([backend], call, addressOf(call))).toMatchObject({ backend, rest: "/bookings/{id}" });
  });

  test("REQ-4 other generators' shapes: an object with url and method, a verb called with an object", () => {
    for (const s of snaps) {
      expect(under(s, "src/other.ts", "orval")).toEqual([" | GET /pets"]);
      expect(under(s, "src/other.ts", "heyApi")).toEqual([" | DELETE /pets/{petId}"]);
      // not a path: nothing is made of it
      expect(under(s, "src/other.ts", "notOne")).toEqual([]);
    }
  });

  test("REQ-4 a function that is read to send what it's given tells the request itself, once", () => {
    for (const s of snaps) expect(under(s, "src/other.ts", "read")).toEqual(["own | PUT https://api.example.com/read"]);
  });

  test("REQ-5 an instance a function of the file gave back: taken apart, kept whole, or alone", () => {
    for (const s of snaps) {
      // `const { bookingApi } = await X.initialize()`, `const apis = await this.initialize(); apis.bookingApi.m()`, `const api = await X.one()`
      expect(under(s, "src/pages/booking.tsx", "Page").some((r) => r.includes("BookingApi.getBooking >"))).toBe(true);
      expect(under(s, "src/pages/booking.tsx", "Cancel").some((r) => r.includes("BookingApi.cancelBooking >"))).toBe(true);
      expect(under(s, "src/pages/booking.tsx", "Payments")).toContain("listPayments > CustomerAccountApiService.payments > PaymentApi.listPayments > PaymentApi.listPaymentsRaw | GET {CUSTOMER_ACCOUNT_API_URL}/payments");
    }
  });

  test("REQ-6 where the client is only made, none of its methods' requests show", () => {
    for (const s of snaps) {
      const all = under(s, "src/pages/booking.tsx", "Page");
      expect(all.filter((r) => r.includes("/bookings/"))).toHaveLength(1);
      expect(all.some((r) => r.includes("/payments"))).toBe(false);
      // the class itself still lists them all
      expect(under(s, "src/services/customer/generated/apis/BookingApi.ts", "BookingApi").map((r) => r.split(" | ")[1])).toEqual(["GET {CUSTOMER_ACCOUNT_API_URL}/bookings/{id}", "POST {CUSTOMER_ACCOUNT_API_URL}/bookings/{id}/cancel"]);
    }
  });
});

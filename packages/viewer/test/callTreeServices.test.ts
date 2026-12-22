import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Snapshot } from "@pervidere/schema";
import { scan } from "../../scanner/src/scan.ts";
import { type CallRow, callTree, fillUrl } from "../src/graph/callTree.ts";
import { buildIndex } from "../src/graph/relations.ts";

/**
 * API calls behind service classes and helpers (Bart, 2026-12-18: `await Promise.all([ReservationService.fetchOngoingReservations(), …])`
 * showed nothing): exported instances, static methods, inherited methods, URL constants in other files, a
 * fetch helper's URL parameter filled in from each caller, `this.http`, `axios({ url })`.
 */
const FILES: Record<string, string> = {
  "package.json": `{ "name": "services-app", "dependencies": { "axios": "1.0.0" } }`,
  "node_modules/axios/package.json": `{ "name": "axios", "main": "index.js" }`,
  "node_modules/axios/index.js": `module.exports = {};`,
  "src/endpoints.ts": [
    `export const API_URL = process.env.NEXT_PUBLIC_API_URL;`,
    `export const BASE = '/api/v2';`,
    `export const ENDPOINTS = { ONGOING: \`\${BASE}/reservations/ongoing\`, BY_ID: (id: string) => \`\${BASE}/reservations/\${id}\` } as const;`,
  ].join("\n"),
  "src/http.ts": [
    `import axios from 'axios';`,
    `import { API_URL } from './endpoints';`,
    `export const axiosInstance = axios.create({ baseURL: API_URL });`,
    `export async function fetchWithAuth(url: string, init?: RequestInit) {`,
    `  const res = await fetch(\`\${API_URL}\${url}\`, { ...init, headers: {} });`,
    `  return res.json();`,
    `}`,
    `export class BaseService {`,
    `  protected static async get(path: string) {`,
    `    return fetchWithAuth(path);`,
    `  }`,
    `}`,
  ].join("\n"),
  "src/ReservationService.ts": [
    `import axios from 'axios';`,
    `import { axiosInstance, fetchWithAuth, BaseService } from './http';`,
    `import { ENDPOINTS } from './endpoints';`,
    `const PAGE = '/reservations/upcoming';`,
    `export class ReservationService extends BaseService {`,
    `  static async fetchOngoingReservations() {`,
    `    const { data } = await axiosInstance.get(ENDPOINTS.ONGOING);`,
    `    return data;`,
    `  }`,
    `  static async fetchUpcomingReservations(page: number) {`,
    `    return fetchWithAuth(\`\${PAGE}?page=\${page}\`);`,
    `  }`,
    `  static async fetchPast() {`,
    `    return this.get('/reservations/past');`,
    `  }`,
    `  static async cancel(id: string) {`,
    `    return axios({ url: ENDPOINTS.BY_ID(id), method: 'delete' });`,
    `  }`,
    `}`,
    `class BookingApi {`,
    `  private http = axiosInstance;`,
    `  list() {`,
    `    return this.http.get('/bookings');`,
    `  }`,
    `  all() {`,
    `    return this.list();`,
    `  }`,
    `}`,
    `export const bookingApi = new BookingApi();`,
  ].join("\n"),
  "src/page.tsx": [
    `import { ReservationService, bookingApi } from './ReservationService';`,
    `export default async function Page({ currentPage }: { currentPage: number }) {`,
    `  const [ongoing, upcoming] = await Promise.all([`,
    `    ReservationService.fetchOngoingReservations(),`,
    `    ReservationService.fetchUpcomingReservations(currentPage),`,
    `  ]);`,
    `  await ReservationService.fetchPast();`,
    `  await ReservationService.cancel('1');`,
    `  await bookingApi.all();`,
    `  return <div>{ongoing}{upcoming}</div>;`,
    `}`,
  ].join("\n"),
};

let dir: string;
let s: Snapshot;
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "pv-services-"));
  for (const [p, text] of Object.entries(FILES)) {
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), text);
  }
  s = await scan(dir, { cache: false, types: false, mergeSingleExport: false });
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** The tree as text: `Name.member()` rows, API rows as `GET /path`, two spaces a level; libraries left out. */
const lines = (rows: CallRow[], depth = 0): string[] =>
  rows.flatMap((r) => {
    const pad = "  ".repeat(depth);
    if (r.kind === "el") return [`${pad}${s.nodes[r.id]?.name}${r.member ? `.${r.member}` : ""}()`, ...lines(r.kids, depth + 1)];
    if (r.kind === "api") return [`${pad}${r.call.method} ${r.path ?? r.call.path}`];
    return [];
  });

describe("call tree: API calls behind services", () => {
  test("static methods in Promise.all, inherited methods, an exported instance, URL constants from other files and helpers' URL parameters", () => {
    const id = Object.keys(s.nodes).find((k) => k.startsWith("src/page.tsx#"))!;
    expect(lines(callTree(s, buildIndex(s), id).rows)).toEqual([
      "ReservationService.fetchOngoingReservations()",
      "  GET /api/v2/reservations/ongoing",
      "ReservationService.fetchUpcomingReservations()",
      "  fetchWithAuth()",
      "    GET {API_URL}/reservations/upcoming",
      "ReservationService.fetchPast()",
      "  BaseService.get()",
      "    fetchWithAuth()",
      "      GET {API_URL}/reservations/past",
      "ReservationService.cancel()",
      "  DELETE /api/v2/reservations/{id}",
      "BookingApi.all()",
      "  BookingApi.list()",
      "    GET /bookings",
    ]);
  });

  test("the helper on its own shows its parameter by name", () => {
    expect(s.nodes["src/http.ts#fetchWithAuth"]?.apiCalls?.map((a) => a.path)).toEqual(["{API_URL}{url}"]);
  });

  test("an axios({ url }) call is its API row, not also a library row", () => {
    const rows = callTree(s, buildIndex(s), "src/ReservationService.ts#ReservationService").rows;
    const all = (rs: CallRow[]): CallRow[] => rs.flatMap((r) => [r, ...("kids" in r ? all(r.kids) : [])]);
    expect(all(rows).some((r) => r.kind === "lib" && r.name.startsWith("axios"))).toBe(false);
  });

  test("fillUrl: names the call site handed in, the rest left", () => {
    expect(fillUrl("{API_URL}{url}", new Map([["url", "/x"]]))).toBe("{API_URL}/x");
    expect(fillUrl("/a/{id}", undefined)).toBe("/a/{id}");
  });
});

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Snapshot } from "@pervidere/schema";
import { scan } from "../../scanner/src/scan.ts";
import { type CallRow, callTree } from "../src/graph/callTree.ts";
import { buildIndex } from "../src/graph/relations.ts";
import { routeEndpoints } from "../src/graph/routeEndpoints.ts";

/**
 * Bart, 2026-12-23: `await PaymentService.getTransactionStatus(…)` was missing from the call tree (its
 * service wasn't a class or an object written out in place), and Endpoints showed `{url.toString}`.
 */
const BODY = "const res = await fetch(`/api/tx/${id}`); return res.json();";
const METHOD = `async getStatus(id: string, reservation: number) { ${BODY} }`;
const OTHER = "\nasync other() { return fetch('/api/other'); }";

/** Ways to write a service: its file's text (and other files), all exporting `S`. */
const SHAPES: Record<string, Record<string, string>> = {
  staticClass: { "index.ts": `export class S { static ${METHOD} \nstatic async other() { return fetch('/api/other'); } }` },
  cachedMethod: { "index.ts": `import { cache } from 'react';\nexport class S { static getStatus = cache(async (id: string, r: number) => { ${BODY} }); \nstatic async other() { return fetch('/api/other'); } }` },
  object: { "index.ts": `export const S = { ${METHOD}, ${OTHER} } as const;` },
  objectOfNames: { "index.ts": `const load = async (id: string, r: number) => { ${BODY} };\nasync function other() { return fetch('/api/other'); }\nexport const S = { getStatus: load, other };` },
  frozen: { "index.ts": `export const S = Object.freeze({ ${METHOD}, ${OTHER} });` },
  cachedObject: { "index.ts": `import { cache } from 'react';\nexport const S = { getStatus: cache(async (id: string, r: number) => { ${BODY} }), ${OTHER} };` },
  singleton: { "index.ts": `class Impl { static getInstance() { return new Impl(); } ${METHOD} ${OTHER} }\nexport const S = Impl.getInstance();` },
  wrappedInstance: { "impl.ts": `export class Impl { ${METHOD} ${OTHER} }`, "index.ts": `import { withLog } from '../../withLog';\nimport { Impl } from './impl';\nexport const S = withLog(new Impl());` },
  wrappedClass: { "index.ts": `import { withLog } from '../../withLog';\nclass Impl { static ${METHOD} \nstatic async other() { return fetch('/api/other'); } }\nexport const S = withLog(Impl);` },
  creator: { "index.ts": `const createS = () => ({ ${METHOD}, ${OTHER} });\nexport const S = createS();` },
  creatorOfNames: { "index.ts": `function createS() { const getStatus = async (id: string, r: number) => { ${BODY} };\n${OTHER.replace("async", "async function").trim()} return { getStatus, other }; }\nexport const S = createS();` },
  namespace: { "api.ts": `export async function getStatus(id: string, r: number) { ${BODY} }\nexport ${OTHER.replace("async", "async function").trim()}`, "index.ts": `export * as S from './api';` },
  defaultObject: { "api.ts": `const getStatus = async (id: string, r: number) => { ${BODY} };\nexport default { getStatus, ${OTHER} };`, "index.ts": `export { default as S } from './api';` },
};
const names = Object.keys(SHAPES);
const FILES: Record<string, string> = {
  "package.json": `{ "name": "shapes", "dependencies": { "react": "19.0.0" } }`,
  "src/withLog.ts": "export function withLog<T>(x: T): T { return x; }",
  "src/made.ts": "export const Made = (globalThis as any).registry.payments;",
  "src/base.ts": "export const API = 'https://api.example.com';",
  ...Object.fromEntries(names.flatMap((n) => Object.entries(SHAPES[n]!).map(([f, text]) => [`src/s/${n}/${f}`, text]))),
  ...Object.fromEntries(
    names.map((n) => [
      `src/pages/${n}.tsx`,
      [
        `import { S as PaymentService } from '../s/${n}';`,
        "export default async function Page(props: { params: Promise<{ id: string }>; searchParams: Promise<{ transactionId?: string }> }) {",
        "  const searchParams = await props.searchParams;",
        "  const params = await props.params;",
        "  const status = await PaymentService.getStatus(",
        "    searchParams.transactionId ?? params.id,",
        "    Number(params.id),",
        "  );",
        "  return <div>{status}</div>;",
        "}",
      ].join("\n"),
    ]),
  ),
  "src/pages/order.tsx": [
    "import { Made } from '../made';",
    "import { Gone } from '../gone';",
    "import { withLog } from '../withLog';",
    "export default async function Order() {",
    "  withLog(1);",
    "  await Made.getStatus('1');",
    "  await fetch('/api/between');",
    "  await Gone.getStatus('1');",
    "  return <div />;",
    "}",
  ].join("\n"),
  "src/urls.ts": [
    "import { API } from './base';",
    "const HOST = process.env.API_HOST;",
    "export async function fetchWithTimeout(url: URL | string, init?: RequestInit) { return fetch(url.toString(), init); }",
    "export async function twice() {",
    "  await fetchWithTimeout('/api/a');",
    "  await fetchWithTimeout(new URL('/api/b', API));",
    "}",
    "export class CustomerService {",
    "  private base = `${API}/v1`;",
    "  async link(id: string) { const url = new URL(`/customers/${id}/link`, API); url.searchParams.set('x', '1'); return fetchWithTimeout(url, { method: 'GET' }); }",
    "  async init() { const url = new URL('/customers/init', HOST); return fetchWithTimeout(url); }",
    "  async direct() { const url = new URL('/customers/direct?x=1', API); return fetch(url.toString(), { method: 'POST' }); }",
    "  async href() { const url = new URL('customers/href', `${API}/v2/`); return fetch(url.href); }",
    "  async field() { return fetch(`${this.base}/field`); }",
    "  async request() { return fetch(new Request('/customers/request', { method: 'PUT' })); }",
    "  async either(path?: string) { return fetch(path ?? '/customers/either'); }",
    "  async unknown() { const url = this.pick(); return fetch(url.toString()); }",
    "  pick(): any { return Math.random(); }",
    "}",
  ].join("\n"),
};

let dir: string;
const snaps: Snapshot[] = [];
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "pv-shapes-"));
  for (const [p, text] of Object.entries(FILES)) {
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), text);
  }
  for (const mergeSingleExport of [true, false]) snaps.push(await scan(dir, { cache: false, types: false, mergeSingleExport }));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const apis = (rows: CallRow[]): string[] => rows.flatMap((r) => (r.kind === "api" ? [`${r.call.method} ${r.path ?? r.call.path}`] : r.kind === "el" ? apis(r.kids) : []));
const find = (s: Snapshot, file: string, name: string) => Object.values(s.nodes).find((n) => n.filePath === file && n.name.startsWith(name) && n.kind !== "module")!.id;

describe("a service's method, however the service is written", () => {
  for (const n of names)
    test(n, () => {
      for (const s of snaps) {
        const rows = callTree(s, buildIndex(s), find(s, `src/pages/${n}.tsx`, "Page")).rows;
        // only what that method calls, not its neighbour's
        expect(apis(rows)).toEqual(["GET /api/tx/{id}"]);
      }
    });

  test("one whose code can't be told is still a row, in the order written", () => {
    for (const s of snaps) {
      const rows = callTree(s, buildIndex(s), find(s, "src/pages/order.tsx", "Order")).rows;
      expect(rows.map((r) => (r.kind === "lib" ? r.name : r.kind === "api" ? r.call.path : r.kind === "el" ? s.nodes[r.id]!.name : r.kind))).toEqual(["withLog", "Made.getStatus", "/api/between", "Gone.getStatus"]);
    }
  });
});

describe("addresses of URL objects", () => {
  const method = (name: string) => {
    const s = snaps[1]!;
    const id = find(s, "src/urls.ts", "CustomerService");
    const fn = s.nodes[id]!.functions!.find((f) => f.name === name)!;
    return { s, id, fn };
  };
  const own = (name: string) => {
    const { s, id, fn } = method(name);
    return s.nodes[id]!.apiCalls!.filter((a) => a.line === fn.loc.line).map((a) => `${a.method} ${a.path}`);
  };
  test("each method's own `url`, joined with its base", () => {
    expect(own("direct")).toEqual(["POST https://api.example.com/customers/direct"]);
    expect(own("href")).toEqual(["GET https://api.example.com/v2/customers/href"]);
    expect(own("field")).toEqual(["GET https://api.example.com/v1/field"]);
    expect(own("request")).toEqual(["PUT /customers/request"]);
    expect(own("either")).toEqual(["GET {path}"]);
  });
  test("one that can't be read is its variable's name, never the method called on it", () => {
    expect(own("unknown").join()).not.toContain("toString");
  });
  test("a helper's `url.toString()` is what each caller hands it", () => {
    const { s, id } = method("link");
    expect(s.nodes[find(s, "src/urls.ts", "fetchWithTimeout")]!.apiCalls!.map((a) => a.path)).toEqual(["{url}"]);
    const all = apis(callTree(s, buildIndex(s), id).rows);
    expect(all).toContain("GET https://api.example.com/customers/{id}/link");
    expect(all.some((a) => a.endsWith("/customers/init"))).toBe(true);
  });
  test("a helper called twice with different URLs is two endpoints", () => {
    const s = snaps[1]!;
    const ends = routeEndpoints(s, buildIndex(s), find(s, "src/urls.ts", "twice")).endpoints.map((e) => e.url);
    expect(ends.sort()).toEqual(["/api/a", "https://api.example.com/api/b"]);
  });
});

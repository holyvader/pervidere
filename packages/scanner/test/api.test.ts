import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Snapshot } from "@pervidere/schema";
import { scan } from "../src/scan.ts";

/** API calls (the call graph's leaves: the API may be another repo or language) and React Query data. */
const FILES: Record<string, string> = {
  "package.json": `{ "name": "api-app" }`,
  "src/client.ts": `export const api: any = {};\nexport const http: any = {};\nexport const trpc: any = {};\n`,
  "src/users.ts": [
    `import { api, http, trpc } from './client';`,
    `declare function queryOptions(o: unknown): unknown;`,
    `declare function useMutation(o: unknown): unknown;`,
    `declare const queryClient: any;`,
    `export const userById = (id: string) => queryOptions({ queryKey: ['users', id], queryFn: () => api.users[':id'].$get({ param: { id } }) });`,
    `export async function saveUser(id: string, body: unknown) { return fetch(\`/api/users/\${id}\`, { method: 'PUT', body: JSON.stringify(body) }); }`,
    `export function listOrders() { return http.get('/orders'); }`,
    `export function profile() { return trpc.user.profile.useQuery(); }`,
    `export function useRename(id: string) { return useMutation({ mutationFn: () => api.users[':id'].$patch({}), onSuccess: () => queryClient.invalidateQueries({ queryKey: ['users'] }) }); }`,
    `export function external() { return fetch('https://payments.example.com/v1/charges', { method: 'POST' }); }`,
  ].join("\n"),
};

let dir: string;
let s: Snapshot;
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "pv-api-"));
  for (const [p, text] of Object.entries(FILES)) {
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), text);
  }
  s = await scan(dir, { cache: false, types: false, mergeSingleExport: false });
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const calls = (name: string) => s.nodes[`src/users.ts#${name}`]?.apiCalls?.map((c) => `${c.via} ${c.method} ${c.path}${c.client ? ` (${c.client})` : ""}`);

describe("API calls and React Query", () => {
  test("a typed RPC client's chain is the path; the query its key", () => {
    expect(calls("userById")).toEqual(["rpc GET /users/:id (api)"]);
    expect(s.nodes["src/users.ts#userById"]?.queries).toEqual([{ kind: "query", key: ["users", "{id}"], line: 5 }]);
  });
  test("fetch with its method; a template's names in braces; another service's URL as written", () => {
    expect(calls("saveUser")).toEqual(["fetch PUT /api/users/{id}"]);
    expect(calls("external")).toEqual(["fetch POST https://payments.example.com/v1/charges"]);
  });
  test("an HTTP client's method; a tRPC procedure", () => {
    expect(calls("listOrders")).toEqual(["http GET /orders (http)"]);
    expect(calls("profile")).toEqual(["trpc QUERY user.profile (trpc)"]);
  });
  test("a mutation, its API call and the keys it invalidates", () => {
    const n = s.nodes["src/users.ts#useRename"]!;
    expect(calls("useRename")).toEqual(["rpc PATCH /users/:id (api)"]);
    expect(n.queries?.map((q) => q.kind)).toEqual(["mutation"]);
    expect(n.invalidatesQueries).toEqual([["users"]]);
  });
});

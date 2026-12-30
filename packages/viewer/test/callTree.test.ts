import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Snapshot } from "@pervidere/schema";
import { scan } from "../../scanner/src/scan.ts";
import { type CallRow, callersOf, callTree, hasCallTree, signatureOf } from "../src/graph/callTree.ts";
import { buildIndex } from "../src/graph/relations.ts";

const FILES: Record<string, string> = {
  "package.json": `{ "name": "calls-app" }`,
  "src/client.ts": `export const api: any = {};\n`,
  "src/users.tsx": [
    `import { api } from './client';`,
    `import { queryOptions, useMutation, useQuery } from '@tanstack/react-query';`,
    `import { useState } from 'react';`,
    `import { useParams, getRouteApi } from '@tanstack/react-router'; const route = getRouteApi('/users/$id');`,
    `declare const queryClient: any;`,
    `export const userById = (id: string) => queryOptions({ queryKey: ['users', id], queryFn: () => api.users[':id'].$get({ param: { id } }) });`,
    `function normalize(x: string) { return trim(x); }`,
    `function trim(x: string) { userById(x); return x.trim(); }`,
    `export function useRename(id: string) { useState(0); useParams({ strict: false }); return useMutation({ mutationFn: () => { normalize(id); return api.users[':id'].$patch({}); }, onSuccess: () => queryClient.invalidateQueries({ queryKey: ['users'] }) }); }`,
    `export function UserPage({ id }: { id: string }) { useQuery(userById(id)); route.useSearch(); return null; }`,
    `export function RenameButton({ id }: { id: string }) { useRename(id); return null; }`,
    `declare function createContext(v: unknown): any;`,
    `declare function useContext(c: unknown): any;`,
    `export const ThemeContext = createContext(null);`,
    `function trimmed(x: string) { return x.trim(); }`,
    `export function useTheme() { const t = useContext(ThemeContext); return trimmed(t); }`,
    `export function ThemeRoot() { return <ThemeContext.Provider value={1}><Themed /></ThemeContext.Provider>; }`,
    `export function Themed() { useTheme(); return null; }`,
    `export type User = { id: string };`,
  ].join("\n"),
  "src/repo.ts": [
    `import type { User } from './users';`,
    `export class UserRepo {`,
    `  find(id: string, opts?: { deep: boolean }): User | undefined {`,
    `    return undefined;`,
    `  }`,
    `  save(user: User): Promise<void> {`,
    `    return fetch('/api/users', { method: 'POST' }).then(() => undefined);`,
    `  }`,
    `}`,
    `export class UserService {`,
    `  constructor(private repo: UserRepo) {}`,
    `  rename(id: string): void {`,
    `    this.repo.find(id);`,
    `  }`,
    `  persist(user: User) {`,
    `    return this.repo.save(user);`,
    `  }`,
    `}`,
    `export function useUsers(service: UserService, repo: UserRepo) {`,
    `  service.rename('1');`,
    `  service.persist({ id: '1' });`,
    `  repo.find('1');`,
    `}`,
  ].join("\n"),
};

let dir: string;
let s: Snapshot;
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "pv-calls-"));
  for (const [p, text] of Object.entries(FILES)) {
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), text);
  }
  s = await scan(dir, { cache: false, types: false, mergeSingleExport: false });
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const id = (name: string) => `src/users.tsx#${name}`;
/** A row as text, its rows indented under it. */
const text = (rows: CallRow[], depth = 0): string[] =>
  rows.flatMap((r) => {
    const pad = "  ".repeat(depth);
    if (r.kind === "db") return [`${pad}db ${r.call.name}.${r.call.op}`];
    if (r.kind === "el") return [`${pad}${s.nodes[r.id]!.name}`, ...text(r.kids, depth + 1)];
    if (r.kind === "api") return [`${pad}${r.call.method} ${r.call.path}`];
    if (r.kind === "invalidates") return [`${pad}invalidates ${r.key.join("/")}`, ...text(r.kids, depth + 1)];
    if (r.kind === "lib") return [`${pad}lib ${r.name}`];
    if (r.kind === "context") return [`${pad}context ${r.name} from ${r.providers.map((x) => s.nodes[x]!.name).join(",")}`];
    if (r.kind === "was") return [];
    return [`${pad}query ${s.nodes[r.id]!.name} read by ${r.readers.map((x) => s.nodes[x]!.name).join(",")}`];
  });

describe("call tree", () => {
  test("every call: the hook, its API call (a leaf), the helpers and the query under them, what it invalidates and who reads that", () => {
    const { rows } = callTree(s, buildIndex(s), id("RenameButton"));
    expect(text(rows)).toEqual([
      "useRename",
      "  PATCH /users/:id",
      "  lib useParams",
      "  lib useMutation",
      "  normalize",
      "    trim",
      "      userById",
      "        GET /users/:id",
      "        lib queryOptions",
      "  invalidates users",
      "    query userById read by trim,UserPage",
    ]);
  });
  test("libraries' hooks and functions are leaves with their package; React's own (useState…) left out", () => {
    const [hook] = callTree(s, buildIndex(s), id("RenameButton")).rows as Extract<CallRow, { kind: "el" }>[];
    const libs = hook!.kids.filter((r): r is Extract<CallRow, { kind: "lib" }> => r.kind === "lib");
    expect(libs.map((l) => `${l.name} ${l.lib && s.nodes[l.lib]!.name}`)).toEqual(["useParams @tanstack/react-router", "useMutation @tanstack/react-query"]);
  });
  test("a hook on what a library's function made (route = getRouteApi(…); route.useSearch()) is that library's", () => {
    const rows = callTree(s, buildIndex(s), id("UserPage")).rows;
    const lib = rows.find((r): r is Extract<CallRow, { kind: "lib" }> => r.kind === "lib" && r.name === "route.useSearch");
    expect(lib?.lib && s.nodes[lib.lib]!.name).toBe("@tanstack/react-router");
  });
  test("each call's site: the caller, the line and the column (EXTRACT_VERSION 34)", () => {
    const [hook] = callTree(s, buildIndex(s), id("RenameButton")).rows as Extract<CallRow, { kind: "el" }>[];
    expect(hook!.site).toEqual({ from: id("RenameButton"), line: 11, col: 56 });
    const normalize = hook!.kids.find((r) => r.kind === "el" && r.id === id("normalize")) as Extract<CallRow, { kind: "el" }>;
    const trim = normalize.kids.find((r) => r.kind === "el" && r.id === id("trim")) as Extract<CallRow, { kind: "el" }>;
    const userById = trim.kids.find((r) => r.kind === "el" && r.id === id("userById")) as Extract<CallRow, { kind: "el" }>;
    expect(userById.site).toEqual({ from: id("trim"), line: 8, col: 28 });
  });
  test("a hook's context reads, with who provides them; its helpers as rows", () => {
    expect(text(callTree(s, buildIndex(s), id("Themed")).rows)).toEqual(["useTheme", "  context ThemeContext from ThemeRoot", "  trimmed"]);
  });
  test("what has a call tree to show (the file tree greys out the rest): not a type, not a helper calling nothing", () => {
    const index = buildIndex(s);
    expect(hasCallTree(s, index, id("User"))).toBe(false);
    expect(hasCallTree(s, index, id("trimmed"))).toBe(false);
    expect(hasCallTree(s, index, id("useTheme"))).toBe(true);
    expect(hasCallTree(s, index, "src/users.tsx")).toBe(true);
  });
  test("a class's methods: one row each (through an instance too), and under one only what that method calls", () => {
    const rows = callTree(s, buildIndex(s), "src/repo.ts#useUsers").rows as Extract<CallRow, { kind: "el" }>[];
    const line = (r: CallRow): string => (r.kind === "el" ? `${s.nodes[r.id]!.name}.${r.member} :${r.site?.line}` : r.kind === "api" ? `${r.call.method} ${r.call.path}` : r.kind);
    expect(rows.map(line)).toEqual(["UserService.rename :20", "UserService.persist :21", "UserRepo.find :22"]);
    // rename calls the repo's find, persist its save (and save talks to the API); nothing else under them
    expect(rows[0]!.kids.map(line)).toEqual(["UserRepo.find :13"]);
    expect(rows[1]!.kids.map(line)).toEqual(["UserRepo.save :16"]);
    expect((rows[1]!.kids[0] as Extract<CallRow, { kind: "el" }>).kids.map(line)).toEqual(["POST /api/users"]);
    expect(rows[2]!.kids).toEqual([]);
  });
  test("signatures: a function's own, a method's, a class's constructor; none for a component", () => {
    const text = (sig: ReturnType<typeof signatureOf>) => sig && `(${sig.params.map((p) => `${p.name}: ${p.type ?? p.written}`).join(", ")})${sig.returnType ? `: ${sig.returnType}` : ""}`;
    expect(text(signatureOf(s.nodes[id("trim")]!))).toBe("(x: string)"); // (no return annotation; this scan infers none)
    expect(text(signatureOf(s.nodes["src/repo.ts#UserRepo"]!, "find"))).toBe("(id: string, opts: { deep: boolean }): User | undefined");
    // a constructor's parameter property: its name and type, not `private repo: UserRepo` as a name
    expect(text(signatureOf(s.nodes["src/repo.ts#UserService"]!))).toBe("(repo: UserRepo)");
    expect(signatureOf(s.nodes[id("ThemeRoot")]!)).toBeUndefined();
  });
  test("who calls it", () => {
    expect(callersOf(s, buildIndex(s), id("userById")).map((x) => s.nodes[x]!.name).sort()).toEqual(["UserPage", "trim"]);
  });
});

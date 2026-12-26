import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Snapshot } from "@pervidere/schema";
import { scan } from "../../scanner/src/scan.ts";
import { BACKEND_PROJECTS } from "../../scanner/test/backendFixtures.ts";
import { ELECTRON_FILES } from "../../scanner/test/electronFixtures.ts";
import { NEST_FILES } from "../../scanner/test/nestFixtures.ts";
import { SOLID_PROJECTS } from "../../scanner/test/solidFixtures.ts";
import { SVELTE_FILES } from "../../scanner/test/svelteFixtures.ts";
import { servedEntries, servedHeadEntries } from "../src/components/views/servedMenu.tsx";
import { dbUse } from "../src/graph/dbUse.ts";
import { DEFAULT_EXCLUDED } from "../src/graph/packages.ts";
import { buildIndex } from "../src/graph/relations.ts";
import { renderStack, type StackNode } from "../src/graph/renderStack.ts";
import { routeEndpoints } from "../src/graph/routeEndpoints.ts";
import { onlyServes, runsFor, servedIn, servedName } from "../src/graph/served.ts";
import { fileCan } from "../src/lib/fileViews.ts";
import { routeStartOf } from "../src/lib/showEndpoints.ts";
import { useExplorer } from "../src/store.ts";

const filter = { excluded: new Set(DEFAULT_EXCLUDED), hideAll: false, showAssets: false };
const dirs: string[] = [];
const read = async (files: Record<string, string>) => {
  const dir = mkdtempSync(join(tmpdir(), "pv-served-"));
  dirs.push(dir);
  for (const [p, t] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), t);
  }
  return scan(dir, { cache: false, types: false });
};
let s: Snapshot;
beforeAll(async () => void (s = await read(BACKEND_PROJECTS.express!)));
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

const GET_USERS = "route:GET /api/users";
const fields = (id: string) => dbUse(s, buildIndex(s), id, filter).tables.map((t) => `${t.name}: ${t.fields.map((f) => `${f.name}${f.read ? " r" : ""}${f.write ? " w" : ""}${f.filter ? " by" : ""}`).join(", ")}`);

describe("a server's endpoints in the views", () => {
  test("SERVED-1 an endpoint's database fields are its own: its middlewares' and its handler's, not the class's other methods'", () => {
    expect(fields("route:GET /api/articles")).toEqual(["Article: slug r, title r"]);
    expect(fields(GET_USERS)).toEqual(["User: id r by, email r"]);
    expect(fields("route:POST /api/users")).toEqual(["User: id r by, email r w, name r, password r w"]);
  });
  test("what runs for it, in order; the requests it sends to other services", () => {
    expect(runsFor(s, s.nodes[GET_USERS]!).map((x) => `${x.role} ${s.nodes[x.id]!.name}${x.member ? `.${x.member}` : ""}`)).toEqual(["middleware auth", "route UsersController.list"]);
    expect(routeEndpoints(s, buildIndex(s), "route:DELETE /api/articles/:slug/comments/:id").endpoints.map((e) => `${e.method} ${e.url} ${e.side}`)).toEqual(["POST https://search.example.com/reindex server"]);
  });
  test("a file's endpoints: declared in it or handled in it, as written", () => {
    expect(servedIn(s, "src/routes/articles.ts").map((id) => servedName(s.nodes[id], id))).toEqual(["GET /api/articles", "GET /api/articles/:slug", "DELETE /api/articles/:slug/comments/:id"]);
    expect(servedIn(s, "src/users.controller.ts").map((id) => servedName(s.nodes[id], id))).toEqual(["GET /api/users", "POST /api/users"]);
    expect(servedIn(s, "src/db.ts")).toEqual([]);
    expect(s.nodes[routeStartOf(s, GET_USERS)!]!.filePath).toBe("src/users.controller.ts");
  });
  test("a NestJS endpoint: down through the container to the entity's columns", async () => {
    const n = await read(NEST_FILES);
    const use = (id: string) => dbUse(n, buildIndex(n), id, filter).tables.map((t) => `${t.name}: ${t.fields.map((f) => `${f.name}${f.read ? " r" : ""}${f.write ? " w" : ""}${f.filter ? " by" : ""}`).join(", ")}`);
    expect(use("route:PATCH /api/v1/posts/:id")).toEqual(["PostEntity: id r by, created r, title r w, edits r w"]);
    expect(use("route:QUERY allPosts")).toEqual(["PostEntity: id r, created by, title r", "UserEntity: name r"]);
    expect(runsFor(n, n.nodes["route:PATCH /api/v1/posts/:id"]!).map((x) => `${n.nodes[x.id]!.name}.${x.member}`)).toEqual(["LogInterceptor.intercept", "AuthGuard.canActivate", "OwnerGuard.canActivate", "PostsController.update"]);
    expect(servedIn(n, "src/posts/posts.controller.ts")).toHaveLength(4);
  });
  test("an Electron app: from a button through the preload script to the database; its windows keep Live preview", async () => {
    const e = await read(ELECTRON_FILES);
    const index = buildIndex(e);
    expect(dbUse(e, index, "src/renderer/Notes.tsx", filter).tables.map((t) => [t.name, t.read, t.write])).toEqual([["Note", true, true]]);
    expect(runsFor(e, e.nodes["route:INVOKE notes:list"]!).map((x) => e.nodes[x.id]!.name)).toEqual(["listNotes"]);
    expect(onlyServes(e)).toBe(false);
    const { "src/renderer/Notes.tsx": _, ...plain } = ELECTRON_FILES;
    expect(onlyServes(await read(plain))).toBe(false);
  });
  test("tRPC's procedures and a Solid page's tree", async () => {
    const t = await read(SOLID_PROJECTS.trpc!);
    expect(servedIn(t, "server/posts.ts").map((id) => servedName(t.nodes[id], id))).toEqual(["QUERY posts.list", "QUERY posts.byId", "MUTATION posts.admin.remove"]);
    expect(routeEndpoints(t, buildIndex(t), "route:MUTATION posts.admin.remove").endpoints.map((x) => `${x.method} ${x.url}`).sort()).toEqual(["DELETE https://db.example.com/{input}", "GET https://id.example.com/me"]);
    const s2 = await read(SOLID_PROJECTS.solid!);
    const ids = (n: StackNode): string[] => [s2.nodes[n.id]?.name ?? n.id, ...n.kids.flatMap(ids)];
    const page = Object.values(s2.nodes).find((n) => n.route?.files.loader)!;
    expect(ids(renderStack(s2, buildIndex(s2), page.id, filter).tree)).toEqual(["Shell", "@solidjs/router", "Users", "Empty", "Row"]);
    expect(onlyServes(s2)).toBe(false);
  });
  test("SERVED-2 a server has no render tree and no live preview; an app with pages keeps both", async () => {
    expect(fileCan(s, buildIndex(s), "src/routes/articles.ts")).toEqual({ tree: false, calls: true });
    expect(fileCan(s, buildIndex(s), "src/routes/users.ts")).toEqual({ tree: false, calls: true });
    expect(onlyServes(s)).toBe(true);
    expect(onlyServes(await read(SVELTE_FILES))).toBe(false);
  });
});

describe("right-click menus", () => {
  const labels = (es: ReturnType<typeof servedEntries>) => es.flatMap((e) => (e.type === "item" || e.type === "submenu" ? [e.label] : []));
  test("an endpoint's row: alone or the whole file, then its route's menu", () => {
    useExplorer.setState({ snapshot: s, index: buildIndex(s) });
    let n = 0;
    const es = servedEntries(GET_USERS, { picked: false, toggle: () => n++ });
    expect(labels(es)).toContain("Show this endpoint alone");
    expect(labels(es).at(-1)).toMatch(/^Ask /);
    for (const e of es) if (e.type === "item" && e.value === "alone") e.onSelect?.();
    expect(n).toBe(1);
    expect(labels(servedEntries(GET_USERS, { picked: true, toggle: () => {} }))).toContain("Show the whole file");
  });
  test("the headline: the whole file, copy", () => {
    const es = servedHeadEntries(s, servedIn(s, "src/users.controller.ts"), { showAll: () => {} });
    expect(labels(es)).toEqual(["Show the whole file", "Copy as text"]);
    expect(es[0]!.type === "item" && es[0]!.disabled).toBe(true);
  });
});

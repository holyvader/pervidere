import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { DbFields, Snapshot } from "@pervidere/schema";
import { scan } from "../src/scan.ts";
import { NEST_FILES } from "./nestFixtures.ts";

let dir: string;
let s: Snapshot;
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "pv-nest-"));
  for (const [p, t] of Object.entries(NEST_FILES)) {
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), t);
  }
  s = await scan(dir, { cache: false, types: false, mergeSingleExport: false });
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const calls = (id: string) => s.edges.filter((e) => e.from === id && e.kind === "invokes").flatMap((e) => (e.calls ?? []).map((c) => `${c.in} → ${e.to.split("#")[1]}.${c.member}`));
const say = (l: DbFields[] | undefined) => (l ?? []).map((f) => `${f.relation ? `${f.relation}: ` : ""}${f.all ? "all of " : ""}${f.fields.join(", ")}${f.more ? " …" : ""}`).join(" + ");
const db = (n: number) => {
  const c = s.nodes["src/posts/posts.store.ts#SqlPostsStore"]!.dbCalls![n]!;
  return `${c.op} | ${say(c.reads)} | ${say(c.writes)} | ${say(c.filters)}`;
};

describe("NestJS", () => {
  test("NEST-1 a method's whole address, and what runs before it: middlewares, then the app's, the class's and its own guards", () => {
    expect([s.framework, s.frameworks?.map((f) => f.name)]).toEqual(["nestjs", ["NestJS"]]);
    const all = Object.values(s.nodes).filter((n) => n.kind === "route").map((n) => {
      const { route, ...before } = n.route!.files;
      return `${n.name} → ${route!.split("#")[1]}.${n.route!.member} (${Object.values(before).map((x) => x!.split("#")[1]).join(", ")})`;
    });
    expect(all.sort()).toEqual([
      "DELETE /api/admin/users/:id → AdminController.remove (LogInterceptor, AuthGuard)",
      "DELETE /api/v1/posts/:id → PostsController.remove (LogInterceptor, AuthGuard, OwnerGuard)",
      "FIELD PostEntity.author → PostsResolver.author (LogInterceptor, AuthGuard)",
      "GET /api/v1/posts → PostsController.findAll (LogInterceptor, AuthGuard)",
      "GET /api/v1/posts/:id → PostsController.findOne (LogInterceptor, AuthGuard)",
      "GET /health → HealthController.health (TraceMiddleware, LogInterceptor, AuthGuard)",
      "MUTATION createPost → PostsResolver.createPost (LogInterceptor, AuthGuard)",
      "PATCH /api/v1/posts/:id → PostsController.update (LogInterceptor, AuthGuard, OwnerGuard)",
      "POST /api/v1/posts → PostsController.create (TraceMiddleware, LogInterceptor, AuthGuard)",
      "QUERY allPosts → PostsResolver.posts_ (LogInterceptor, AuthGuard)",
    ]);
  });
  test("NEST-2 a call reaches the class the container gives, for a field of a class it extends too", () => {
    expect(calls("src/posts/posts.controller.ts#PostsController")).toContain("findAll → PostsService.list");
    // (`this.posts.delete(id)` is the service's method, not a request)
    expect(calls("src/posts/posts.controller.ts#PostsController")).toContain("remove → PostsService.delete");
    expect(s.nodes["src/posts/posts.controller.ts#PostsController"]!.apiCalls).toBeUndefined();
    expect(calls("src/posts/posts.service.ts#PostsService")).toEqual(["list → SqlPostsStore.list", "one → SqlPostsStore.one", "create → SqlPostsStore.create", "rename → SqlPostsStore.rename"]);
  });
});

describe("TypeORM", () => {
  test("DB-4 an entity class is a table: its columns, those it inherits, its relations", () => {
    expect(s.tables!.map((t) => [t.name, t.fields.map((f) => `${f.name}${f.relation ? ` → ${f.relation}` : ""}`)])).toEqual([
      ["PostEntity", ["id", "created", "title", "edits", "author → model:UserEntity"]],
      ["UserEntity", ["id", "created", "name", "password", "posts → model:PostEntity"]],
    ]);
  });
  test("what find reads: what select names, else every column but the hidden ones; relations asked for", () => {
    expect(db(0)).toBe("find | id, title + author: name |  | created");
    expect(db(1)).toBe("findOne | all of id, created, title, edits + author: all of id, created, name |  | id");
  });
  test("what save writes: the object it was made of, or what was set since it was read", () => {
    expect(db(2)).toBe("save |  | title | ");
    expect([db(3), db(4)]).toEqual(["findOneBy | all of id, created, title, edits |  | id", "save |  | title, edits | "]);
  });
  test("a query builder in steps is one query", () => {
    expect(db(5)).toBe("query | id + author: all of id, created, name |  | title + author: name");
    expect(db(6)).toBe("query |  | all of id, created, title, edits | edits");
  });
});

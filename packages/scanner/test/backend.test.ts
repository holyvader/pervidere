import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Snapshot } from "@pervidere/schema";
import { pathOf } from "../src/frameworks/backend/index.ts";
import { scan } from "../src/scan.ts";
import { BACKEND_PROJECTS } from "./backendFixtures.ts";

const dirs: string[] = [];
const snaps: Record<string, Snapshot> = {};
beforeAll(async () => {
  for (const [name, files] of Object.entries(BACKEND_PROJECTS)) {
    const dir = mkdtempSync(join(tmpdir(), `pv-be-${name}-`));
    dirs.push(dir);
    for (const [p, t] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, p)), { recursive: true });
      writeFileSync(join(dir, p), t);
    }
    snaps[name] = await scan(dir, { cache: false, types: false, mergeSingleExport: false });
  }
});
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
/** `GET /x → handler (middlewares)` */
const endpoints = (name: string) =>
  Object.values(snaps[name]!.nodes)
    .filter((n) => n.kind === "route")
    .map((n) => {
      const { route, ...before } = n.route!.files;
      const mw = Object.values(before).map((x) => x!.split("#")[1]);
      return `${n.name} → ${route}${n.route!.member ? `.${n.route!.member}` : ""}${mw.length ? ` (${mw.join(", ")})` : ""}`;
    })
    .sort();
const calls = (name: string, from: string) => snaps[name]!.edges.filter((e) => e.from === from && e.kind === "invokes").flatMap((e) => (e.calls ?? [{ member: undefined }]).map((c) => `${e.to}${c.member ? `.${c.member}` : ""}`));

describe("servers' endpoints", () => {
  test("SERVE-1 Express: the whole path through the routers, the handler and what runs before it", () => {
    expect(snaps.express!.framework).toBe("express");
    expect(endpoints("express")).toEqual([
      "DELETE /api/articles/:slug/comments/:id → src/routes/articles.ts#DELETE /:slug/comments/:id(\\d+) (auth, allowAll)",
      "GET /api/articles → src/routes/articles.ts#GET /",
      "GET /api/articles/:slug → src/routes/articles.ts#GET /:slug",
      "GET /api/users → src/users.controller.ts#UsersController.list (auth)",
      "GET /health → src/health.ts#GET /health",
      "POST /api/users → src/users.controller.ts#UsersController.create (auth, allow)",
    ]);
  });
  test("SERVE-2 a handler written in place has its own calls, and the file's others don't have them", () => {
    const s = snaps.express!;
    expect(s.nodes["src/routes/articles.ts#GET /"]!.dbCalls).toMatchObject([{ name: "article", op: "findMany" }]);
    expect(calls("express", "src/routes/articles.ts#GET /:slug")).toEqual(["src/routes/articles.ts#find"]);
    expect(calls("express", "src/routes/articles.ts#DELETE /:slug/comments/:id(\\d+)")).toEqual(["src/log.ts#log"]);
    expect(s.nodes["src/routes/articles.ts"]!.dbCalls).toBeUndefined();
    expect(s.nodes["src/app.ts"]!.moduleType).toBe("server");
  });
  test("a request of the project's own reaches the endpoint that answers; another server's doesn't", () => {
    expect(snaps.express!.edges.filter((e) => e.kind === "fetches").map((e) => `${e.from} ${e.to}`)).toEqual(["src/client.ts#loadUsers route:GET /api/users", "src/client.ts#loadArticle route:GET /api/articles/:slug"]);
  });
  test("SERVE-3 CommonJS: required files and what they export are linked", () => {
    expect(endpoints("commonjs")).toEqual(["GET /v1/users/:id → controllers/user.js#getUser (validate)", "POST /v1/users → controllers/user.js#createUser"]);
    expect(calls("commonjs", "controllers/user.js#getUser")).toEqual(["services/user.service.js#byId"]);
    expect(snaps.commonjs!.nodes["services/user.service.js#byId"]!.exported).toBe(true);
  });
  test("Hono: basePath, chained calls, routes described in another file, a function that adds to a router", () => {
    expect(snaps.hono!.framework).toBe("hono");
    expect(endpoints("hono")).toEqual([
      "GET /v2/inner/ping → src/ping.ts#GET /ping (track)",
      "GET /v2/tasks → src/tasks.handlers.ts#list (log, track)",
      "GET /v2/tasks/:id → src/tasks.handlers.ts#one (log, track)",
      "PUT, PATCH /v2/settings → src/index.ts#PUT, PATCH /v2/settings",
    ]);
  });
  test("Fastify: plugins' prefixes, hooks, options objects, an autoloaded folder", () => {
    expect(endpoints("fastify")).toEqual([
      "GET /items/:id → src/routes/items/_id/index.ts#GET /",
      "GET /meta/version → src/app.ts#GET /version",
      "GET /users → src/users.ts#GET / (check)",
      "PUT, PATCH /users/:id → src/users.ts#PUT, PATCH /:id (check)",
    ]);
    expect(snaps.fastify!.nodes["src/users.ts#PUT, PATCH /:id"]!.apiCalls).toMatchObject([{ method: "PUT" }]);
  });
  test("Koa: a router's prefix, paths without a slash, a route's name", () => {
    expect(endpoints("koa")).toEqual(["GET /api/stars/:id → src/stars.ts#GET /stars/:id (errors)", "POST /api/stars.create → src/stars.ts#POST stars.create (errors)"]);
  });
  test("a server's paths, as routes are written here", () => {
    expect(["/a/:id(\\d+)", "/a/:id{[0-9]+}", "/{id}", "/files/{*rest}", "/files/*splat", "/x{/:opt}", "{BASE}/x", "/*"].map(pathOf)).toEqual(["/a/:id", "/a/:id", "/:id", "/files/*", "/files/*", "/x/:opt?", ":BASE/x", "/*"]);
  });
});

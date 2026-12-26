import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { JsxNode, Snapshot } from "@pervidere/schema";
import { scan } from "../src/scan.ts";
import { SOLID_PROJECTS } from "./solidFixtures.ts";

const dirs: string[] = [];
const snaps: Record<string, Snapshot> = {};
beforeAll(async () => {
  for (const [name, files] of Object.entries(SOLID_PROJECTS)) {
    const dir = mkdtempSync(join(tmpdir(), `pv-${name}-`));
    dirs.push(dir);
    // (a preset nobody installed: the project's own imports still resolve)
    for (const [p, t] of Object.entries({ ...files, "tsconfig.json": `{ "extends": "@acme/tsconfig/base.json" }` })) {
      mkdirSync(dirname(join(dir, p)), { recursive: true });
      writeFileSync(join(dir, p), t);
    }
    snaps[name] = await scan(dir, { cache: false, types: false, mergeSingleExport: false });
  }
});
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
const short = (id: string | undefined) => id?.split("#")[1];
const routes = (name: string) =>
  Object.values(snaps[name]!.nodes)
    .filter((n) => n.kind === "route")
    .map((n) => `${n.name} [${n.route!.kind}] ${Object.entries(n.route!.files).map(([k, v]) => `${k}=${short(v) ?? v}`).join(" ")}${n.route!.parent ? ` < ${n.route!.parent.slice(6)}` : ""}`)
    .sort();
const find = (list: JsxNode[] | undefined, tag: string): JsxNode | undefined => {
  for (const j of list ?? []) {
    const hit = j.tag === tag ? j : find(j.children, tag);
    if (hit) return hit;
  }
  return undefined;
};

describe("Solid", () => {
  test("SOLID-1 Show, For, Switch and Match are conditions of what they hold, not elements", () => {
    const n = snaps.solid!.nodes["src/Users.tsx#Users"]!;
    const conds = (tag: string) => find(n.renderTree, tag)?.conditions.map((c) => `${c.kind}: ${c.expr}`);
    expect(find(n.renderTree, "Show")).toBeUndefined();
    expect(conds("Row")).toEqual(["if: users()", "map: users()"]);
    expect(conds("Empty")).toEqual(["if: users()", "if: !(users()).length"]);
    expect(conds("i")).toEqual(["if: !(users())"]);
    expect(conds("u")).toEqual(["if: users()", "if: users().length > 9"]);
    expect(conds("b")).toEqual(["if: users()", "switch-case: default"]);
    expect(short(find(n.renderTree, "Dynamic")!.targetId)).toBe("Empty");
  });
  test("what loads with the component, and what waits for a click", () => {
    expect(snaps.solid!.edges.filter((e) => e.kind === "invokes" && e.from === "src/Users.tsx#Users").map((e) => [short(e.to), !!e.event])).toEqual([["loadUsers", false], ["drop", true]]);
  });
  test("Solid Router: nested routes in the root's layout, lazy pages, what a route preloads", () => {
    expect([snaps.solid!.framework, snaps.solid!.frameworks?.map((f) => f.name)]).toEqual(["solid", ["Solid"]]);
    expect(routes("solid")).toEqual([
      "/ (Shell) [segment] layout=Shell",
      "/ [page] page=About < / (Shell)",
      "/users [page] page=Users loader=loadUsers < /users",
      "/users [segment]  < / (Shell)",
      "/users/:id [page] page=User < /users",
    ]);
    expect(snaps.solid!.edges.filter((e) => e.kind === "navigates").map((e) => e.to)).toEqual(["route:/users/:id"]);
  });
  test("SolidStart: a route per file, a file next to a folder of its name around it, endpoints", () => {
    expect(snaps.solidstart!.framework).toBe("solidstart");
    expect(routes("solidstart")).toEqual([
      "/ [page] page=Home",
      "/[...rest] [page] page=Missing",
      "/api/ping [api] route=src/routes/api/ping.ts",
      "/login [page] page=Login",
      "/users [page] page=Users < /users",
      "/users [segment] layout=UsersLayout",
      "/users/[id] [page] page=User < /users",
    ]);
  });
});

describe("tRPC", () => {
  test("TRPC-1 a procedure's path through the routers, its resolver and what runs first", () => {
    expect(routes("trpc")).toEqual([
      "MUTATION posts.admin.remove [api] route=MUTATION remove middleware=publicProcedure middleware middleware 2=isUser",
      "QUERY ping [api] route=QUERY ping middleware=publicProcedure middleware",
      "QUERY posts.byId [api] route=byId middleware=publicProcedure middleware",
      "QUERY posts.list [api] route=QUERY list middleware=publicProcedure middleware",
    ]);
  });
  test("the client's calls point at their procedures; a function imported when it's needed is called", () => {
    const s = snaps.trpc!;
    expect(s.edges.filter((e) => e.kind === "fetches").map((e) => `${short(e.from)} ${e.to}`)).toEqual(["Posts route:QUERY posts.list", "Posts route:MUTATION posts.admin.remove"]);
    expect(s.edges.filter((e) => e.kind === "invokes" && e.from === "server/posts.ts#QUERY list").map((e) => short(e.to))).toEqual(["listPosts"]);
  });
});

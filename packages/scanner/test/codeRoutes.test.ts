import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Edge, Snapshot } from "@pervidere/schema";
import { scan } from "../src/scan.ts";
import { CODE_ROUTE_PROJECTS } from "./codeRoutesFixtures.ts";

const dirs: string[] = [];
export async function scanCodeRoutes(name: string, merge = false): Promise<Snapshot> {
  const dir = mkdtempSync(join(tmpdir(), `pv-${name}-`));
  dirs.push(dir);
  for (const [p, t] of Object.entries(CODE_ROUTE_PROJECTS[name]!)) {
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), t);
  }
  return scan(dir, { cache: false, types: false, mergeSingleExport: merge });
}
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
const route = (s: Snapshot, id: string) => s.nodes[`route:${id}`]?.route;
const names = (s: Snapshot) => Object.values(s.nodes).filter((n) => n.kind === "route").map((n) => n.name).sort();
const edge = (s: Snapshot, kind: Edge["kind"], from: string, to: string) => s.edges.find((e) => e.kind === kind && e.from === from && e.to === to);

describe("React Router as a library: a router object", () => {
  let s: Snapshot;
  beforeAll(async () => {
    s = await scanCodeRoutes("router-object");
  });

  test("still a React app, with React Router listed", () => {
    expect(s.framework).toBe("react");
    expect(s.frameworks?.map((f) => f.name)).toEqual(["React Router", "React"]);
  });
  test("ROUTE-1 every route, the lists of other files and constants in paths filled in", () => {
    expect(names(s)).toEqual(["/", "/", "/ (layout)", "/*", "/admin", "/admin/*", "/admin/logs", "/more", "/old", "/reports", "/users", "/users/:id"]);
  });
  test("layout, page, what's around it, error; where it's written", () => {
    expect(route(s, "/")).toMatchObject({ kind: "segment", files: { layout: "src/Shell.tsx#Shell", error: "src/Shell.tsx#Broken" }, wrapper: "src/Auth.tsx#Auth" });
    expect(route(s, "/")!.in).toBeUndefined();
    expect(s.nodes["route:/users"]).toMatchObject({ filePath: "src/router.tsx", loc: { line: 17 } });
    expect(route(s, "/ (index)")).toMatchObject({ files: { page: "src/Home.tsx#Home" }, parent: "route:/" });
    expect(route(s, "/reports")).toMatchObject({ files: { page: "src/admin/Reports.tsx#Reports" }, parent: "route:/ (layout)" });
  });
  test("lazy files: Component, or the export the route takes; their loader and error boundary", () => {
    expect(route(s, "/users")!.files).toEqual({ page: "src/Users.tsx#Component", error: "src/Users.tsx#ErrorBoundary", loader: "src/api.ts#usersLoader" });
    expect(route(s, "/users/:id")).toMatchObject({ files: { page: "src/User.tsx#UserPage" }, params: ["id"], segmentKind: "dynamic" });
  });
  test("ROUTE-2 a library's component is nobody's page", () => {
    expect(route(s, "/old")).toMatchObject({ kind: "page", files: {} });
  });
  test("<Routes> in the component of a splat route go under it", () => {
    expect(route(s, "/admin/*")).toMatchObject({ kind: "segment", files: { layout: "src/admin/Admin.tsx#Admin" } });
    expect(route(s, "/admin/logs")).toMatchObject({ parent: "route:/admin/*", in: "src/admin/Admin.tsx#Admin", files: { page: "src/admin/Admin.tsx#Logs" } });
  });
  test("links and navigate() reach the routes", () => {
    expect(edge(s, "navigates", "src/Shell.tsx#Shell", "route:/users")).toBeDefined();
    expect(edge(s, "navigates", "src/Home.tsx#Home", "route:/users/:id")).toBeDefined();
    expect(edge(s, "navigates", "src/Home.tsx#Home", "route:/reports")?.via).toBe("push");
  });
  test("merged files: routes name the merged ids", async () => {
    const m = await scanCodeRoutes("router-object", true);
    expect(route(m, "/users/:id")!.files.page).toBe("src/User.tsx");
    for (const n of Object.values(m.nodes)) if (n.route) for (const id of [...Object.values(n.route.files), n.route.in, n.route.wrapper]) if (id) expect(m.nodes[id]).toBeDefined();
  });
});

describe("React Router v5: <Switch>", () => {
  test("exact, component, render, a path list, a route of the project's own, a wrapped page", async () => {
    const s = await scanCodeRoutes("router-switch");
    const app = Object.values(s.nodes).find((n) => n.kind === "route" && n.route?.files.layout)!;
    expect(app).toMatchObject({ name: "/", route: { files: { layout: "src/App.jsx#App" }, in: "src/index.jsx" } });
    const under = Object.values(s.nodes).filter((n) => n.route?.parent === app.id);
    expect(under.map((n) => n.name).sort()).toEqual(["/", "/*", "/@:name", "/drafts", "/i/:id", "/items/:id"]);
    expect(route(s, "/items/:id")).toMatchObject({ files: { page: "src/pages.jsx#Item" }, params: ["id"], in: "src/App.jsx#App" });
    expect(route(s, "/@:name")!.params).toEqual(["name"]);
    expect(route(s, "/drafts")).toMatchObject({ files: { page: "src/pages.jsx#Secret" }, wrapper: "src/PrivateRoute.jsx#PrivateRoute" });
    expect(edge(s, "navigates", "src/pages.jsx#Home", "route:/items/:id")?.via).toBe("push");
  });
});

describe("wouter", () => {
  test("children, component, a function of the parameters, nested routes, what's left", async () => {
    const s = await scanCodeRoutes("wouter");
    expect(s.frameworks?.map((f) => f.name)).toEqual(["wouter", "React"]);
    expect(names(s)).toEqual(["/", "/*", "/about", "/app", "/app/settings", "/items/:id"]);
    expect(route(s, "/about")).toMatchObject({ router: "wouter", files: { page: "src/About.tsx#About" }, in: "src/App.tsx#App" });
    expect(route(s, "/items/:id")!.files.page).toBe("src/pages.tsx#Item");
    expect(route(s, "/app/settings")).toMatchObject({ parent: "route:/app", files: { page: "src/pages.tsx#Settings" } });
    expect(edge(s, "navigates", "src/App.tsx#App", "route:/about")?.via).toBe("push");
  });
});

describe("Expo Router", () => {
  let s: Snapshot;
  beforeAll(async () => {
    s = await scanCodeRoutes("expo");
  });
  test("the files of app/, a folder's _layout around them, one route for a file's platforms", () => {
    expect(s.framework).toBe("expo");
    expect(names(s)).toEqual(["/", "/ (tabs)", "/api/hello", "/docs/[...rest]", "/settings", "/users/[id]", "root"]);
    expect(route(s, "/_layout")).toMatchObject({ router: "expo", kind: "segment", files: { layout: "app/_layout.tsx", "not-found": "app/+not-found.tsx" } });
    expect(route(s, "/(tabs)/settings")).toMatchObject({ url: "/settings", parent: "route:/(tabs)/_layout", files: { page: "app/(tabs)/settings.tsx" } });
    expect(route(s, "/users/[id]")).toMatchObject({ params: ["id"], segmentKind: "dynamic", parent: "route:/_layout" });
  });
  test("+api files are endpoints on the server, with what only they use", () => {
    expect(route(s, "/api/hello+api")).toMatchObject({ kind: "api", methods: ["GET", "POST"] });
    expect(s.nodes["app/api/hello+api.ts"]!.moduleType).toBe("server");
    expect(s.nodes["lib/secret.ts"]!.moduleType).toBe("server");
    expect(s.nodes["app/users/[id].tsx"]!.moduleType).toBe("client");
  });
  test("links reach the routes", () => {
    expect(edge(s, "navigates", "app/(tabs)/index.tsx#Home", "route:/users/[id]")).toBeDefined();
    expect(edge(s, "navigates", "app/(tabs)/index.tsx#Home", "route:/docs/[...rest]")).toBeDefined();
    expect(edge(s, "navigates", "app/(tabs)/index.tsx#go", "route:/(tabs)/settings")).toBeDefined();
  });
});

describe("TanStack Router: routes in code", () => {
  test("ids from the parents they name, pathless ones, lazy files, update()", async () => {
    const s = await scanCodeRoutes("tanstack-code");
    expect(names(s)).toEqual(["/", "/_shell", "/_shell/team/$id", "/about", "/login", "/posts", "/posts/", "/posts/$postId", "__root"]);
    expect(route(s, "__root__")!.files).toEqual({ layout: "src/pages.tsx#Root" });
    expect(route(s, "/")).toMatchObject({ kind: "page", parent: "route:__root__" });
    expect(route(s, "/posts")).toMatchObject({ kind: "segment", files: { layout: "src/posts.lazy.tsx#Posts" }, parent: "route:__root__" });
    expect(route(s, "/posts/")).toMatchObject({ kind: "page", parent: "route:/posts" });
    expect(route(s, "/_shell/team/$id")).toMatchObject({ url: "/team/$id", params: ["id"], parent: "route:/_shell" });
    expect(route(s, "/login")!.files.page).toBe("src/pages.tsx#Login");
    expect(route(s, "/about")!.files.page).toBe("src/About.tsx#About");
    expect(s.nodes["route:/posts/$postId"]!.loc?.line).toBe(8);
  });
});

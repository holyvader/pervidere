import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Edge, Snapshot } from "@pervidere/schema";
import { scan } from "../src/scan.ts";
import { REACT_ROUTER_PROJECTS } from "./reactRouterFixtures.ts";

const dirs: string[] = [];
async function scanProject(name: string): Promise<Snapshot> {
  const dir = mkdtempSync(join(tmpdir(), `pv-${name}-`));
  dirs.push(dir);
  for (const [p, t] of Object.entries(REACT_ROUTER_PROJECTS[name]!)) {
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), t);
  }
  return scan(dir, { cache: false, types: false, mergeSingleExport: false });
}
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
const route = (s: Snapshot, id: string) => s.nodes[`route:${id}`]?.route;
const edge = (s: Snapshot, kind: Edge["kind"], from: string, to: string) => s.edges.find((e) => e.kind === kind && e.from === from && e.to === to);

describe("React Router (routes.ts)", () => {
  let s: Snapshot;
  beforeAll(async () => {
    s = await scanProject("react-router");
  });

  test("detected and labelled", () => {
    expect(s.framework).toBe("react-router");
    expect(s.frameworks?.map((f) => f.id)).toEqual(["react-router", "react"]);
  });

  test("route, index, layout, prefix, nested routes and flatRoutes(), all under root.tsx", () => {
    expect(route(s, "root")).toMatchObject({ router: "react-router", url: "/", segmentKind: "root", kind: "segment", files: { layout: "app/root.tsx" } });
    expect(route(s, "home")).toMatchObject({ url: "/", kind: "page", parent: "route:root", files: { page: "app/home.tsx" } });
    expect(route(s, "auth/layout")).toMatchObject({ url: "/", segmentKind: "group", kind: "segment" });
    expect(route(s, "auth/login")).toMatchObject({ url: "/login", parent: "route:auth/layout" });
    expect(route(s, "concerts/home")).toMatchObject({ url: "/concerts", kind: "page" });
    expect(route(s, "concerts/city")).toMatchObject({ url: "/concerts/:city", segmentKind: "dynamic", params: ["city"] });
    expect(route(s, "dashboard-settings")).toMatchObject({ url: "/dashboard/settings", parent: "route:dashboard" });
    expect(route(s, "categories")).toMatchObject({ url: "/:lang?/categories", params: ["lang"] });
    expect(route(s, "files")).toMatchObject({ url: "/files/*", segmentKind: "catchAll" });
    expect(route(s, "fs/blog.$slug")).toMatchObject({ url: "/blog/:slug", parent: "route:fs/blog" });
    expect(edge(s, "routeChild", "route:root", "route:about")).toBeDefined();
  });

  test("a module without a default export is a resource route; roles on files and default exports", () => {
    expect(route(s, "api.items")).toMatchObject({ kind: "api", methods: ["GET", "POST"], files: { route: "app/api.items.ts" } });
    expect(s.nodes["app/dashboard.tsx"]!.role).toBe("layout");
    expect(s.nodes["app/about.tsx"]!.role).toBe("page");
    expect(s.nodes["app/about.tsx#About"]!.role).toBe("page");
  });

  test("navigation: Link to, NavLink, navigate(), redirect, Form action, fetcher.load", () => {
    expect(edge(s, "navigates", "app/home.tsx#Home", "route:about")?.href).toBe("/about");
    expect(edge(s, "navigates", "app/home.tsx#Home", "route:concerts/city")?.href).toBe("/concerts/[…]");
    expect(edge(s, "navigates", "app/home.tsx#Home", "route:dashboard-settings")?.via).toBe("push");
    expect(edge(s, "navigates", "app/auth/login.tsx#action", "route:dashboard-home")?.via).toBe("redirect");
    expect(edge(s, "fetches", "app/auth/login.tsx#Login", "route:auth/login")).toBeDefined();
    expect(edge(s, "fetches", "app/concerts/trending.tsx#Trending", "route:api.items")).toBeDefined();
  });

  test("boundaries: .server files and what only they import on the server, route modules shared, .client in the browser", () => {
    expect(s.nodes["app/session.server.ts"]!.moduleType).toBe("server");
    expect(s.nodes["app/secret.ts"]!.moduleType).toBe("server");
    expect(s.nodes["app/auth/login.tsx"]!.moduleType).toBe("shared");
    expect(s.nodes["app/components/Button.client.tsx"]!.moduleType).toBe("client");
  });
});

describe("Remix (flat routes)", () => {
  let s: Snapshot;
  beforeAll(async () => {
    s = await scanProject("remix");
  });

  test("file names: dots nest, _index, $param, ($optional), $ splat, _pathless, trailing_, [.] escapes, folder/route.tsx", () => {
    expect(s.framework).toBe("remix");
    expect(route(s, "routes/_index")).toMatchObject({ url: "/", kind: "page", parent: "route:root" });
    expect(route(s, "routes/concerts")).toMatchObject({ url: "/concerts", kind: "segment" });
    expect(route(s, "routes/concerts._index")).toMatchObject({ url: "/concerts", parent: "route:routes/concerts" });
    expect(route(s, "routes/concerts.$city")).toMatchObject({ url: "/concerts/:city", parent: "route:routes/concerts" });
    expect(route(s, "routes/concerts_.mine")).toMatchObject({ url: "/concerts/mine", parent: "route:root" });
    expect(route(s, "routes/_auth")).toMatchObject({ url: "/", segmentKind: "group" });
    expect(route(s, "routes/_auth.login")).toMatchObject({ url: "/login", parent: "route:routes/_auth" });
    expect(route(s, "routes/($lang).categories")).toMatchObject({ url: "/:lang?/categories" });
    expect(route(s, "routes/files.$")).toMatchObject({ url: "/files/*" });
    expect(route(s, "routes/sitemap[.]xml")).toMatchObject({ url: "/sitemap.xml", kind: "api", methods: ["GET"] });
    expect(route(s, "routes/app.projects")).toMatchObject({ url: "/app/projects", files: { page: "app/routes/app.projects/route.tsx" } });
    // the folder's other files aren't routes
    expect(Object.values(s.nodes).some((n) => n.kind === "route" && n.filePath.endsWith("project-card.tsx"))).toBe(false);
    expect(edge(s, "navigates", "app/routes/_index.tsx#Index", "route:routes/concerts.$city")).toBeDefined();
  });
});

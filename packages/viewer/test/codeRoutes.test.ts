import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Snapshot } from "@pervidere/schema";
import { scan } from "../../scanner/src/scan.ts";
import { CODE_ROUTE_PROJECTS } from "../../scanner/test/codeRoutesFixtures.ts";
import { DEFAULT_EXCLUDED } from "../src/graph/packages.ts";
import { buildIndex } from "../src/graph/relations.ts";
import { renderForest, renderStack, type StackNode } from "../src/graph/renderStack.ts";
import { routeEndpoints } from "../src/graph/routeEndpoints.ts";
import { elementMenu } from "../src/components/menus/elementMenu.tsx";
import { nodePos } from "../src/lib/codeEditor.ts";
import { useExplorer } from "../src/store.ts";
import { routeAt, routeLabel, routeMatches } from "../src/lib/preview.ts";

const filter = { excluded: new Set(DEFAULT_EXCLUDED), hideAll: false, showAssets: false };
const all: Record<string, Snapshot> = {};
const dirs: string[] = [];
beforeAll(async () => {
  for (const [name, files] of Object.entries(CODE_ROUTE_PROJECTS)) {
    const dir = mkdtempSync(join(tmpdir(), `pv-view-${name}-`));
    dirs.push(dir);
    for (const [p, t] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, p)), { recursive: true });
      writeFileSync(join(dir, p), t);
    }
    all[name] = await scan(dir, { cache: false, types: false, mergeSingleExport: false });
  }
});
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

const paths = (n: StackNode, at: string[] = []): string[][] => [[...at, n.id], ...n.kids.flatMap((k) => paths(k, [...at, n.id]))];

describe("routes written in code, in the views", () => {
  test("a router object's routes show in its <RouterProvider />, the ones under a layout in its <Outlet />", () => {
    const s = all["router-object"]!;
    const f = renderForest(s, buildIndex(s), filter);
    const way = f.entries.flatMap((e) => paths(e)).find((p) => p.at(-1) === "src/Home.tsx#Home")!;
    expect(way[0]).toBe("src/main.tsx");
    expect(way.filter((id) => id.startsWith("route:") || id.includes("Shell"))).toEqual(["route:/", "src/Shell.tsx#Shell", "route:/ (index)"]);
  });
  test("ROUTE-4 an app with <Switch> or <Routes> in its JSX reads from its entry file, its routes not beside it again", () => {
    for (const name of ["router-switch", "wouter"]) {
      const s = all[name]!;
      const bare: Snapshot = { ...s, nodes: Object.fromEntries(Object.entries(s.nodes).filter(([, n]) => n.kind !== "route")), edges: s.edges.filter((e) => !e.from.startsWith("route:") && !e.to.startsWith("route:")) };
      const ids = (x: Snapshot) => { const f = renderForest(x, buildIndex(x), filter); return [f.entries.flatMap((e) => paths(e)), f.rest.map((r) => r.id)]; };
      expect(ids(s)).toEqual(ids(bare));
    }
  });
  test("ROUTE-3 a route opens at the line it's written on: its place is a line of code, in the file that writes it", () => {
    const at = (project: string, id: string) => {
      const n = all[project]!.nodes[id]!;
      const pos = nodePos(n)!;
      return CODE_ROUTE_PROJECTS[project]![pos.file]!.split("\n")[pos.line - 1];
    };
    expect(at("router-object", "route:/users")).toContain("path: paths.users.list, lazy");
    expect(at("router-object", "route:/reports")).toContain('path: "reports"');
    expect(at("router-switch", "route:/@:name")).toContain('path="/@:name"');
    expect(at("wouter", "route:/about")).toContain('path="/about"');
    expect(at("tanstack-code", "route:/login")).toContain('path: "login"');
  });
  test("its right-click menu shows its code; a route that is a file has none of its own", () => {
    const entries = (project: string, id: string) => {
      useExplorer.setState({ snapshot: all[project], index: buildIndex(all[project]!) });
      return elementMenu(id).flatMap((e) => (e.type === "item" ? [String(e.label)] : []));
    };
    expect(entries("router-object", "route:/users").slice(0, 3)).toEqual(["Show details", "Show code", "Show endpoints (1)"]);
    expect(entries("expo", "route:/users/[id]")).not.toContain("Show code");
    useExplorer.setState({ snapshot: undefined, index: undefined });
  });
  test("a route's own tree: its layouts around its page", () => {
    const s = all["router-object"]!;
    const { tree } = renderStack(s, buildIndex(s), "route:/reports", filter);
    expect(paths(tree).some((p) => p.includes("src/Shell.tsx#Shell") && p.at(-1) === "src/admin/Reports.tsx#Reports")).toBe(true);
  });
  test("a route object's loader is one of its endpoints, in the browser, on load", () => {
    const s = all["router-object"]!;
    expect(routeEndpoints(s, buildIndex(s), "route:/users").endpoints).toMatchObject([{ method: "GET", url: "/api/users", side: "client", when: "load" }]);
  });
  test("a page's address finds its route, a parameter inside a segment too", () => {
    expect(routeMatches("/@:name/likes", "/@bart/likes")).toBe(true);
    expect(routeMatches("/@:name", "/bart")).toBe(false);
    expect(routeMatches("/@:name", "/@")).toBe(false);
    expect(routeAt(all["router-switch"]!, "/@bart")?.name).toBe("/@:name");
    expect(routeAt(all["router-object"]!, "/users/7")?.name).toBe("/users/:id");
    expect(routeAt(all.expo!, "/docs/a/b")?.name).toBe("/docs/[...rest]");
    expect(routeAt(all["tanstack-code"]!, "/team/3")?.name).toBe("/_shell/team/$id");
  });
  test("a route under another is named by its own part", () => {
    const s = all["router-object"]!;
    expect(routeLabel(s, s.nodes["route:/users/:id"]!)).toBe("users/:id");
    expect(routeLabel(s, s.nodes["route:/ (index)"]!)).toBe("index");
    expect(routeLabel(all.wouter!, all.wouter!.nodes["route:/app/settings"]!)).toBe("settings");
    expect(routeLabel(all.expo!, all.expo!.nodes["route:/(tabs)/index"]!)).toBe("index");
  });
});

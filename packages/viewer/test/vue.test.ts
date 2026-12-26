import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Snapshot } from "@pervidere/schema";
import { scan } from "../../scanner/src/scan.ts";
import { VUE_PROJECTS } from "../../scanner/test/vueFixtures.ts";
import { dbUse } from "../src/graph/dbUse.ts";
import { DEFAULT_EXCLUDED } from "../src/graph/packages.ts";
import { buildIndex } from "../src/graph/relations.ts";
import { renderForest, type StackNode } from "../src/graph/renderStack.ts";
import { routeEndpoints } from "../src/graph/routeEndpoints.ts";
import { hasCodeLanguage } from "../src/lib/codeFiles.ts";
import { routeAt, routeLabel, routeParams } from "../src/lib/preview.ts";

const filter = { excluded: new Set(DEFAULT_EXCLUDED), hideAll: false, showAssets: false };
const all: Record<string, Snapshot> = {};
const dirs: string[] = [];
beforeAll(async () => {
  for (const [name, files] of Object.entries(VUE_PROJECTS)) {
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

describe("a Vue app in the views", () => {
  test("the render tree: main.ts, App, the routes in <RouterView>, a nested one in its parent's", () => {
    const s = all.vue!;
    const f = renderForest(s, buildIndex(s), filter);
    const way = f.entries.flatMap((e) => paths(e)).find((p) => p.at(-1) === "src/pages/UserList.vue#UserList")!;
    expect(way.filter((id) => !id.startsWith("ext:"))).toEqual(["src/main.ts", "src/App.vue#App", "src/ui/AppShell.vue#AppShell", "route:/users", "src/pages/Users.vue#Users", "route:/users (index)", "src/pages/UserList.vue#UserList"]);
  });
  test("a route's requests, through a store and a service, on load and on an event", () => {
    const s = all.vue!;
    expect(routeEndpoints(s, buildIndex(s), "route:/users (index)").endpoints.map((e) => `${e.method} ${e.url} ${e.when}`)).toEqual(["GET /api/cart load", "GET /api/users load", "DELETE /api/cart event", "DELETE /api/users/{id} event"]);
  });
  test("Nuxt: an address finds its page, an optional part or not; its labels; a server route's tables", () => {
    const s = all.nuxt!;
    expect(routeAt(s, "/about")?.id).toBe("route:/[[lang]]/about");
    expect(routeAt(s, "/pl/about")?.id).toBe("route:/[[lang]]/about");
    expect(routeParams("/[lang]?/about", "/pl/about")).toEqual([["lang", "pl"]]);
    expect(routeLabel(s, s.nodes["route:/users/[id]"]!)).toBe("[id]");
    expect(dbUse(s, buildIndex(s), "route:/api/users/index.get", filter).tables.map((t) => [t.name, t.fields.map((f) => f.name)])).toEqual([["User", ["id"]]]);
  });
  test("a .vue file has a language of its own in Code", () => expect(hasCodeLanguage("src/App.vue")).toBe(true));
});

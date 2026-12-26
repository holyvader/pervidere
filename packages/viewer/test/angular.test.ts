import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Snapshot } from "@pervidere/schema";
import { scan } from "../../scanner/src/scan.ts";
import { ANGULAR_FILES } from "../../scanner/test/angularFixtures.ts";
import { callTree } from "../src/graph/callTree.ts";
import { DEFAULT_EXCLUDED } from "../src/graph/packages.ts";
import { buildIndex } from "../src/graph/relations.ts";
import { renderForest, type StackNode } from "../src/graph/renderStack.ts";
import { routeEndpoints } from "../src/graph/routeEndpoints.ts";
import { hasCodeLanguage } from "../src/lib/codeFiles.ts";

const filter = { excluded: new Set(DEFAULT_EXCLUDED), hideAll: false, showAssets: false };
let dir: string;
let s: Snapshot;
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "pv-view-angular-"));
  for (const [p, t] of Object.entries(ANGULAR_FILES)) {
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), t);
  }
  s = await scan(dir, { cache: false, types: false, mergeSingleExport: false });
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const HTML = "src/app/items/items.component.html";
const ITEMS = "src/app/items/items.component.ts#ItemsComponent";

describe("an Angular app in the views", () => {
  test("its render tree: main.ts, the root component, the routes in its <router-outlet>, a template's lines in the template", () => {
    const f = renderForest(s, buildIndex(s), filter);
    expect(f.entries.map((e) => e.id)).toEqual(["src/main.ts"]);
    const way: string[] = [];
    let row: StackNode | undefined;
    const walk = (n: StackNode, at: string[]) => {
      if (n.id.endsWith("#ItemRowComponent")) {
        way.push(...at);
        row = n;
      }
      n.kids.forEach((k) => walk(k, [...at, n.id]));
    };
    f.entries.forEach((e) => walk(e, []));
    expect(way.filter((id) => !id.startsWith("ext:"))).toEqual(["src/main.ts", "src/app/app.component.ts#AppComponent", "route:/items", "route:/items (index)", ITEMS]);
    expect(row!.sites).toMatchObject([{ file: HTML, line: 5 }]);
  });
  test("its call tree: a template's call opens in the template", () => {
    const { rows } = callTree(s, buildIndex(s), ITEMS);
    const label = rows.find((r) => r.kind === "el" && r.member === "label");
    expect(label).toMatchObject({ site: { from: HTML, line: 2 } });
    expect(rows.find((r) => r.kind === "el" && r.member === "list")).toMatchObject({ site: { from: ITEMS, line: 19 } });
  });
  test("a route's requests: on load through ngOnInit, on an event through a (removed)", () => {
    expect(routeEndpoints(s, buildIndex(s), "route:/items (index)").endpoints.map((e) => `${e.method} ${e.url} ${e.when}`)).toEqual(["GET /api/items load", "DELETE /api/items/{id} event"]);
  });
  test("a template has a language of its own in Code", () => {
    expect(hasCodeLanguage(HTML)).toBe(true);
  });
});

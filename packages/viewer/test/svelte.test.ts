import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Snapshot } from "@pervidere/schema";
import { scan } from "../../scanner/src/scan.ts";
import { SVELTE_FILES } from "../../scanner/test/svelteFixtures.ts";
import { dbUse } from "../src/graph/dbUse.ts";
import { DEFAULT_EXCLUDED } from "../src/graph/packages.ts";
import { buildIndex } from "../src/graph/relations.ts";
import { renderStack, type StackNode } from "../src/graph/renderStack.ts";
import { routeEndpoints } from "../src/graph/routeEndpoints.ts";
import { routeAt } from "../src/lib/preview.ts";

const filter = { excluded: new Set(DEFAULT_EXCLUDED), hideAll: false, showAssets: false };
let dir: string;
let s: Snapshot;
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "pv-view-svelte-"));
  for (const [p, t] of Object.entries(SVELTE_FILES)) {
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), t);
  }
  s = await scan(dir, { cache: false, types: false, mergeSingleExport: false });
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("a SvelteKit app in the views", () => {
  test("a page's tree: its layout around it", () => {
    const ids = (n: StackNode): string[] => [s.nodes[n.id]?.filePath ?? n.id, ...n.kids.flatMap(ids)];
    const all = ids(renderStack(s, buildIndex(s), "route:/(shop)/items", filter).tree);
    expect(all.slice(0, 2)).toEqual(["src/routes/+layout.svelte", "src/routes/(shop)/items/+page.svelte"]);
    expect(all).toContain("src/lib/Card.svelte");
  });
  test("its requests: a layout's load on the server, the page's own in the browser", () => {
    expect(routeEndpoints(s, buildIndex(s), "route:/(shop)/items").endpoints.map((e) => `${e.method} ${e.url} ${e.when} ${e.side}`)).toEqual(["GET /api/items load client", "GET https://id.example.com/me load server", "DELETE /api/items/{id} event client"]);
  });
  test("its database fields: read by load, written by an action", () => {
    const u = dbUse(s, buildIndex(s), "route:/(shop)/items", filter);
    expect(u.tables.map((t) => [t.name, t.read, t.write, t.fields.filter((f) => f.write).map((f) => f.name)])).toEqual([["Item", true, true, ["name"]]]);
  });
  test("an address finds its page", () => expect(routeAt(s, "/items/7")?.id).toBe("route:/(shop)/items/[id=integer]"));
});

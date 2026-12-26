import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { JsxNode, Snapshot } from "@pervidere/schema";
import { scan } from "../src/scan.ts";
import { SVELTE_FILES } from "./svelteFixtures.ts";

let dir: string;
let s: Snapshot;
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "pv-svelte-"));
  for (const [p, t] of Object.entries(SVELTE_FILES)) {
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), t);
  }
  s = await scan(dir, { cache: false, types: false, mergeSingleExport: false });
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const find = (list: JsxNode[] | undefined, tag: string): JsxNode | undefined => {
  for (const j of list ?? []) {
    const hit = j.tag === tag ? j : find(j.children, tag);
    if (hit) return hit;
  }
  return undefined;
};
const ITEMS_FILE = "src/routes/(shop)/items/+page.svelte";
const items = () => Object.values(s.nodes).find((n) => n.filePath === ITEMS_FILE && n.kind === "component")!;
const conds = (j: JsxNode | undefined) => j?.conditions.map((c) => `${c.kind}: ${c.expr}`);
const route = (id: string) => s.nodes[`route:${id}`]?.route;

describe("Svelte", () => {
  test("a SvelteKit app; a component's props by $props() or export let", () => {
    expect([s.framework, s.frameworks?.map((f) => f.name)]).toEqual(["sveltekit", ["Svelte"]]);
    const props = (id: string) => s.nodes[id]!.props?.map((p) => `${p.name}${p.optional ? "?" : ""}: ${p.type}${p.default ? ` = ${p.default}` : ""}`);
    expect(props("src/lib/Card.svelte#Card")).toEqual(["title: string", "wide?: boolean = false", "header?: Snippet", "children: Snippet"]);
    expect(props("src/lib/Old.svelte#Old")).toEqual(['size?: undefined = "md"', "name: undefined"]);
  });
  test("SVELTE-1 tags are the components the script imports, $lib included, at their lines", () => {
    expect(find(items().renderTree, "Card")).toMatchObject({ targetId: "src/lib/Card.svelte#Card", loc: { line: 19 } });
    expect(find(items().renderTree, "Old")).toMatchObject({ targetId: "src/lib/Old.svelte#Old" });
  });
  test("{#each}, {:else}, {#await}, {#if} are conditions; snippets and slots", () => {
    const tree = items().renderTree;
    expect(conds(find(tree, "Card"))).toEqual(["map: data.items"]);
    expect(conds(find(tree, "p"))).toEqual(["if: !(data.items).length"]);
    expect(conds(find(tree, "i"))).toEqual(["suspense: waiting for refresh()"]);
    expect(conds(find(find(tree, "Card")!.children, "b"))).toEqual(["prop: header"]);
    expect(conds(find(find(tree, "Old")!.children, "b"))).toEqual(["prop: icon"]);
    const card = s.nodes["src/lib/Card.svelte#Card"]!.renderTree;
    expect([find(card, "{@render header}")!.slot, find(card, "{@render children}")!.slot]).toEqual(["header", "children"]);
    expect(find(s.nodes["src/lib/Old.svelte#Old"]!.renderTree, "slot[icon]")!.slot).toBe("icon");
  });
  test("SVELTE-2 calls of the script and the markup, on load or on an event", () => {
    const n = items();
    const call = (name: string) => s.edges.find((e) => e.kind === "invokes" && e.from === n.id && e.to === `src/lib/api.ts#${name}`)!;
    expect(call("label")).toMatchObject({ line: 19 });
    expect(call("label").event).toBeUndefined();
    expect(call("remove").event).toBe(true);
    expect(n.apiCalls).toMatchObject([{ method: "GET", path: "/api/items" }]);
    expect(n.apiCalls![0]!.event).toBeUndefined();
  });
  test("SvelteKit's routes: pages with load and actions, layouts, endpoints, matchers and groups", () => {
    expect(route("/")).toMatchObject({ router: "sveltekit", kind: "page", segmentKind: "root", files: { page: "src/routes/+page.svelte", layout: "src/routes/+layout.svelte", error: "src/routes/+error.svelte", "layout loader (server)": "src/routes/+layout.server.ts#load" } });
    expect(route("/(shop)/items")).toMatchObject({ url: "/items", kind: "page", parent: "route:/", files: { "loader (server)": "src/routes/(shop)/items/+page.server.ts#load", action: "src/routes/(shop)/items/+page.server.ts#actions" } });
    expect(route("/(shop)/items/[id=integer]")).toMatchObject({ url: "/items/[id]", params: ["id"], parent: "route:/(shop)/items" });
    expect(route("/api/items/[id]")).toMatchObject({ kind: "api", methods: ["DELETE"] });
    const nav = s.edges.filter((e) => e.kind === "navigates").map((e) => `${e.via} ${e.to}`).sort();
    expect(nav).toEqual(["link route:/(shop)/items", "link route:/(shop)/items/[id=integer]"]);
    expect(s.nodes["src/lib/server/db.ts"]!.moduleType).toBe("server");
  });
});

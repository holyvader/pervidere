import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { JsxNode, Snapshot } from "@pervidere/schema";
import { readAngularTemplate, withoutPipes } from "../src/frameworks/angular/template.ts";
import { parseSelector, selects } from "../src/frameworks/angular/index.ts";
import { SourceText } from "../src/extract/util.ts";
import { type MarkupNode, parseMarkup } from "../src/markup/parse.ts";
import { scan } from "../src/scan.ts";
import { affectsScan } from "../src/watch.ts";
import { ANGULAR_FILES } from "./angularFixtures.ts";

let dir: string;
let s: Snapshot;
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "pv-angular-"));
  for (const [p, t] of Object.entries(ANGULAR_FILES)) {
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), t);
  }
  s = await scan(dir, { cache: false, types: false, mergeSingleExport: false });
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const ITEMS = "src/app/items/items.component.ts#ItemsComponent";
const HTML = "src/app/items/items.component.html";
const find = (list: JsxNode[] | undefined, tag: string): JsxNode | undefined => {
  for (const j of list ?? []) {
    const hit = j.tag === tag ? j : find(j.children, tag);
    if (hit) return hit;
  }
  return undefined;
};
const conds = (j: JsxNode | undefined) => j?.conditions.map((c) => `${c.kind}: ${c.expr}`);
const calls = (from: string, to: string) => s.edges.find((e) => e.kind === "invokes" && e.from === from && e.to === to)?.calls;

describe("Angular: components", () => {
  test("an Angular app, not a React one", () => {
    expect(s.framework).toBe("angular");
    expect(s.frameworks?.map((f) => f.name)).toEqual(["Angular"]);
  });
  test("decorated classes: components and directives; services, pipes and modules are classes", () => {
    const kind = (id: string) => s.nodes[id]?.kind;
    expect(kind(ITEMS)).toBe("component");
    expect(kind("src/app/items/allowed.directive.ts#AllowedDirective")).toBe("component");
    expect(kind("src/app/items/items.service.ts#ItemsService")).toBe("function");
    expect(kind("src/app/items/money.pipe.ts#MoneyPipe")).toBe("function");
  });
  test("inputs and outputs are its props, by decorator or function", () => {
    expect(s.nodes["src/app/header.component.ts#HeaderComponent"]!.props).toMatchObject([{ name: "title", type: "string", optional: false }]);
    expect(s.nodes[ITEMS]!.props).toMatchObject([{ name: "filter", type: "string", optional: true, default: '""' }, { name: "picked", type: "output<number>" }]);
  });
  test("ANGULAR-1 a template's elements are the components their selectors name, with the line in the file they're written in", () => {
    const row = find(s.nodes[ITEMS]!.renderTree, "app-item-row")!;
    expect(row).toMatchObject({ native: false, targetId: "src/app/items/item-row.component.ts#ItemRowComponent", file: HTML, loc: { line: 5 } });
    expect(s.nodes[HTML]).toMatchObject({ kind: "module" });
    // written in the class's own file: no other file
    const header = find(s.nodes["src/app/app.component.ts#AppComponent"]!.renderTree, "app-header")!;
    expect(header).toMatchObject({ targetId: "src/app/header.component.ts#HeaderComponent", loc: { line: 8 } });
    expect(header.file).toBeUndefined();
  });
  test("blocks and structural directives are conditions; the project's own directive stands around the element", () => {
    const tree = s.nodes[ITEMS]!.renderTree;
    expect(conds(find(tree, "app-item-row"))).toEqual(["if: items.length", "map: items"]);
    expect(conds(find(tree, "p"))).toEqual(["if: items.length", "if: !(items).length"]);
    expect(find(tree, "*appAllowed")).toMatchObject({ targetId: "src/app/items/allowed.directive.ts#AllowedDirective", children: [{ tag: "button" }] });
    const row = s.nodes["src/app/items/item-row.component.ts#ItemRowComponent"]!.renderTree;
    expect([conds(find(row, "li")), conds(find(row, "span"))]).toEqual([["if: item"], ["map: item.tags"]]);
  });
  test("<ng-content> is where what it's handed goes", () => {
    expect(find(s.nodes["src/app/header.component.ts#HeaderComponent"]!.renderTree, "ng-content")!.slot).toBe("children");
  });
});

describe("Angular: what runs", () => {
  test("ANGULAR-2 a template's calls of a service are the component's, at their line in the template", () => {
    const of = calls(ITEMS, "src/app/items/items.service.ts#ItemsService")!;
    expect(of).toContainEqual({ member: "label", line: 2, col: 34, file: HTML });
    expect(of).toContainEqual({ member: "ready", line: 2, col: 14, file: HTML, event: true });
  });
  test("ngOnInit, and what it calls, runs on load; a method a (click) calls, on the event", () => {
    const of = calls(ITEMS, "src/app/items/items.service.ts#ItemsService")!;
    expect(of.find((c) => c.member === "list")).toMatchObject({ in: "load" });
    expect(of.find((c) => c.member === "list")!.event).toBeUndefined();
    expect(of.find((c) => c.member === "remove")!.event).toBe(true);
  });
  test("inject(Service).method() is a call of it; a pipe is one too", () => {
    expect(calls("src/app/auth.ts#signedIn", "src/app/items/items.service.ts#ItemsService")).toMatchObject([{ member: "ready" }]);
    expect(s.edges.some((e) => e.kind === "invokes" && e.from === ITEMS && e.to.endsWith("#MoneyPipe"))).toBe(true);
  });
  test("HttpClient's requests are API calls", () => {
    expect(s.nodes["src/app/items/items.service.ts#ItemsService"]!.apiCalls?.map((c) => `${c.method} ${c.path}`)).toEqual(["GET /api/items", "DELETE /api/items/{id}"]);
  });
});

describe("Angular Router", () => {
  const route = (id: string) => s.nodes[`route:${id}`]?.route;
  test("routes loaded from other files, through a module's routing too; an enum's path; guards; no redirects", () => {
    const names = Object.values(s.nodes).filter((n) => n.kind === "route").map((n) => n.name).sort();
    expect(names).toEqual(["/", "/admin", "/admin", "/items", "/items", "/items/:id"]);
    expect(route("/items")).toMatchObject({ router: "angular", kind: "segment", files: { guard: "src/app/auth.ts#signedIn" } });
    expect(route("/items (index)")).toMatchObject({ parent: "route:/items", files: { page: ITEMS } });
    expect(route("/items/:id")).toMatchObject({ params: ["id"], files: { page: "src/app/items/item.component.ts#ItemComponent" } });
    expect(route("/admin (index)")).toMatchObject({ parent: "route:/admin", files: { page: "src/app/admin/admin.component.ts#AdminComponent" } });
  });
  test("routerLink and router.navigate() reach them", () => {
    const nav = s.edges.filter((e) => e.kind === "navigates").map((e) => `${e.from.split("#")[1]} ${e.via} ${e.to}`);
    expect(nav).toContain("AppComponent link route:/items (index)");
    expect(nav).toContain("ItemsComponent link route:/items/:id");
    expect(nav).toContain("ItemsComponent push route:/items/:id");
  });
});

describe("reading templates", () => {
  const shape = (nodes: MarkupNode[]): string => nodes.map((n) => (n.type === "element" ? `<${n.tag}${n.attrs.map((a) => ` ${a.name}`).join("")}>(${shape(n.children)})` : n.type === "block" ? `@${n.name}[${n.params.trim()}](${shape(n.children)})` : `{${n.code.trim()}}`)).join("");
  test("tags left open, void tags, raw text, comments, quotes and braces in code", () => {
    expect(shape(parseMarkup(`<ul><li>a<li>b</ul><br><input [x]="'>'"><!-- <b> --><script>if (a < b) {}</script>{{ '}}' }}`, "angular"))).toBe("<ul>(<li>()<li>())<br>()<input [x]>()<script>(){'}}'}");
    expect(shape(parseMarkup("@if (a) {<b/>} @else {{{x}}}<i></i>", "angular"))).toBe("@if[a](<b>())@else[]({x})<i>()");
    expect(shape(parseMarkup("{n, plural, =1 {one} other {many}}<p>user@if.com</p>", "angular"))).toBe("<p>()");
  });
  test("the same for Svelte and Vue", () => {
    expect(shape(parseMarkup("{#if a}<A {...p} on:click={() => { x() }} />{:else if b}<B/>{:else}c{/if}{#each xs as x (x.id)}<X {x}/>{/each}", "svelte"))).toBe("@if[a](<A ... on:click>())@else if[b](<B>())@else[]()@each[xs as x (x.id)](<X x>())");
    expect(shape(parseMarkup('<A v-if="a > b" :x="{ y: 1 }" @click.prevent="go">{{ t("}") }}</A>', "vue"))).toBe('<A v-if :x @click.prevent>({t("}")})');
  });
  test("pipes read as plain code of the same length", () => {
    const pipes = new Set<string>();
    const code = "(a | async)?.b || c ? x : y | date: 'short' : z";
    const out = withoutPipes(code, pipes);
    expect([...pipes]).toEqual(["async", "date"]);
    expect(out.length).toBe(code.length);
    expect(() => new Function("a", "b", "c", "x", "y", "z", `return (${out})`)).not.toThrow();
  });
  test("a piece that doesn't parse takes nothing else with it", () => {
    const t = '<p (click)="a.b(">x</p><i (click)="svc.go(1)"></i>';
    expect(readAngularTemplate(t, new SourceText(t)).uses).toMatchObject([{ root: "svc", members: ["go"], call: true, event: true, line: 1, col: 36 }]);
  });
  test("selectors: tag, attribute, class, :not, several", () => {
    const el = (tag: string, props: Record<string, string | undefined> = {}) => ({ tag, props: Object.entries(props).map(([name, value]) => ({ name, value })) });
    const any = (sel: string, e: ReturnType<typeof el>) => parseSelector(sel).some((x) => selects(x, e));
    expect(any("app-a, button[appB]:not([off])", el("button", { appB: undefined }))).toBe(true);
    expect(any("app-a, button[appB]:not([off])", el("button", { appB: undefined, off: undefined }))).toBe(false);
    expect(any("input[type=checkbox].big", el("input", { type: '"checkbox"', class: '"x big"' }))).toBe(true);
    expect(any("[a],[b]", el("p", { b: undefined }))).toBe(true);
  });
  test("a changed template is read again; the page itself isn't one", () => {
    expect(affectsScan("src/app/a.component.html")).toBe(true);
    expect(affectsScan("src/index.html")).toBe(false);
  });
});

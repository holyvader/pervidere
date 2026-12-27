import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { JsxNode, Snapshot } from "@pervidere/schema";
import { only } from "../src/frameworks/componentFile.ts";
import { componentName } from "../src/frameworks/componentFiles.ts";
import { scan } from "../src/scan.ts";
import { affectsScan } from "../src/watch.ts";
import { VUE_PROJECTS } from "./vueFixtures.ts";

const dirs: string[] = [];
async function scanVue(name: string): Promise<Snapshot> {
  const dir = mkdtempSync(join(tmpdir(), `pv-${name}-`));
  dirs.push(dir);
  for (const [p, t] of Object.entries(VUE_PROJECTS[name]!)) {
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), t);
  }
  return scan(dir, { cache: false, types: false, mergeSingleExport: false });
}
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
const find = (list: JsxNode[] | undefined, tag: string): JsxNode | undefined => {
  for (const j of list ?? []) {
    const hit = j.tag === tag ? j : find(j.children, tag);
    if (hit) return hit;
  }
  return undefined;
};
const calls = (s: Snapshot, from: string, to: string) => s.edges.find((e) => e.kind === "invokes" && e.from === from && e.to === to)?.calls ?? [];
const route = (s: Snapshot, id: string) => s.nodes[`route:${id}`]?.route;
const LIST = "src/pages/UserList.vue#UserList";

describe("Vue", () => {
  let s: Snapshot;
  beforeAll(async () => {
    s = await scanVue("vue");
  });
  test("a Vue app; each .vue file is a component named by its file", () => {
    expect([s.framework, s.frameworks?.map((f) => f.name)]).toEqual(["vue", ["Vue"]]);
    expect(s.nodes[LIST]).toMatchObject({ kind: "component", name: "UserList", exportNames: ["default"] });
    expect(s.nodes["src/ui/user-card.vue#UserCard"]!.kind).toBe("component");
  });
  test("VUE-1 a template's tags are the components the script or the app names, at their lines", () => {
    const tree = s.nodes[LIST]!.renderTree;
    expect(find(tree, "UserCard")).toMatchObject({ targetId: "src/ui/user-card.vue#UserCard", loc: { line: 5 } });
    expect(find(tree, "Extra")).toMatchObject({ targetId: "src/ui/BaseIcon.vue#BaseIcon" });
    // registered for the whole app, by app.component()
    expect(find(s.nodes["src/App.vue#App"]!.renderTree, "BaseIcon")).toMatchObject({ targetId: "src/ui/BaseIcon.vue#BaseIcon" });
    // the options' own name for it
    expect(find(s.nodes["src/pages/User.vue#User"]!.renderTree, "Card")).toMatchObject({ targetId: "src/ui/user-card.vue#UserCard" });
  });
  test("v-if, v-else-if, v-else and v-for are conditions; slots and what's handed to them", () => {
    const tree = s.nodes[LIST]!.renderTree!;
    expect(tree.map((j) => `${j.tag} ${j.conditions.map((c) => `${c.kind}: ${c.expr}`).join(" & ")}`.trim())).toEqual(["p if: busy", "p if: !users.length", "ul if: !(busy || !users.length)", "Extra"]);
    expect(find(tree, "UserCard")!.conditions).toMatchObject([{ kind: "map", expr: "users" }]);
    expect(find(s.nodes["src/ui/AppShell.vue#AppShell"]!.renderTree, "slot[header]")!.slot).toBe("header");
    expect(find(s.nodes["src/App.vue#App"]!.renderTree, "BaseIcon")!.conditions).toMatchObject([{ kind: "prop", expr: "header" }]);
  });
  test("props, models and events, by macro or option", () => {
    const props = (id: string) => s.nodes[id]!.props?.map((p) => `${p.name}${p.optional ? "?" : ""}: ${p.type}${p.default ? ` = ${p.default}` : ""}`);
    expect(props(LIST)).toEqual(["busy?: boolean = false", "page: number", "@picked?: event"]);
    expect(props("src/ui/BaseIcon.vue#BaseIcon")).toEqual(["name: string", 'size?: string | number = "md"']);
    expect(props("src/pages/User.vue#User")).toEqual(["id?: undefined", "@gone?: event"]);
  });
  test("VUE-2 what runs on load and what on an event, in the script and the template", () => {
    const api = calls(s, LIST, "src/api.ts#api");
    expect(api.find((c) => c.member === "users")).toMatchObject({ line: 29 });
    expect(api.find((c) => c.member === "users")!.event).toBeUndefined();
    expect(api.find((c) => c.member === "remove")).toMatchObject({ line: 7, event: true });
    const user = calls(s, "src/pages/User.vue#User", "src/api.ts#api");
    expect(user.map((c) => [c.member, c.in, !!c.event])).toEqual([["users", "load", false], ["remove", "remove", true]]);
    expect(s.edges.some((e) => e.kind === "invokes" && e.from === LIST && e.to === "src/api.ts#label" && !e.event)).toBe(true);
  });
  test("a Pinia store is a hook with its actions, called through it", () => {
    const store = s.nodes["src/stores/cart.ts#useCartStore"]!;
    expect(store.kind).toBe("hook");
    expect(calls(s, LIST, store.id).map((c) => [c.member, !!c.event])).toEqual([["load", false], ["clear", true]]);
    expect(s.nodes["src/stores/prefs.ts#usePrefsStore"]).toMatchObject({ kind: "hook", functions: [{ name: "mode" }, { name: "save" }] });
  });
  test("Vue Router: nested, lazy and named routes, a guard, what's left; no redirects", () => {
    expect(Object.values(s.nodes).filter((n) => n.kind === "route").map((n) => n.name).sort()).toEqual(["/", "/*", "/users", "/users", "/users/:id"]);
    expect(route(s, "/users")).toMatchObject({ router: "vue-router", kind: "segment", files: { layout: "src/pages/Users.vue#Users" } });
    expect(route(s, "/users/:id")).toMatchObject({ parent: "route:/users", files: { page: "src/pages/User.vue#User", guard: "src/guards.ts#signedIn" } });
    const nav = s.edges.filter((e) => e.kind === "navigates").map((e) => `${e.from.split("#")[1]} ${e.via} ${e.to}`).sort();
    expect(nav).toEqual(["Home link route:/users (index)", "Home link route:/users/:id", "User push route:/users (index)", "UserList push route:/users/:id"]);
  });
  test("reading files: names, blanked text, watching", () => {
    expect([componentName("/a/user-card.vue"), componentName("/a/Tabs/index.vue"), componentName("/a/[id].vue"), componentName("/a/404.vue")]).toEqual(["UserCard", "Tabs", "Id", "_404"]);
    expect(only("<a>\nb</a>", [[4, 5]])).toBe("   \nb    ");
    expect(affectsScan("src/App.vue")).toBe(true);
  });
});

describe("Nuxt", () => {
  let s: Snapshot;
  beforeAll(async () => {
    s = await scanVue("nuxt");
  });
  test("pages by their files: nested, optional, whatever is left; the server's routes with their method", () => {
    expect(s.framework).toBe("nuxt");
    expect(route(s, "/users")).toMatchObject({ router: "nuxt", url: "/users", kind: "segment", files: { layout: "app/pages/users.vue" } });
    expect(route(s, "/users/[id]")).toMatchObject({ params: ["id"], parent: "route:/users", files: { page: "app/pages/users/[id].vue" } });
    expect(route(s, "/[[lang]]/about")).toMatchObject({ url: "/[lang]?/about", params: ["lang"] });
    expect(route(s, "/docs/[...slug]")).toMatchObject({ segmentKind: "catchAll", params: ["slug"] });
    expect(route(s, "/api/users/index.get")).toMatchObject({ url: "/api/users", kind: "api", methods: ["GET"] });
    expect(route(s, "/api/users/[id].delete")).toMatchObject({ url: "/api/users/[id]", methods: ["DELETE"] });
  });
  test("components by their folders, composables and utils without an import, the layout around the pages", () => {
    const home = s.nodes["app/pages/index.vue#Index"] ?? Object.values(s.nodes).find((n) => n.filePath === "app/pages/index.vue" && n.kind === "component")!;
    expect(find(home.renderTree, "BaseButton")).toMatchObject({ targetId: "app/components/base/Button.vue#Button" });
    expect(find(home.renderTree, "LazyUserListItem")).toMatchObject({ targetId: "app/components/user/list/UserListItem.vue#UserListItem" });
    expect(s.edges.some((e) => e.kind === "usesHook" && e.from === home.id && e.to === "app/composables/useUsers.ts#useUsers")).toBe(true);
    expect(s.edges.some((e) => e.kind === "invokes" && e.from === home.id && e.to === "app/utils/money.ts#money")).toBe(true);
    expect(s.edges.some((e) => e.kind === "navigates" && e.from === home.id && e.to === "route:/users/[id]")).toBe(true);
    expect(find(s.nodes["app/app.vue#App"]!.renderTree, "NuxtLayout")).toMatchObject({ targetId: "app/layouts/default.vue#Default" });
  });
  test("a server handler runs on the server, and its database calls are its own", () => {
    const h = s.nodes["server/api/users/index.get.ts#default"]!;
    expect(h.moduleType).toBe("server");
    expect(h.dbCalls).toMatchObject([{ table: "prisma:User", reads: [{ fields: ["id"] }] }]);
    expect(s.nodes["app/composables/useUsers.ts#useUsers"]!.apiCalls).toMatchObject([{ method: "GET", path: "/api/users" }]);
  });
});

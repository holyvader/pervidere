import { describe, expect, test } from "bun:test";
import type { GraphNode, JsxNode, Snapshot } from "@pervidere/schema";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scan } from "../../scanner/src/scan.ts";
import { scanTanstack } from "../../scanner/test/tanstack.test.ts";
import { DEFAULT_EXCLUDED } from "../src/graph/packages.ts";
import { buildIndex } from "../src/graph/relations.ts";
import { badgesOf, placeHolds, renderForest, renderStack, rootHolding, type StackNode, stackRoots } from "../src/graph/renderStack.ts";

// A fresh snapshot of the Next.js fixture (not merged: pages are modules declaring their component).
let cached: Promise<Snapshot> | undefined;
const load = () => (cached ??= scan(new URL("../../fixtures/next-app", import.meta.url).pathname, { cache: false, types: false, mergeSingleExport: false }));
const filter = { excluded: new Set(DEFAULT_EXCLUDED), hideAll: false, showAssets: false, hideRemoved: false };
const ids = (n: StackNode): string[] => [n.id, ...n.kids.flatMap(ids)];

describe("render stack", () => {
  test("entry points are the routes with a page", async () => {
    const s = await load();
    expect(stackRoots(s, buildIndex(s), filter).map((r) => r.label)).toEqual(["/", "/dashboard"]);
  });

  test("a route's layout wraps its page, which renders down to the server action it calls", async () => {
    const s = await load();
    const { tree, truncated } = renderStack(s, buildIndex(s), "route:/", filter);
    expect(truncated).toBe(false);
    expect(tree.id).toBe("app/layout.tsx#RootLayout");
    const page = tree.kids.find((k) => k.via === "children")!;
    expect(page.id).toBe("app/page.tsx#HomePage");
    expect(ids(page)).toContain("components/TodoItem.tsx#TodoItem");
    const call = ids(tree).find((id) => id.endsWith("#addTodo"));
    expect(call).toBeDefined();
    // width: the leaves under a block add up to its parent's
    expect(tree.leaves).toBe(tree.kids.reduce((n, k) => n + k.leaves, 0));
  });

  test("without routes, the components nothing else renders are the entry points", async () => {
    const s = await scan(new URL("../../fixtures/react-app", import.meta.url).pathname, { cache: false, types: false, mergeSingleExport: false });
    const index = buildIndex(s);
    const roots = stackRoots(s, index, filter);
    expect(roots.map((r) => r.label)).toContain("App");
    expect(renderStack(s, index, roots[0]!.id, filter).tree.kids.length).toBeGreaterThan(0);
  });

  test("a tree click finds an entry point holding it, keeping the one shown when it does", async () => {
    const s = await load();
    const index = buildIndex(s);
    expect(rootHolding(s, index, "components/Chart.tsx#Chart", filter)).toBe("route:/dashboard");
    expect(rootHolding(s, index, "components/Header.tsx#Header", filter, "route:/dashboard")).toBe("route:/dashboard");
    expect(rootHolding(s, index, "route:/", filter)).toBe("route:/");
  });

  test("a block's badges: the project's functions, types and hooks it uses, in that order", async () => {
    const s = await load();
    const index = buildIndex(s);
    const names = (id: string) => badgesOf(s, index, id, filter).map((b) => `${b.kind}:${s.nodes[b.id]!.name}`);
    expect(names("components/TodoItem.tsx#TodoItem")).toEqual(["function:formatTitle", "type:Todo"]);
    expect(names("components/AddTodoForm.tsx#AddTodoForm")).toEqual(["hook:useToggle"]);
  });

  test("whether the part zoomed into holds a tree row's element (a file: its declarations)", async () => {
    const s = await load();
    const index = buildIndex(s);
    const { tree } = renderStack(s, index, "route:/", filter);
    const page = tree.kids.findIndex((k) => k.id === "app/page.tsx#HomePage");
    expect(placeHolds(s, index, "route:/", [page], "components/TodoItem.tsx#TodoItem", filter)).toBe(true);
    expect(placeHolds(s, index, "route:/", [page], "components/TodoItem.tsx", filter)).toBe(true);
    expect(placeHolds(s, index, "route:/", [page], "components/Header.tsx#Header", filter)).toBe(false);
    expect(placeHolds(s, index, "route:/", [], "components/Header.tsx#Header", filter)).toBe(true);
  });

  test("JSX handed to another component (as children or a prop) renders under that component", () => {
    const loc = { line: 1, col: 1 };
    const comp = (id: string, renderTree: JsxNode[] = []) => ({ id, kind: "component", name: id, filePath: `${id}.tsx`, loc, renderTree }) as unknown as GraphNode;
    const jsx = (targetId: string, children: JsxNode[] = [], conditions: JsxNode["conditions"] = []): JsxNode => ({ tag: targetId, native: false, targetId, props: [], conditions, loc, children });
    // <Detail>: <Surface switcher={<Switch />}><Editor /></Surface> and its own <Footer />
    const detail = comp("Detail", [jsx("Surface", [jsx("Switch", [], [{ kind: "prop", expr: "switcher" }]), jsx("Editor")]), jsx("Footer")]);
    const nodes = Object.fromEntries([detail, comp("Surface"), comp("Switch"), comp("Editor"), comp("Footer")].map((n) => [n.id, n]));
    const edges = ["Surface", "Switch", "Editor", "Footer"].map((to) => ({ from: "Detail", to, kind: "renders" }));
    const s = { nodes, edges } as unknown as Snapshot;
    const { tree } = renderStack(s, buildIndex(s), "Detail", filter);
    expect(tree.kids.map((k) => k.id)).toEqual(["Surface", "Footer"]);
    const surface = tree.kids[0]!;
    expect(surface.kids.map((k) => k.id)).toEqual(["Switch", "Editor"]);
    // handed to it as which prop (Surface renders neither visibly that the scan sees: at the end, as written)
    expect(surface.kids[0]!.handedAs).toEqual([{ uid: surface.uid!, prop: "switcher" }]);
    // what's between its tags: its children, said so
    expect(surface.kids[1]!.handedAs).toEqual([{ uid: surface.uid!, prop: "children" }]);
    expect(surface.kids[0]!.conditions).toBeUndefined();
  });

  test("the render tree starts at the entry files; render helpers' JSX sits under their caller; the rest at the end", () => {
    const loc = { line: 1, col: 1 };
    const node = (id: string, kind: string) => ({ id, kind, name: id, filePath: `${id}.tsx`, loc }) as unknown as GraphNode;
    const nodes = Object.fromEntries(
      [node("main", "module"), node("app.tsx", "module"), node("App", "component"), node("sections", "function"), node("Section", "component"), node("Orphan", "component"), node("Leaf", "component")].map((n) => [n.id, n]),
    );
    const e = (from: string, to: string, kind: string) => ({ from, to, kind });
    // main.tsx renders <App />; App calls sections(), which returns <Section />; Orphan (a library renders it) renders <Leaf />
    const edges = [e("main", "App", "renders"), e("app.tsx", "App", "declares"), e("App", "sections", "invokes"), e("sections", "Section", "renders"), e("Orphan", "Leaf", "renders")];
    const s = { nodes, edges } as unknown as Snapshot;
    const f = renderForest(s, buildIndex(s), filter);
    expect(f.entries.map((n) => n.id)).toEqual(["main"]);
    expect(ids(f.entries[0]!)).toEqual(["main", "App", "Section"]);
    expect(f.rest.map((n) => n.id)).toEqual(["Orphan"]);
  });

  test("TanStack Router: one tree — the root route in <RouterProvider />, each route's routes in its <Outlet />", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pv-tanstack-view-"));
    try {
      const s = await scanTanstack(dir);
      const f = renderForest(s, buildIndex(s), filter);
      expect(f.entries.map((e) => e.id)).toEqual(["src/main.tsx"]);
      // the path from main.tsx down to a route: RouterProvider → __root → Root's <Outlet /> → /_shell → Shell's <Outlet /> (handed to Panel) → /_shell/wiki
      const path = (n: StackNode, id: string): string[] | undefined => {
        if (n.id === id) return [n.tag ?? s.nodes[n.id]!.name];
        for (const k of n.kids) {
          const p = path(k, id);
          if (p) return [n.tag ?? s.nodes[n.id]!.name, ...p];
        }
        return undefined;
      };
      expect(path(f.entries[0]!, "route:/_shell/wiki")).toEqual(["main.tsx", "RouterProvider", "__root", "Root", "Outlet", "/_shell", "Shell", "Panel", "Outlet", "/_shell/wiki"]);
      // a higher-order component around the page: the page under it, as its {component}
      expect(path(f.entries[0]!, "src/Wiki.tsx#Wiki")?.slice(-3)).toEqual(["/_shell/wiki", "withHeader", "Wiki"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});


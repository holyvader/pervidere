import { describe, expect, test } from "bun:test";
import type { Snapshot } from "@pervidere/schema";
import { buildIndex } from "../src/graph/relations.ts";
import { appRootFile, fileCan, fileStarts, noViewWhy, pinsToTabs } from "../src/lib/fileViews.ts";
import { fileNoticeMenuEntries, fileViewMenuEntries } from "../src/lib/fileViewMenus.ts";

// per-file views: what each file can show besides Code, and the switch's menus
const snap = {
  rootDir: "/p",
  nodes: {
    app: { id: "app", kind: "route", name: "/", filePath: "app" },
    layout: { id: "layout", kind: "component", name: "RootLayout", filePath: "app/layout.tsx", file: true, role: "layout", loc: { line: 1, col: 1 } },
    page: { id: "page", kind: "component", name: "HomePage", filePath: "app/page.tsx", file: true, role: "page", loc: { line: 1, col: 1 } },
    hdr: { id: "hdr", kind: "module", name: "Header.tsx", filePath: "components/Header.tsx" },
    Nav: { id: "Nav", kind: "component", name: "Nav", filePath: "components/Header.tsx", loc: { line: 20, col: 1 } },
    Header: { id: "Header", kind: "component", name: "Header", filePath: "components/Header.tsx", role: "page", loc: { line: 5, col: 1 } },
    Props: { id: "Props", kind: "type", name: "HeaderProps", filePath: "components/Header.tsx", loc: { line: 1, col: 1 } },
    cart: { id: "cart", kind: "module", name: "cart.ts", filePath: "lib/cart.ts" },
    total: { id: "total", kind: "function", name: "total", filePath: "lib/cart.ts", loc: { line: 1, col: 1 } },
    load: { id: "load", kind: "function", name: "load", filePath: "lib/load.ts", file: true, loc: { line: 1, col: 1 }, apiCalls: [{ method: "GET", path: "/api/x", via: "fetch", line: 2 }] },
    main: { id: "main", kind: "module", name: "main.ts", filePath: "main.ts", libraryCalls: [{ name: "start", lib: "react", line: 1 }, { name: "boot", line: 2 }] },
    fmt: { id: "fmt", kind: "function", name: "formatTitle", filePath: "lib/format.ts", file: true, loc: { line: 1, col: 1 } },
    types: { id: "types", kind: "module", name: "types.ts", filePath: "lib/types.ts" },
    T: { id: "T", kind: "type", name: "T", filePath: "lib/types.ts" },
    css: { id: "css", kind: "module", name: "globals.css", filePath: "app/globals.css", asset: true },
    react: { id: "react", kind: "external", name: "react", filePath: "react" },
  },
  edges: [
    { id: "e1", kind: "declares", from: "hdr", to: "Header" },
    { id: "e2", kind: "declares", from: "hdr", to: "Nav" },
    { id: "e3", kind: "declares", from: "cart", to: "total" },
    { id: "e4", kind: "invokes", from: "Header", to: "fmt", line: 6 },
    { id: "e5", kind: "renders", from: "page", to: "Header", line: 3 },
  ],
} as unknown as Snapshot;
const index = buildIndex(snap);

describe("a file's starts", () => {
  test("a component file: its components, the default export (it shares the role) first", () => {
    expect(fileStarts(snap, "components/Header.tsx")).toEqual({ module: "hdr", roots: ["Header", "Nav"], callers: ["Header", "Nav"] });
  });
  test("a file merged with its only declaration starts at it", () => {
    expect(fileStarts(snap, "app/page.tsx")).toEqual({ module: "page", roots: ["page"], callers: ["page"] });
  });
  test("what each file can show besides Code", () => {
    expect(fileCan(snap, index, "components/Header.tsx")).toEqual({ tree: true, calls: true });
    expect(fileCan(snap, index, "lib/load.ts")).toEqual({ tree: false, calls: true });
    expect(fileCan(snap, index, "lib/types.ts")).toEqual({ tree: false, calls: false });
    expect(fileCan(snap, index, "app/globals.css")).toEqual({ tree: false, calls: false });
    expect(fileCan(snap, index, "README.md")).toEqual({ tree: false, calls: false });
    expect(fileCan(undefined, undefined, "x.ts")).toEqual({ tree: false, calls: false });
  });
  test("a file that calls nothing has no call tree, whatever it declares or whoever calls it", () => {
    expect(fileCan(snap, index, "lib/format.ts")).toEqual({ tree: false, calls: false });
    expect(fileCan(snap, index, "lib/cart.ts")).toEqual({ tree: false, calls: false });
    expect(fileCan(snap, index, "app/layout.tsx")).toEqual({ tree: true, calls: false });
  });
  test("a file whose calls are outside any declaration has one", () => {
    expect(fileCan(snap, index, "main.ts")).toEqual({ tree: false, calls: true });
  });
  test("IDE-82 a file that declares no component but renders one has a render tree, from the file: the app's entry", () => {
    const s = structuredClone(snap) as any;
    s.edges.push({ id: "e6", kind: "renders", from: "main", to: "Header", line: 3 }, { id: "e7", kind: "renders", from: "hdr", to: "Nav", line: 30 });
    expect(fileStarts(s, "main.ts").roots).toEqual(["main"]);
    expect(fileCan(s, buildIndex(s), "main.ts").tree).toBe(true);
    // (one with components of its own starts at them, as before)
    expect(fileStarts(s, "components/Header.tsx").roots).toEqual(["Header", "Nav"]);
  });
  test("a page calling nothing itself keeps it only for its Endpoints section", () => {
    expect(fileCan(snap, index, "app/page.tsx")).toEqual({ tree: true, calls: false });
    const s = structuredClone(snap) as any;
    s.nodes.app.route = { kind: "page", path: "/", files: { page: "page" } };
    s.nodes.page.renderTree = [{ name: "Header", targetId: "Header", loc: { line: 3, col: 1 }, children: [], conditions: [] }];
    s.nodes.Header.apiCalls = [{ method: "GET", path: "/api/x", via: "fetch", line: 7 }];
    expect(fileCan(s, buildIndex(s), "app/page.tsx")).toEqual({ tree: true, calls: true });
  });
  test("why a view is missing", () => {
    expect(noViewWhy("tree", "lib/format.ts")).toBe("format.ts declares and renders no component or page: it has no render tree");
    expect(noViewWhy("calls", "lib/types.ts")).toBe("types.ts calls nothing of the project's or a library's: it has no call tree");
  });
});

describe("the old pinned starts become file tabs, once", () => {
  test("each start's file after the open tabs, a route by its page, none twice", () => {
    expect(pinsToTabs(snap, ["Nav", "app", "Header", "react", "gone"], ["lib/format.ts"])).toEqual(["lib/format.ts", "components/Header.tsx", "app/page.tsx"]);
  });
  test("the app root: the routes' root layout, else an entry module's file", () => {
    expect(appRootFile(snap, ["app"])).toBe("app/layout.tsx");
    expect(appRootFile(snap, ["hdr"])).toBe("components/Header.tsx");
    expect(appRootFile(snap, [])).toBeUndefined();
  });
});

describe("the switch's right-click menu (CLAUDE.md: a unit test for each new menu)", () => {
  const labels = (es: ReturnType<typeof fileViewMenuEntries>) => es.map((e) => (e.type === "item" ? e.label : e.type === "separator" ? "|" : e.label));
  test("the file's views (the one shown ticked, a missing one disabled), App root, then the panels", () => {
    const picked: string[] = [];
    const es = fileViewMenuEntries({ file: "lib/format.ts", shown: "code", can: { tree: false, calls: true }, onView: (v) => picked.push(v), panels: { diagram: true, preview: false }, onPanel: (p) => picked.push(p), onAppRoot: () => picked.push("root") });
    expect(labels(es)).toEqual(["Code ✓", "Render tree", "Call tree", "Open App Root in the Render Tree", "|", "Hide Diagram", "Show Live preview"]);
    expect(es.map((e) => (e.type === "item" ? !!e.disabled : null))).toEqual([false, true, false, false, null, false, false]);
    const hints = es.map((e) => (e.type === "item" ? String(e.hint ?? "") : ""));
    expect(hints.map((h) => h.replace(/^(⌘|Ctrl\+)/, "#"))).toEqual(["#1", "#2", "#3", "", "", "#4", "#5"]);
    for (const e of es) if (e.type === "item" && !e.disabled) e.onSelect?.();
    expect(picked).toEqual(["code", "calls", "root", "diagram", "preview"]);
  });
  test("the fallback notice: Stay on Code, then Copy", () => {
    let stayed = false;
    const es = fileNoticeMenuEntries("tree", "lib/format.ts", () => (stayed = true));
    expect(es.map((e) => (e.type === "item" ? e.label : "|"))).toEqual(["Stay on Code", "|", "Copy message"]);
    if (es[0]!.type === "item") es[0]!.onSelect?.();
    expect(stayed).toBe(true);
  });
});

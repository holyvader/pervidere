import { beforeEach, describe, expect, test } from "bun:test";
import type { MenuEntry } from "@pervidere/design-system";
import type { GraphNode, Snapshot } from "@pervidere/schema";
import type { TreeNode } from "../src/graph/tree.ts";
import { fileRowKey, plainRowMenu } from "../src/components/menus/fileTreeMenu.tsx";
import { routesFor, treeMenuEntries } from "../src/components/treeMenu.tsx";
import { canPasteInto, copyFiles, fileTargetOf, freeName, nameProblem, useFileAsk, useFileClipboard } from "../src/lib/fileOps.ts";
import { useExplorer } from "../src/store.ts";

/* The Files tree: every file and folder (scanned or not) has the file actions; the routes only where they belong, on the diagram. */

const values = (es: MenuEntry[]) => es.map((e) => (e.type === "separator" ? "|" : String((e as { value?: string }).value)));
const item = (es: MenuEntry[], value: string) => es.find((x) => x.type === "item" && x.value === value) as Extract<MenuEntry, { type: "item" }> | undefined;

const n = (id: string, kind: string, extra: Partial<GraphNode> = {}): GraphNode => ({ id, kind, name: id.split(/[#/]/).at(-1)!, filePath: id.split("#")[0], ...extra }) as unknown as GraphNode;
const snap = (): Snapshot =>
  ({
    schemaVersion: 3,
    createdAt: "2026-12-16T00:00:00.000Z",
    rootDir: "/p",
    framework: "next-app",
    stats: { files: 3, durationMs: 1, phases: {}, cacheHits: 0, types: false },
    nodes: {
      "app/blog/page.tsx": n("app/blog/page.tsx", "module"),
      "src/Button.tsx": n("src/Button.tsx", "module"),
      "route:/blog": n("route:/blog", "route", { filePath: "app/blog", route: { url: "/blog", files: { page: "app/blog/page.tsx" } } as never }),
    },
    edges: [],
  }) as unknown as Snapshot;

const row = (key: string, kind: TreeNode["kind"], path: string, extra: Partial<TreeNode> = {}): TreeNode => ({ key, kind, name: path.split("/").pop() ?? path, path, children: [], ...extra });
const readme = row("file:README.md", "file", "README.md", { plain: true });
const pkg = row("file:package.json", "file", "package.json", { plain: true });

beforeEach(() => {
  useExplorer.getState().setSnapshot(snap(), "s.json");
  useExplorer.getState().setViewMode("diagram");
  useFileClipboard.setState({ items: [], cut: false });
  useFileAsk.setState({ ask: undefined });
});

describe("a file the scan didn't model (.json, .md)", () => {
  test("has Open, the file actions, Copy ▸, Ask Claude and Delete…; never the routes", () => {
    const v = values(treeMenuEntries(pkg, false));
    expect(v).toEqual(["open", "|", "new-file", "new-folder", "cut", "copy-file", "paste", "duplicate", "rename", "|", "copy", "|", "ask-claude", "|", "delete-path"]);
    expect(values(treeMenuEntries(readme, false))).not.toContain("routes-all");
  });

  test("the same menu in every main view", () => {
    for (const mode of ["code", "tree", "calls", "preview"] as const) {
      useExplorer.getState().setViewMode(mode);
      expect(values(treeMenuEntries(readme, false))).toContain("rename");
    }
  });

  test("a commit or a comparison isn't on disk: no file changes, still Open and Copy ▸", () => {
    useExplorer.getState().setSnapshot({ ...snap(), commit: { sha: "a".repeat(40), ref: "main" } } as Snapshot, "c.json");
    expect(values(treeMenuEntries(readme, false))).toEqual(["open", "|", "copy", "|", "ask-claude"]);
  });
});

describe("the routes", () => {
  test("only on a route's file, a folder holding routes, a route row; and only on the diagram", () => {
    // (the diagram worked in: its panel open and used last)
    useExplorer.setState({ panels: { diagram: true, preview: false }, area: "diagram" });
    expect((routesFor(row("app/blog/page.tsx", "file", "app/blog/page.tsx", { id: "app/blog/page.tsx" }), false) as { value?: string } | null)?.value).toBe("routes-all");
    expect(routesFor(row("src/Button.tsx", "file", "src/Button.tsx", { id: "src/Button.tsx" }), false)).toBeNull();
    expect((routesFor(row("dir:app/blog", "folder", "app/blog"), false) as { value?: string } | null)?.value).toBe("routes-folder");
    expect(routesFor(row("dir:src", "folder", "src"), false)).toBeNull();
    expect((routesFor(row("route:/blog", "route", "/blog", { id: "route:/blog" }), false) as { value?: string } | null)?.value).toBe("routes-all");
    expect(routesFor(readme, false)).toBeNull();
    useExplorer.getState().setPanel("diagram", false);
    expect(routesFor(row("app/blog/page.tsx", "file", "app/blog/page.tsx", { id: "app/blog/page.tsx" }), false)).toBeNull();
  });

  test("a scanned file that isn't a route has the file actions but no routes", () => {
    const v = values(treeMenuEntries(row("src/Button.tsx", "file", "src/Button.tsx", { id: "src/Button.tsx" }), false));
    expect(v).toContain("rename");
    expect(v).toContain("paste");
    expect(v).not.toContain("routes-all");
  });

  test("a folder: Find in folder…, Delete folder…", () => {
    const v = values(treeMenuEntries(row("dir:src", "folder", "src"), false));
    expect(v).toContain("find-in-folder");
    expect(v).toContain("delete-path");
  });
});

describe("clipboard, names, keys", () => {
  test("Paste is off until something is cut or copied; never a folder into itself", () => {
    expect(item(plainRowMenu({ path: "", folder: true }), "paste")?.disabled).toBe(true);
    copyFiles([{ path: "src", folder: true }]);
    expect(canPasteInto("")).toBe(true);
    expect(canPasteInto("src")).toBe(false);
    expect(canPasteInto("src/deep")).toBe(false);
    expect(item(plainRowMenu({ path: "", folder: true }), "paste")?.disabled).toBe(false);
  });

  test("the project's root: no Cut / Copy / Rename / Delete of the project itself", () => {
    const v = values(plainRowMenu({ path: "", folder: true }));
    expect(v).toContain("new-file");
    expect(v).not.toContain("rename");
    expect(v).not.toContain("delete-path");
  });

  test("free names and typed names", () => {
    const taken = new Set(["a.json", "a copy.json", "src/x"]);
    expect(freeName("a.json", (p) => taken.has(p), "")).toBe("a copy 2.json");
    expect(freeName("x", (p) => taken.has(p), "src")).toBe("x copy");
    expect(freeName("new.md", (p) => taken.has(p), "")).toBe("new.md");
    expect(nameProblem("", "new-file")).toBeDefined();
    expect(nameProblem("../x", "new-file")).toBeDefined();
    expect(nameProblem("a/b.ts", "new-file")).toBeUndefined();
    expect(nameProblem("a/b.ts", "rename")).toBeDefined();
  });

  test("row targets: files, folders; not routes or placeholders", () => {
    expect(fileTargetOf(readme)).toEqual({ path: "README.md", folder: false });
    expect(fileTargetOf(row("dir:src", "folder", "src"))).toEqual({ path: "src", folder: true });
    expect(fileTargetOf(row("route:/blog", "route", "/blog"))).toBeUndefined();
    expect(fileTargetOf(row("loading:x", "file", "", { placeholder: true }))).toBeUndefined();
  });

  test("F2 asks for a new name, the delete key asks to delete", () => {
    const key = (k: string, mods: Partial<{ metaKey: boolean; ctrlKey: boolean }> = {}) => ({ key: k, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, ...mods });
    expect(fileRowKey(readme, key("F2"))).toBe(true);
    expect(useFileAsk.getState().ask?.kind).toBe("rename");
    expect(fileRowKey(readme, key("q"))).toBe(false);
    const del = /Mac/.test(navigator.platform) ? key("Backspace", { metaKey: true }) : key("Delete");
    expect(fileRowKey(readme, del)).toBe(true);
    expect(useFileAsk.getState().ask).toEqual({ kind: "delete", target: { path: "README.md", folder: false } });
  });
});

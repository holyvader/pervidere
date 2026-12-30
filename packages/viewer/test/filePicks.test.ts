import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { MenuEntry } from "@pervidere/design-system";
import type { GraphNode, Snapshot } from "@pervidere/schema";
import { fileRowKey, pasteEntry } from "../src/components/menus/fileTreeMenu.tsx";
import { selectionMenu } from "../src/components/menus/selectionMenu.tsx";
import { drawable, pickedFiles, pickKeys, topPicks } from "../src/graph/picks.ts";
import type { TreeNode } from "../src/graph/tree.ts";
import { addPicked } from "../src/lib/addPicked.ts";
import { useCodeEditor } from "../src/lib/codeEditor.ts";
import { keepDraft } from "../src/lib/editorDrafts.ts";
import { confirmFileAsk, copyFiles, duplicate, pasteInto, useFileAsk, useFileClipboard, useFilesGone } from "../src/lib/fileOps.ts";
import { useExplorer } from "../src/store.ts";

/* Several rows of the Files tree picked together: what they stand for, their menu and keys, and pasting them, in another worktree too. */

const n = (id: string, kind: string, extra: Partial<GraphNode> = {}): GraphNode => ({ id, kind, name: id.split(/[#/]/).at(-1)!, filePath: id.split("#")[0], ...(id.includes("#") ? { moduleId: id.split("#")[0] } : {}), ...extra }) as unknown as GraphNode;
const snap = (rootDir = "/p"): Snapshot =>
  ({
    schemaVersion: 3,
    createdAt: "2026-12-30T00:00:00.000Z",
    rootDir,
    framework: "react",
    stats: { files: 3, durationMs: 1, phases: {}, cacheHits: 0, types: false },
    nodes: Object.fromEntries([n("src/A.tsx", "module"), n("src/A.tsx#A", "component"), n("src/ui/B.tsx", "module"), n("lib/c.ts", "module"), n("ext:react", "external", { filePath: "react" })].map((x) => [x.id, x])),
    edges: [],
  }) as unknown as Snapshot;

const row = (key: string, kind: TreeNode["kind"], path: string, extra: Partial<TreeNode> = {}): TreeNode => ({ key, kind, name: path.split("/").pop() ?? path, path, children: [], ...extra });
const readme = row("file:README.md", "file", "README.md", { plain: true });
const values = (es: MenuEntry[]) => es.map((e) => (e.type === "separator" ? "|" : String((e as { value?: string }).value)));
const item = (es: MenuEntry[], value: string) => es.find((x) => x.type === "item" && x.value === value) as Extract<MenuEntry, { type: "item" }>;

type Sent = { path: string; action: string; file: string; to?: string; from?: string };
let sent: Sent[] = [];
let refuse: (b: Sent) => string | undefined = () => undefined;
const realFetch = globalThis.fetch;

beforeEach(() => {
  sent = [];
  refuse = () => undefined;
  globalThis.fetch = (async (url: string, init?: { body?: string }) => {
    if (!String(url).startsWith("/api/code/file")) return Response.json({});
    const b = JSON.parse(init!.body!) as Sent;
    sent.push(b);
    const error = refuse(b);
    return Response.json(error ? { ok: false, error } : { ok: true, path: b.to ?? b.file });
  }) as unknown as typeof fetch;
  useExplorer.getState().setSnapshot(snap(), "s.json");
  useExplorer.setState({ watchFiles: true, panels: { diagram: false, preview: false } });
  useCodeEditor.setState({ dirty: {} });
  useFileClipboard.setState({ items: [], cut: false, root: undefined });
  useFileAsk.setState({ ask: undefined });
});
afterEach(() => {
  globalThis.fetch = realFetch;
  useCodeEditor.setState({ dirty: {} });
});

const file = (path: string) => ({ path, folder: false });
const free = () => false;

describe("what picked rows stand for", () => {
  test("a file, a folder, a file the scan didn't read, all a name group holds; not a heading", () => {
    expect(pickKeys(readme)).toEqual(["file:README.md"]);
    expect(pickKeys(row("dir:src", "folder", "src"))).toEqual(["dir:src"]);
    expect(pickKeys(row("group:x", "group", "", { children: [readme, row("dir:src", "folder", "src")] }))).toEqual(["file:README.md", "dir:src"]);
    expect(pickKeys(row("libraries", "libraries", ""))).toEqual([]);
    expect(pickKeys(row("loading:x", "file", "", { placeholder: true }))).toEqual([]);
  });

  test("what's in a picked folder or file goes along once", () => {
    const keys = ["dir:src", "src/A.tsx", "src/A.tsx#A", "dir:src/ui", "lib/c.ts", "file:README.md", "ext:react"];
    expect(topPicks(snap(), keys)).toEqual(["dir:src", "lib/c.ts", "file:README.md", "ext:react"]);
    expect(pickedFiles(snap(), keys)).toEqual([{ path: "src", folder: true }, file("lib/c.ts"), file("README.md")]);
    expect(topPicks(snap(), ["src/A.tsx", "src/A.tsx#A"])).toEqual(["src/A.tsx"]);
    expect(drawable(snap(), [...keys, "dir:docs"])).toEqual(["dir:src", "lib/c.ts", "ext:react"]);
  });
});

describe("the menu and keys of several rows", () => {
  const keys = new Set(["src/A.tsx", "file:README.md"]);

  test("IDE-95 the menu acts on all of them: add, cut, copy, duplicate, paste, paths, ask, delete last", () => {
    const m = selectionMenu(keys, { on: file("README.md"), clear: () => undefined });
    expect(values(m)).toEqual(["add", "|", "cut", "copy-file", "duplicate", "paste", "clear-picked", "|", "copy", "|", "ask-claude", "|", "delete-path"]);
    item(m, "copy-file").onSelect!();
    expect(useFileClipboard.getState()).toMatchObject({ items: [file("src/A.tsx"), file("README.md")], cut: false, root: "/p" });
  });

  test("a commit isn't on disk: only what changes nothing", () => {
    useExplorer.getState().setSnapshot({ ...snap(), commit: { sha: "a".repeat(40), ref: "main" } } as Snapshot, "c.json");
    expect(values(selectionMenu(keys, { clear: () => undefined }))).toEqual(["add", "|", "clear-picked", "|", "copy", "|", "ask-claude"]);
  });

  test("IDE-95 the keys act on all of them, whichever row has the focus", () => {
    const mac = /Mac/.test(navigator.platform);
    const key = (k: string, cmd = true) => ({ key: k, metaKey: mac && cmd, ctrlKey: !mac && cmd, shiftKey: false, altKey: false });
    const files = pickedFiles(snap(), keys);
    expect(fileRowKey(readme, key("x"), undefined, files)).toBe(true);
    expect(useFileClipboard.getState()).toMatchObject({ items: files, cut: true });
    expect(fileRowKey(readme, mac ? key("Backspace") : key("Delete", false), undefined, files)).toBe(true);
    expect(useFileAsk.getState().ask).toMatchObject({ kind: "delete", targets: files });
  });

  test("IDE-95 added to the diagram, which opens when it's closed; a file it can't draw is told", () => {
    addPicked(keys);
    const st = useExplorer.getState();
    expect(st.panels.diagram).toBe(true);
    expect(st.visible).toContain("src/A.tsx");
    expect(st.visible).not.toContain("file:README.md");
    expect(JSON.stringify(st.notice ?? "")).toContain("1 item isn't on the diagram");
  });
});

describe("pasting several", () => {
  test("IDE-96 into another worktree: from the one they were copied in, and the clipboard stays", async () => {
    copyFiles([file("src/A.tsx"), { path: "lib", folder: true }]);
    useExplorer.getState().setSnapshot(snap("/p-hotfix"), "h.json");
    expect(item([pasteEntry({ path: "src", folder: true })!], "paste").hint).toContain("2 items from");
    // (the same path there is another folder, so it isn't one pasted into itself)
    await pasteInto("lib", free);
    expect(sent).toEqual([
      { path: "/p-hotfix", action: "copy", file: "src/A.tsx", to: "lib/A.tsx", from: "/p" },
      { path: "/p-hotfix", action: "copy", file: "lib", to: "lib/lib", from: "/p" },
    ]);
    expect(useFileClipboard.getState().items).toHaveLength(2);
  });

  test("IDE-96 a name taken there, or by one just pasted, gets a new one", async () => {
    copyFiles([file("src/index.ts"), file("lib/index.ts")]);
    await pasteInto("", (p) => p === "index.ts");
    expect(sent.map((b) => b.to)).toEqual(["index copy.ts", "index copy 2.ts"]);
  });

  test("IDE-96 a cut into another worktree moves them, once", async () => {
    copyFiles([file("src/A.tsx")], true);
    useExplorer.getState().setSnapshot(snap("/p-hotfix"), "h.json");
    await pasteInto("src", free);
    expect(sent).toEqual([{ path: "/p-hotfix", action: "rename", file: "src/A.tsx", to: "src/A.tsx", from: "/p" }]);
    expect(useFileClipboard.getState()).toMatchObject({ items: [], cut: false, root: undefined });
  });

  test("IDE-96 a file with unsaved text isn't moved until it's saved", async () => {
    keepDraft("/p", "src/A.tsx", { text: "new", base: "old" });
    copyFiles([{ path: "src", folder: true }], true);
    useExplorer.getState().setSnapshot(snap("/p-hotfix"), "h.json");
    await pasteInto("", free);
    keepDraft("/p", "src/A.tsx", null);
    expect(sent).toEqual([]);
    expect(useFileClipboard.getState().items).toHaveLength(1);
    expect(JSON.stringify(useExplorer.getState().notice)).toContain("A.tsx has unsaved changes: save, then paste again");
  });

  test("one that fails doesn't stop the others, and stays cut", async () => {
    refuse = (b) => (b.file === "src/A.tsx" ? "no permission" : undefined);
    copyFiles([file("src/A.tsx"), file("lib/c.ts")], true);
    await pasteInto("docs", free);
    expect(sent).toHaveLength(2);
    expect(useFileClipboard.getState()).toMatchObject({ items: [file("src/A.tsx")], cut: true });
    expect(JSON.stringify(useExplorer.getState().notice)).toContain("Moved c.ts into docs. Couldn't paste A.tsx: no permission");
  });

  test("duplicate makes a copy of each", async () => {
    await duplicate([file("src/A.tsx"), file("README.md")], (p) => p === "src/A.tsx" || p === "README.md");
    expect(sent.map((b) => b.to)).toEqual(["src/A copy.tsx", "README copy.md"]);
  });

  test("a delete asked in one project isn't asked over another", async () => {
    useFileAsk.setState({ ask: { kind: "delete", target: file("README.md") } });
    useExplorer.getState().setSnapshot(snap("/p-hotfix"), "h.json");
    expect(useFileAsk.getState().ask).toBeUndefined();
    await confirmFileAsk();
    expect(sent).toEqual([]);
  });

  test("delete takes them all, and the rows picked are let go; what couldn't be deleted stays asked about", async () => {
    refuse = (b) => (b.file === "lib/c.ts" ? "no permission" : undefined);
    const before = useFilesGone.getState().n;
    useFileAsk.setState({ ask: { kind: "delete", target: file("README.md"), targets: [file("README.md"), file("lib/c.ts")] } });
    await confirmFileAsk();
    expect(sent.map((b) => [b.action, b.file])).toEqual([["delete", "README.md"], ["delete", "lib/c.ts"]]);
    expect(useFilesGone.getState().n).toBe(before + 1);
    expect(useFileAsk.getState().ask).toMatchObject({ target: file("lib/c.ts"), error: "Couldn't delete c.ts: no permission" });
  });
});

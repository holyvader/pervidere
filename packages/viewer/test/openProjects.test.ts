import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { EditorState } from "@codemirror/state";
import type { GraphNode, Snapshot } from "@pervidere/schema";
import { watchAway } from "../src/lib/awayCleanup.ts";
import { useCodeEditor } from "../src/lib/codeEditor.ts";
import { session } from "../src/lib/editorSession.ts";
import { keepView } from "../src/lib/keepView.ts";
import { acceptBackground, enter, followReturnRead, isLive, RETURN_READ_MS, keptSnapshots, nextProject, pickEviction, slotOf, switchTo, useOpenProjects } from "../src/lib/openProjects.ts";
import { beforeLoad, flipWorkspace, parkedSnapshot, useWorkspace } from "../src/lib/workspace.ts";
import { useExplorer } from "../src/store.ts";

const node = (id: string): GraphNode => ({ id, kind: "component", name: id.split("/").at(-1)!.replace(/\.tsx$/, ""), filePath: id, file: true, exported: true, loc: { line: 1, col: 1 } }) as unknown as GraphNode;
const snap = (rootDir: string, ids: string[], extra: Partial<Snapshot> = {}): Snapshot =>
  ({ schemaVersion: 3, createdAt: "2026-12-10T00:00:00.000Z", rootDir, framework: "react", stats: { files: ids.length, durationMs: 1, phases: {}, cacheHits: 0, types: false }, nodes: Object.fromEntries(ids.map((id) => [id, node(id)])), edges: [], ...extra }) as unknown as Snapshot;
const comparison = (rootDir: string, sha = "b") =>
  snap(rootDir, ["src/App.tsx"], { diff: { base: { ref: "main", sha: "a".repeat(40) }, head: { ref: "feature", sha: sha.repeat(40) }, compared: "a".repeat(40), against: "merge-base", nodes: {}, removed: {}, files: [] } } as unknown as Partial<Snapshot>);
/** What App.tsx does with a snapshot it loaded. */
const load = (s: Snapshot, name: string) => {
  if (!beforeLoad(s, name)) useExplorer.getState().setSnapshot(s, name);
};
const putText = (root: string, file: string, text: string) => {
  const key = `${root}||${file}`;
  session.files.set(`left|${key}`, { root, file, key, side: "left", state: EditorState.create({ doc: text }) });
  session.bases.set(key, { base: "", baseDoc: EditorState.create({ doc: "" }).doc });
};

/** What App.tsx does with a quiet read it loaded (a background refresh). */
const quietLoad = (s: Snapshot, name: string) => {
  if (acceptBackground(s, name) || followReturnRead(s, name)) return;
  load(s, name);
};

describe("project slots (F1.1)", () => {
  // global store state other test files leave behind (the panels, the view) must not leak in
  beforeEach(() => {
    useExplorer.setState({ viewMode: "code", panels: { diagram: true, preview: false }, area: "editor" });
  });

  test("IDE-1 F1.1.c / F1.1.g / A27: opening B through the load path keeps A's text, dirty flags and undo; back to A restores them", async () => {
    load(snap("/a", ["src/A.tsx", "src/B.tsx"]), "a.json");
    useExplorer.getState().addNodes(["src/A.tsx"]);
    useExplorer.getState().addNodes(["src/B.tsx"], { select: "src/B.tsx" });
    useCodeEditor.setState({ tabs: ["src/A.tsx"], active: "src/A.tsx", dirty: { "src/A.tsx": true } });
    putText("/a", "src/A.tsx", "const a = 1;\n// x");
    const before = { visible: useExplorer.getState().visible, past: useExplorer.getState().past.length, selected: useExplorer.getState().selectedId };

    load(snap("/b", ["src/Z.tsx"]), "b.json");
    expect(useExplorer.getState().snapshot?.rootDir).toBe("/b");
    expect(useCodeEditor.getState().root).toBe("/b");
    expect([...session.files.values()].some((f) => f.root === "/a")).toBe(false);
    expect(isLive("/a")).toBe(true);
    expect(useOpenProjects.getState().order).toEqual(expect.arrayContaining(["/a", "/b"]));
    expect(useOpenProjects.getState().active).toBe("/b");

    await switchTo("/a");
    const st = useExplorer.getState();
    expect(st.snapshot?.rootDir).toBe("/a");
    expect(useCodeEditor.getState().root).toBe("/a");
    expect(useCodeEditor.getState().dirty).toEqual({ "src/A.tsx": true });
    expect(useCodeEditor.getState().tabs).toEqual(["src/A.tsx"]);
    expect({ visible: st.visible, past: st.past.length, selected: st.selectedId }).toEqual(before);
    expect([...session.files.values()].find((f) => f.root === "/a")?.state.doc.toString()).toContain("// x");
    expect(useOpenProjects.getState().mru[0]).toBe("/a");
  });

  test("F1.1.a / F1.4: the quiet re-read after more than 2 s away keeps undo, redo, selection and the diagram", async () => {
    await switchTo("/a");
    useExplorer.getState().addNodes(["src/B.tsx"], { select: "src/B.tsx" });
    useExplorer.getState().addNodes(["src/A.tsx"]);
    useExplorer.getState().undo();
    const keep = () => ({ visible: useExplorer.getState().visible, past: useExplorer.getState().past.length, future: useExplorer.getState().future.length, selected: useExplorer.getState().selectedId });
    const before = keep();
    expect(before.past).toBeGreaterThan(0);
    expect(before.future).toBeGreaterThan(0);
    await switchTo("/b");
    slotOf("/a")!.lastShown -= RETURN_READ_MS + 1000;
    await switchTo("/a");
    // the re-read enter() started lands through App's quiet load path
    quietLoad(snap("/a", ["src/A.tsx", "src/B.tsx", "src/C.tsx"]), "a-again.json");
    expect(useExplorer.getState().snapshotName).toBe("a-again.json");
    expect(useExplorer.getState().snapshot?.nodes["src/C.tsx"]).toBeDefined();
    expect(keep()).toEqual(before);
    // a later quiet read (not a return) is not taken by it
    expect(followReturnRead(snap("/a", ["src/A.tsx"]), "a3.json")).toBe(false);
  });

  test("F1.1.a / A27: with the editor beside the Diagram worked in, coming back to a project opens no file (a restore is not a pick)", async () => {
    await switchTo("/a");
    useExplorer.setState({ panels: { diagram: true, preview: false }, area: "diagram" });
    useExplorer.getState().select("src/A.tsx");
    // the user closes the file the pick opened
    useCodeEditor.setState({ tabs: [], active: undefined });
    await switchTo("/b");
    await switchTo("/a");
    expect(useExplorer.getState().selectedId).toBe("src/A.tsx");
    expect(useCodeEditor.getState().tabs).toEqual([]);
    expect(useCodeEditor.getState().active).toBeUndefined();
  });

  test("F1.1.i: a quiet read for a background slot is kept there, not shown; enter applies it", async () => {
    await switchTo("/b");
    expect(useExplorer.getState().snapshot?.rootDir).toBe("/b");
    const fresh = snap("/a", ["src/A.tsx", "src/B.tsx", "src/New.tsx"]);
    expect(acceptBackground(fresh, "a2.json")).toBe(true);
    expect(useExplorer.getState().snapshot?.rootDir).toBe("/b");
    expect(slotOf("/a")?.fresh?.name).toBe("a2.json");
    // the project on screen's own read is not taken
    expect(acceptBackground(snap("/b", []), "b2.json")).toBe(false);
    expect(enter("/a") || true).toBe(true);
    useOpenProjects.setState({});
    expect(useExplorer.getState().snapshotName).toBe("a2.json");
    expect(useExplorer.getState().snapshot?.nodes["src/New.tsx"]).toBeDefined();
  });

  test("A27: a comparison opened in B keeps A's parked comparison; the slot keeps it for watchAway (A3)", async () => {
    load(comparison("/a", "c"), "cmp-a.json");
    expect(flipWorkspace()).toBe(true); // parks the comparison, opens A's working tree (async import)
    await new Promise((r) => setTimeout(r, 20));
    expect(parkedSnapshot()?.rootDir).toBe("/a");
    await switchTo("/b");
    load(comparison("/b", "d"), "cmp-b.json");
    expect(slotOf("/a")?.pair?.parked?.explorer.snapshot?.rootDir).toBe("/a");
    expect(keptSnapshots([]).some((s) => s?.diff?.head.sha === "c".repeat(40))).toBe(true);
    await switchTo("/a");
    expect(useWorkspace.getState().parked).toBeDefined();
  });

  test("F1.1.e pickEviction", () => {
    const s = (rootDir: string, lastShown: number, unsaved = 0, heavy = false) => ({ rootDir, lastShown, unsaved, heavy });
    const none = new Set<string>();
    expect(pickEviction([s("a", 1), s("b", 2), s("c", 3), s("d", 4), s("e", 5)], 4, none)).toBe("a");
    expect(pickEviction([s("a", 1, 1), s("b", 2, 1), s("c", 3, 1), s("d", 4, 1), s("e", 5, 1)], 4, none)).toBeUndefined();
    expect(pickEviction([s("a", 1, 1), s("b", 2), s("c", 3, 0, true), s("d", 4)], 4, none)).toBe("b");
    expect(pickEviction([s("a", 1), s("b", 2), s("c", 3), s("d", 4)], 4, none)).toBeUndefined();
    expect(pickEviction([s("a", 1), s("b", 2), s("c", 3), s("d", 4), s("e", 5)], 4, new Set(["a"]))).toBe("b");
  });

  test("F1.3.a nextProject: the MRU neighbour; one project: none", () => {
    expect(nextProject(["a", "b", "c"], ["c", "a", "b"], "c", 1)).toBe("a");
    expect(nextProject(["a", "b", "c"], ["c", "a", "b"], "c", -1)).toBe("b");
    expect(nextProject(["a"], ["a"], "a", 1)).toBeUndefined();
  });
});

describe("F1.1.h comparisons a background slot keeps", () => {
  test("no removal while a slot holds it; removed once that slot is gone", async () => {
    const calls: string[] = [];
    const orig = globalThis.fetch;
    globalThis.fetch = (async (u: string, init?: RequestInit) => (calls.push(`${u} ${init?.body ?? ""}`), new Response("{}"))) as typeof fetch;
    try {
      const cmp = comparison("/x", "e");
      let held: (Snapshot | undefined)[] = [cmp];
      let cur: Snapshot | undefined = cmp;
      let fire = () => {};
      const stop = watchAway(() => cur, () => held, (fn) => ((fire = fn), () => {}));
      cur = snap("/y", []);
      fire();
      await new Promise((r) => setTimeout(r, 1700));
      expect(calls.filter((c) => c.includes("trees/remove"))).toEqual([]);
      held = [];
      fire();
      await new Promise((r) => setTimeout(r, 1700));
      expect(calls.some((c) => c.includes("trees/remove") && c.includes("e".repeat(40)))).toBe(true);
      stop();
    } finally {
      globalThis.fetch = orig;
    }
  });
});

describe("the view stays when the project changes", () => {
  // the stores are shared with the other test files: back to one group in Code, nothing beside it
  afterAll(() => {
    useCodeEditor.setState({ tabs: [], active: undefined, other: undefined, side: "left" });
    useExplorer.getState().setFileView("code");
    useExplorer.setState({ groupViews: { left: "code", right: "code" }, panels: { diagram: false, preview: false }, area: "editor", treeView: "project" });
  });
  const view = () => {
    const { viewMode, groupViews, focusedSide, treeView, area, panels, pluginSpace } = useExplorer.getState();
    return { viewMode, shown: groupViews[focusedSide], treeView, area, panels, pluginSpace };
  };
  const open = (s: Snapshot, name: string) => keepView(s.rootDir, () => load(s, name));

  test("IDE-110 a kept project comes back in the view shown now, not in the one it was left in", async () => {
    useExplorer.setState({ viewMode: "code", groupViews: { left: "code", right: "code" }, panels: { diagram: false, preview: false }, area: "editor", pluginSpace: null, treeView: "project" });
    load(snap("/v1", ["src/A.tsx"]), "v1.json");
    // left in the call tree, in its right group, with the search beside it
    useCodeEditor.setState({ tabs: ["src/A.tsx"], active: "src/A.tsx", other: { tabs: ["src/A.tsx"], active: "src/A.tsx" }, side: "right" });
    useExplorer.getState().setFileView("calls");
    useExplorer.getState().setTreeView("search");
    open(snap("/v2", ["src/B.tsx"]), "v2.json");
    expect(view()).toMatchObject({ viewMode: "calls", shown: "calls", treeView: "search" });

    useExplorer.getState().setFileView("code");
    useExplorer.getState().setTreeView("project");
    useExplorer.getState().setPanel("preview", true);
    useExplorer.getState().setArea("editor");
    const before = view();
    await switchTo("/v1");
    expect(useExplorer.getState().snapshot?.rootDir).toBe("/v1");
    expect(useCodeEditor.getState().side).toBe("right");
    expect(view()).toEqual(before);
  });

  test("IDE-110 a workspace over the editor (Tests, Git) and the open Diagram stay too", async () => {
    useExplorer.getState().setPanel("diagram", true);
    useExplorer.getState().enterPluginSpace("tests");
    const before = view();
    await switchTo("/v2");
    expect(view()).toEqual(before);
    open(snap("/v3", ["src/C.tsx"]), "v3.json");
    expect(view()).toEqual(before);
    expect(useExplorer.getState().visible).toEqual([]);
    useExplorer.getState().leavePluginSpace();
  });
});

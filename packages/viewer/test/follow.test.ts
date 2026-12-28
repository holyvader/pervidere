import { beforeEach, describe, expect, test } from "bun:test";
import type { GraphNode, Snapshot } from "@pervidere/schema";
import { isComparison } from "../src/lib/diff.ts";
import { useExplorer } from "../src/store.ts";

// A snapshot with files as merged single-declaration nodes, like the scanner writes for small files.
const node = (id: string): GraphNode => ({ id, kind: "component", name: id.split("/").at(-1)!.replace(/\.tsx$/, ""), filePath: id, file: true, exported: true, loc: { line: 1, col: 1 } }) as unknown as GraphNode;
const snap = (ids: string[], edges: [string, string][] = []): Snapshot =>
  ({
    schemaVersion: 3,
    createdAt: "2026-11-29T00:00:00.000Z",
    rootDir: "/p",
    framework: "react",
    stats: { files: ids.length, durationMs: 1, phases: {}, cacheHits: 0, types: false },
    nodes: Object.fromEntries(ids.map((id) => [id, node(id)])),
    edges: edges.map(([from, to]) => ({ from, to, kind: "renders" })),
  }) as unknown as Snapshot;

const place = () => {
  // positions as the canvas would have set them (the layout itself runs in the Canvas)
  const s = useExplorer.getState();
  useExplorer.setState({ placed: s.graph.elements.map((element, i) => ({ element, holds: false, x: i * 300, y: 0, width: 200, height: 80 })) });
};

beforeEach(() => {
  useExplorer.getState().unloadSnapshot();
  useExplorer.getState().setSnapshot(snap(["src/App.tsx", "src/Old.tsx"]), "s.json");
  useExplorer.getState().addNodes(["src/App.tsx", "src/Old.tsx"], { select: "src/Old.tsx" });
  place();
});

describe("followSnapshot (the diagram while Claude edits)", () => {
  test("new elements in the changed files are drawn beside the diagram; kept ones stay put", () => {
    const steps = useExplorer.getState().past.length;
    const appBefore = useExplorer.getState().placed.find((p) => p.element.id === "src/App.tsx")!;
    useExplorer.getState().followSnapshot(snap(["src/App.tsx", "src/Old.tsx", "src/Hello.tsx", "src/Other.tsx"], [["src/App.tsx", "src/Hello.tsx"]]), "s.json", ["src/Hello.tsx", "src/App.tsx"]);
    const s = useExplorer.getState();
    expect(s.visible).toEqual(["src/App.tsx", "src/Old.tsx", "src/Hello.tsx"]); // Other.tsx wasn't touched
    expect(s.snapshot!.nodes["src/Hello.tsx"]).toBeDefined();
    const app = s.placed.find((p) => p.element.id === "src/App.tsx")!;
    expect([app.x, app.y]).toEqual([appBefore.x, appBefore.y]);
    expect(s.placed.some((p) => p.element.id === "src/Hello.tsx")).toBe(true);
    expect(s.past.length).toBe(steps); // only the addNodes step: following isn't an undo step
    // the view goes to what the edit touched: the new element and the changed file on the diagram
    expect(s.fitIds).toEqual(["src/App.tsx", "src/Hello.tsx"]);
    // what the edit brought onto the diagram fades in; what was already there doesn't
    expect(s.appearing).toEqual(["src/Hello.tsx"]);
  });

  test("an edit to nothing on the diagram doesn't move the view", () => {
    useExplorer.getState().consumeFocus();
    useExplorer.getState().followSnapshot(snap(["src/App.tsx", "src/Old.tsx", "src/Other.tsx"]), "s.json", ["src/Unshown.tsx"]);
    expect(useExplorer.getState().fitIds).toBeUndefined();
  });

  test("deleted elements leave the diagram and the selection", () => {
    useExplorer.getState().followSnapshot(snap(["src/App.tsx"]), "s.json", ["src/Old.tsx"]);
    const s = useExplorer.getState();
    expect(s.visible).toEqual(["src/App.tsx"]);
    expect(s.selectedId).toBeUndefined();
    expect(s.graph.elements.map((e) => e.id)).not.toContain("src/Old.tsx");
  });

  test("the same working tree read again under another name meanwhile is followed under the new name", () => {
    // the open copy was replaced by a quiet re-read (the start's, the watcher's): Claude's refresh names the new file
    useExplorer.getState().followSnapshot(snap(["src/App.tsx", "src/Old.tsx", "src/Hello.tsx"]), "newer.json", ["src/Hello.tsx"]);
    expect(useExplorer.getState().snapshotName).toBe("newer.json");
    expect(useExplorer.getState().visible).toContain("src/Hello.tsx");
    // another project, or a branch of this one, on screen: ignored
    const other = { ...snap(["src/X.tsx"]), rootDir: "/elsewhere" } as Snapshot;
    useExplorer.getState().followSnapshot(other, "x.json", ["src/X.tsx"]);
    expect(useExplorer.getState().snapshotName).toBe("newer.json");
    useExplorer.getState().setSnapshot({ ...snap(["src/App.tsx"]), commit: { ref: "main" } } as unknown as Snapshot, "branch.json");
    useExplorer.getState().followSnapshot(snap(["src/App.tsx", "src/Y.tsx"]), "wt.json", ["src/Y.tsx"]);
    expect(useExplorer.getState().snapshotName).toBe("branch.json");
  });

  test("ignored once another project is open; capped at the confirmation limit", () => {
    useExplorer.getState().followSnapshot({ ...snap(["src/X.tsx"]), rootDir: "/other" } as Snapshot, "other.json", ["src/X.tsx"]);
    expect(useExplorer.getState().visible).toEqual(["src/App.tsx", "src/Old.tsx"]);

    useExplorer.setState({ confirmAbove: 2 });
    const many = Array.from({ length: 5 }, (_, i) => `src/N${i}.tsx`);
    useExplorer.getState().followSnapshot(snap(["src/App.tsx", "src/Old.tsx", ...many]), "s.json", many);
    const s = useExplorer.getState();
    expect(s.visible).toEqual(["src/App.tsx", "src/Old.tsx", "src/N0.tsx", "src/N1.tsx"]);
    expect(s.notice).toContain("The assistant added 5 elements: 2 are on the diagram");
  });
});

describe("D9: what the diagram left out is said once per turn, at its end", () => {
  test("no notice during the turn, however the counts change; one at the end, from the turn's union", () => {
    const st = () => useExplorer.getState();
    st().notify(undefined);
    useExplorer.setState({ confirmAbove: 2 });
    const notices: (string | undefined)[] = [];
    const off = useExplorer.subscribe((s, prev) => s.notice !== prev.notice && s.notice && notices.push(s.notice));
    st().followTurn("start");
    const a = ["src/A0.tsx", "src/A1.tsx", "src/A2.tsx"];
    const b = ["src/B0.tsx", "src/B1.tsx", "src/B2.tsx", "src/B3.tsx"];
    st().followSnapshot(snap(["src/App.tsx", "src/Old.tsx", ...a]), "s.json", a);
    st().followSnapshot(snap(["src/App.tsx", "src/Old.tsx", ...a, ...b]), "s.json", b);
    st().followSnapshot(snap(["src/App.tsx", "src/Old.tsx", ...a, ...b]), "s.json", []); // the turn's last refresh
    expect(notices).toEqual([]);
    st().followTurn("end");
    off();
    // 7 brought, 2 + 2 on the diagram
    expect(notices).toEqual(["The assistant added 7 elements: 4 are on the diagram. Add the rest from the picker."]);
    expect(st().visible.length).toBe(6);
  });

  test("a turn that left nothing out says nothing", () => {
    useExplorer.getState().notify(undefined);
    useExplorer.getState().followTurn("start");
    useExplorer.getState().followSnapshot(snap(["src/App.tsx", "src/Old.tsx", "src/N.tsx"]), "s.json", ["src/N.tsx"]);
    useExplorer.getState().followTurn("end");
    expect(useExplorer.getState().notice).toBeUndefined();
  });
});

describe("Claude's changes (a session diff on the working tree)", () => {
  test("changed elements in the touched files come onto the diagram too; it isn't a comparison view", () => {
    useExplorer.getState().unloadSnapshot();
    useExplorer.getState().setSnapshot(snap(["src/App.tsx", "src/Old.tsx", "src/Card.tsx"]), "s.json");
    useExplorer.getState().addNodes(["src/App.tsx"]);
    place();
    const next = snap(["src/App.tsx", "src/Old.tsx", "src/Card.tsx"]);
    next.diff = { session: { at: "t" }, nodes: { "src/Card.tsx": "changed" } } as unknown as Snapshot["diff"];
    useExplorer.getState().followSnapshot(next, "s.json", ["src/Card.tsx"]);
    expect(useExplorer.getState().visible).toEqual(["src/App.tsx", "src/Card.tsx"]);
    expect(isComparison(next)).toBe(false);
    expect(isComparison({ diff: { nodes: {} } as unknown as Snapshot["diff"] })).toBe(true);
  });
});

import { beforeEach, describe, expect, test } from "bun:test";
import type { GraphNode, Snapshot } from "@pervidere/schema";
import { useCodeEditor } from "../src/lib/codeEditor.ts";
import { useTests } from "../src/lib/tests.ts";
import { beforeLoad, canExit, canFlip, dropParked, exitWorkspace, flipWorkspace, isAway, useWorkspace } from "../src/lib/workspace.ts";
import { useExplorer } from "../src/store.ts";

// A comparison opens in a workspace of its own: the project is kept as it is and comes back exactly.
const node = (id: string): GraphNode => ({ id, kind: "component", name: id.split("/").at(-1)!.replace(/\.tsx$/, ""), filePath: id, file: true, exported: true, loc: { line: 1, col: 1 } }) as unknown as GraphNode;
const snap = (ids: string[], extra: Partial<Snapshot> = {}, rootDir = "/p"): Snapshot =>
  ({
    schemaVersion: 3,
    createdAt: "2026-12-10T00:00:00.000Z",
    rootDir,
    framework: "react",
    stats: { files: ids.length, durationMs: 1, phases: {}, cacheHits: 0, types: false },
    nodes: Object.fromEntries(ids.map((id) => [id, node(id)])),
    edges: [],
    ...extra,
  }) as unknown as Snapshot;
const comparison = (rootDir = "/p") =>
  snap(["src/App.tsx", "src/New.tsx"], { diff: { base: { ref: "main", sha: "a".repeat(40) }, head: { ref: "feature", sha: "b".repeat(40) }, compared: "a".repeat(40), against: "merge-base", nodes: { "src/New.tsx": "added" }, removed: {}, files: [] } } as unknown as Partial<Snapshot>, rootDir);

/** What App.tsx does with a snapshot it loaded. */
const load = (s: Snapshot, name: string) => {
  if (!beforeLoad(s, name)) useExplorer.getState().setSnapshot(s, name);
};

beforeEach(() => {
  // an answer from another file's fake fetch isn't a list of tests
  useTests.setState({ info: undefined });
  if (canExit()) exitWorkspace();
  dropParked();
  load(snap(["src/App.tsx", "src/Old.tsx"]), "home.json");
  useExplorer.getState().addNodes(["src/App.tsx", "src/Old.tsx"], { select: "src/Old.tsx" });
  useExplorer.getState().setViewMode("code");
  useCodeEditor.setState({ tabs: ["src/App.tsx", "src/Old.tsx"], active: "src/Old.tsx", dirty: { "src/Old.tsx": true }, caret: { "src/Old.tsx": { file: "src/Old.tsx", line: 7 } } });
});

describe("workspaces", () => {
  test("what is away: comparisons and branch views, not the working tree or Claude's changes", () => {
    expect(isAway(comparison())).toBe(true);
    expect(isAway(snap([], { commit: { ref: "feature", sha: "b".repeat(40) } } as Partial<Snapshot>))).toBe(true);
    expect(isAway(snap([]))).toBe(false);
  });

  test("a comparison starts clean (its own diagram and tabs); Exit brings the project back exactly", () => {
    const before = useExplorer.getState();
    const { past, visible, selectedId, viewMode } = before;
    load(comparison(), "cmp.json");
    expect(useExplorer.getState().snapshotName).toBe("cmp.json");
    expect(useCodeEditor.getState().tabs).toEqual([]);
    expect(useCodeEditor.getState().dirty).toEqual({});
    expect(useWorkspace.getState().home?.name).toBe("home.json");
    // look around in the comparison
    useExplorer.getState().addNodes(["src/New.tsx"], { select: "src/New.tsx" });
    useCodeEditor.setState({ tabs: ["src/New.tsx"], active: "src/New.tsx" });

    exitWorkspace();
    const after = useExplorer.getState();
    expect(after.snapshotName).toBe("home.json");
    expect(after.snapshot).toBe(before.snapshot);
    expect(after.visible).toEqual(visible);
    expect(after.selectedId).toBe(selectedId);
    expect(after.past).toBe(past);
    expect(after.viewMode).toBe(viewMode);
    expect(useCodeEditor.getState()).toMatchObject({ tabs: ["src/App.tsx", "src/Old.tsx"], active: "src/Old.tsx", dirty: { "src/Old.tsx": true } });
    expect(useWorkspace.getState().home).toBeUndefined();
  });

  test("another comparison while away keeps the same home; loading the working tree again goes back to it", () => {
    load(comparison(), "cmp.json");
    load(comparison(), "cmp2.json");
    expect(useWorkspace.getState().home?.name).toBe("home.json");
    // e.g. the branch menu's Working tree: handled as Exit, the newer read swapped in, the diagram kept
    load(snap(["src/App.tsx", "src/Old.tsx", "src/Late.tsx"]), "home2.json");
    const s = useExplorer.getState();
    expect(s.snapshotName).toBe("home2.json");
    expect(s.visible).toEqual(["src/App.tsx", "src/Old.tsx"]);
    expect(s.selectedId).toBe("src/Old.tsx");
    expect(useCodeEditor.getState().dirty).toEqual({ "src/Old.tsx": true });
  });

  test("another project while away: home is let go", () => {
    load(comparison(), "cmp.json");
    load(snap(["src/Main.tsx"], {}, "/other"), "other.json");
    expect(canExit()).toBe(false);
    expect(useExplorer.getState().snapshotName).toBe("other.json");
  });

  test("⌃⇧G flips between the project and the comparison, both kept as they were", () => {
    expect(canFlip()).toBe(false);
    expect(flipWorkspace()).toBe(false);
    load(comparison(), "cmp.json");
    useExplorer.getState().addNodes(["src/New.tsx"], { select: "src/New.tsx" });
    useCodeEditor.setState({ tabs: ["src/New.tsx"], active: "src/New.tsx" });
    const cmp = useExplorer.getState().snapshot;

    expect(flipWorkspace()).toBe(true);
    expect(useExplorer.getState().snapshotName).toBe("home.json");
    expect(useExplorer.getState().selectedId).toBe("src/Old.tsx");
    expect(useCodeEditor.getState()).toMatchObject({ tabs: ["src/App.tsx", "src/Old.tsx"], dirty: { "src/Old.tsx": true } });
    expect(useWorkspace.getState().parked?.label).toBe("main ← feature bbbbbbb");
    expect(canExit()).toBe(false);
    expect(canFlip()).toBe(true);

    expect(flipWorkspace()).toBe(true);
    expect(useExplorer.getState().snapshot).toBe(cmp);
    expect(useExplorer.getState().selectedId).toBe("src/New.tsx");
    expect(useCodeEditor.getState().tabs).toEqual(["src/New.tsx"]);
    expect(useWorkspace.getState()).toMatchObject({ home: { name: "home.json" }, parked: undefined });

    // Exit ends it: nothing kept to flip back to
    exitWorkspace();
    expect(canFlip()).toBe(false);
    expect(useExplorer.getState().snapshotName).toBe("home.json");
  });

  test("a kept comparison: a new comparison or another project replaces it; a rescan of the project doesn't", () => {
    load(comparison(), "cmp.json");
    flipWorkspace();
    load(snap(["src/App.tsx", "src/Old.tsx", "src/Late.tsx"]), "home2.json");
    expect(useWorkspace.getState().parked).toBeDefined();
    load(comparison(), "cmp2.json");
    expect(useWorkspace.getState().parked).toBeUndefined();
    expect(useExplorer.getState().snapshotName).toBe("cmp2.json");
    flipWorkspace();
    load(snap(["src/Main.tsx"], {}, "/other"), "other.json");
    expect(canFlip()).toBe(false);
  });
});

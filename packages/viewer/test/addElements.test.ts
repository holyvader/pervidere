import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import type { MenuEntry } from "@pervidere/design-system";
import type { GraphNode, Snapshot } from "@pervidere/schema";
import { addElementsMenu } from "../src/components/picker/addElementsMenu.tsx";
import { pickedWords, tickState, toAdd, toggleRow } from "../src/components/picker/addPick.ts";
import { paneMenuEntries } from "../src/components/nodeMenu.tsx";
import { folderExpansion, folderPath } from "../src/graph/folder.ts";
import { buildTree, countMatches, idsUnder, matcherOf, type TreeNode } from "../src/graph/tree.ts";
import { writeSetting } from "../src/lib/settings.ts";
import { diagramKey, relationFilterOf, useExplorer } from "../src/store.ts";

const node = (id: string, kind: GraphNode["kind"], filePath: string, name = id): GraphNode => ({ id, kind, name, filePath, ...(kind === "module" ? {} : { moduleId: filePath }) }) as GraphNode;
const snap = (rootDir = "/add"): Snapshot =>
  ({
    schemaVersion: 1,
    rootDir,
    entries: [],
    nodes: Object.fromEntries(
      [
        node("src/price/Price.tsx", "module", "src/price/Price.tsx", "Price.tsx"),
        node("src/price/Price.tsx#Price", "component", "src/price/Price.tsx", "Price"),
        node("src/price/Price.tsx#useRate", "hook", "src/price/Price.tsx", "useRate"),
        node("src/price/tax.ts", "module", "src/price/tax.ts", "tax.ts"),
        node("src/price/tax.ts#tax", "function", "src/price/tax.ts", "tax"),
        node("src/App.tsx", "module", "src/App.tsx", "App.tsx"),
        node("src/App.tsx#App", "component", "src/App.tsx", "App"),
      ].map((n) => [n.id, n]),
    ),
    edges: [],
  }) as unknown as Snapshot;

const st = () => useExplorer.getState();
const s = snap();
const tree = () => buildTree(s, relationFilterOf(st()).libraries);
const find = (key: string, nodes: TreeNode[] = tree()): TreeNode => {
  const walk = (ns: TreeNode[]): TreeNode | undefined => ns.map((n) => (n.key === key ? n : walk(n.children))).find(Boolean);
  return walk(nodes)!;
};
const NONE: ReadonlySet<string> = new Set();
const labels = (es: MenuEntry[]) => es.map((e) => (e.type === "separator" ? "|" : (e as { label: string }).label));

describe("Add elements: what a row stands for", () => {
  test("a folder: every file in it and what they declare", () => {
    expect(idsUnder(find("dir:src/price")).sort()).toEqual(["src/price/Price.tsx", "src/price/Price.tsx#Price", "src/price/Price.tsx#useRate", "src/price/tax.ts", "src/price/tax.ts#tax"]);
  });
  test("under a kind filter only what it shows", () => {
    const hooks = matcherOf("", (n) => n.kind === "decl" && !!n.id && s.nodes[n.id]?.kind === "hook");
    expect(idsUnder(find("dir:src/price"), hooks)).toEqual(["src/price/Price.tsx#useRate"]);
    expect(countMatches(tree(), hooks!)).toBe(1);
  });
  test("under a text filter: a matching file whole, others not", () => {
    const m = matcherOf("tax")!;
    expect(idsUnder(find("dir:src/price"), m).sort()).toEqual(["src/price/tax.ts", "src/price/tax.ts#tax"]);
    expect(matcherOf("  ")).toBeUndefined();
  });
});

describe("Add elements: ticks", () => {
  const ids = idsUnder(find("src/price/Price.tsx"));
  test("a file ticks with everything in it, then partly, then off", () => {
    let picked: ReadonlySet<string> = toggleRow(NONE, ids, NONE);
    expect(tickState(ids, picked, NONE)).toBe("on");
    picked = toggleRow(picked, ["src/price/Price.tsx#useRate"], NONE);
    expect(tickState(ids, picked, NONE)).toBe("partial");
    // a partly ticked row fills up first, then empties
    picked = toggleRow(picked, ids, NONE);
    expect(tickState(ids, picked, NONE)).toBe("on");
    expect(tickState(ids, toggleRow(picked, ids, NONE), NONE)).toBe("off");
  });
  test("what's on the diagram already counts as ticked and isn't added again", () => {
    const drawn = new Set(["src/price/Price.tsx"]);
    const picked = toggleRow(NONE, ids, drawn);
    expect(picked.has("src/price/Price.tsx")).toBe(false);
    expect(tickState(ids, picked, drawn)).toBe("on");
  });
  test("Add: a declaration with its file; a whole folder with its frame until something in it is unticked", () => {
    const inside = (dir: string) => folderExpansion(s, folderPath(dir), true);
    expect(toAdd(s, new Set(["src/App.tsx#App"]), NONE, true, inside)).toEqual(["src/App.tsx", "src/App.tsx#App"]);
    expect(toAdd(s, new Set(["src/App.tsx#App"]), NONE, false, inside)).toEqual(["src/App.tsx#App"]);
    const all = toggleRow(NONE, idsUnder(find("dir:src/price")), NONE, "dir:src/price");
    expect(toAdd(s, all, NONE, true, inside)).toContain("dir:src/price");
    expect(toAdd(s, toggleRow(all, ["src/price/tax.ts#tax"], NONE), NONE, true, inside)).not.toContain("dir:src/price");
  });
  test("the footer says what's ticked", () => {
    expect(pickedWords(s, ["src/App.tsx", "src/price/tax.ts", "src/App.tsx#App"])).toBe("2 files, 1 component");
    expect(pickedWords(s, ["dir:src", "src/price/Price.tsx#useRate"])).toBe("1 folder, 1 hook");
  });
});

describe("the diagram at the start (Bart, 2026-12-23)", () => {
  const last = { visible: ["src/App.tsx"], placed: [], selectedId: undefined };
  // (a store of its own: other files' tests bring theirs)
  const kept = new Map<string, string>();
  const before = globalThis.localStorage;
  beforeAll(() => {
    Object.defineProperty(globalThis, "localStorage", { configurable: true, writable: true, value: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) } });
  });
  afterAll(() => {
    Object.defineProperty(globalThis, "localStorage", { configurable: true, writable: true, value: before });
  });
  beforeEach(() => {
    st().unloadSnapshot();
    st().setPanel("diagram", false);
    writeSetting(diagramKey(s), last);
  });
  test("IDE-5 a project opens with nothing on it; Undo brings the last diagram back", () => {
    st().setSnapshot(snap(), "a.json");
    expect(st().visible).toEqual([]);
    expect(st().panels.diagram).toBe(false);
    st().undo();
    expect(st().visible).toEqual(["src/App.tsx"]);
  });
  test("Bring back last diagram: offered while it's empty, one undo step", () => {
    st().setSnapshot(snap(), "a.json");
    const menu = () => paneMenuEntries({ add: () => {}, fit: () => {}, minimap: false, setMinimap: () => {} });
    expect(labels(menu())).toEqual(["Bring back last diagram", "|", "Add elements…", "|", "Redo a diagram change", "|", "Close the Diagram"]);
    (menu()[0] as { onSelect: () => void }).onSelect();
    expect(st().visible).toEqual(["src/App.tsx"]);
    expect(labels(menu())).not.toContain("Bring back last diagram");
    expect(labels(menu())[0]).toBe("Add elements…");
    st().undo();
    expect(st().visible).toEqual([]);
  });
  test("nothing drawn last time: no Bring back", () => {
    writeSetting(diagramKey(s), undefined);
    st().setSnapshot(snap(), "a.json");
    expect(labels(paneMenuEntries({ add: () => {}, fit: () => {}, minimap: false, setMinimap: () => {} }))[0]).toBe("Add elements…");
  });
  test("the same project read again keeps what's on it; another project comes with nothing on it", () => {
    st().setSnapshot(snap(), "a.json");
    st().setPanel("diagram", true);
    st().addNodes(["src/price/tax.ts"]);
    st().setSnapshot(snap(), "b.json");
    expect(st().visible).toEqual(["src/price/tax.ts"]);
    expect(st().panels.diagram).toBe(true);
    st().setSnapshot(snap("/other"), "c.json");
    expect(st().visible).toEqual([]);
    expect(st().panels.diagram).toBe(true);
  });
});

describe("Add elements' right-click menu", () => {
  const does = { onAdd: () => {}, onClear: () => {}, onCancel: () => {} };
  test("on a row", () => {
    st().setSnapshot(snap(), "a.json");
    expect(labels(addElementsMenu({ ...does, node: find("src/App.tsx"), ticked: false, count: 0, onToggle: () => {} }))).toEqual(["Tick with everything in it", "|", "Add to the diagram", "Untick all", "|", "Copy", "|", "Cancel"]);
    expect(labels(addElementsMenu({ ...does, node: find("src/App.tsx"), ticked: true, count: 2, onToggle: () => {} })).slice(0, 3)).toEqual(["Untick", "|", "Add 2 to the diagram"]);
  });
  test("elsewhere in it", () => {
    expect(labels(addElementsMenu({ ...does, count: 0 }))).toEqual(["Add to the diagram", "Untick all", "|", "Cancel"]);
  });
});

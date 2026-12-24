import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { javascript } from "@codemirror/lang-javascript";
import { ensureSyntaxTree } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import type { MenuEntry } from "@pervidere/design-system";
import type { DebugPaused, GraphNode, LiveInstance, Snapshot } from "@pervidere/schema";
import { editPropsEntries } from "../src/components/debug/editProps.tsx";
import { debugCommands, editLiveProps } from "../src/lib/liveProps.ts";
import { hoverValueMenu } from "../src/components/debug/valueTreeDom.ts";
import { elementMenu } from "../src/components/menus/elementMenu.tsx";
import { frameFor, hoverExpression, hoverShows, HoverValueCache } from "../src/lib/debugHover.ts";
import { editableWhy, editTarget, pageNodesOf, sameIds, usePreviewDebug } from "../src/lib/previewDebug.ts";
import { useExplorer } from "../src/store.ts";

/* L1 (Edit props findable) and D1 (values on hover while paused). */

const labels = (es: MenuEntry[]) => es.map((e) => (e.type === "separator" ? "|" : e.type === "label" ? `#${String(e.label)}` : String(e.label)));
const item = (es: MenuEntry[], value: string) => es.find((e): e is Extract<MenuEntry, { type: "item" }> => e.type === "item" && e.value === value);

// ── D1: what a hover evaluates ────────────────────────────────────────────────────────────────
const stateOf = (doc: string) => {
  const state = EditorState.create({ doc, extensions: [javascript({ jsx: true, typescript: true })] });
  ensureSyntaxTree(state, doc.length, 5000);
  return state;
};
/** The expression for a hover on the n-th (0-based) occurrence of `word`. */
const exprAt = (doc: string, word: string, nth = 0, offset = 1) => {
  let at = -1;
  for (let i = 0; i <= nth; i++) at = doc.indexOf(word, at + 1);
  return hoverExpression(stateOf(doc), at + offset)?.expr;
};

describe("hoverExpression", () => {
  const doc = [
    "type Props = { user: User };",
    "export function Card({ user, items }: Props) {",
    "  const total = items.length + user.profile?.age;",
    "  const label = format(user).name;",
    "  const pick = items[0].id;",
    "  const obj = { total: 1 };",
    "  return <Box title={this.title} />;",
    "}",
  ].join("\n");
  test("a variable, a parameter, a definition", () => {
    expect(exprAt(doc, "total")).toBe("total");
    expect(exprAt(doc, "user", 1)).toBe("user");
    expect(exprAt(doc, "items", 1)).toBe("items");
  });
  test("a member chain up to the hovered name (optional chaining kept)", () => {
    expect(exprAt(doc, "length")).toBe("items.length");
    expect(exprAt(doc, "profile")).toBe("user.profile");
    expect(exprAt(doc, "age")).toBe("user.profile?.age");
    expect(exprAt(doc, "title", 1)).toBe("this.title");
  });
  test("the object of a chain is itself", () => {
    expect(exprAt(doc, "user", 2)).toBe("user");
  });
  test("nothing through a call or an index, nor for types, keys, tags or keywords", () => {
    expect(exprAt(doc, "name")).toBeUndefined();
    expect(exprAt(doc, "id")).toBeUndefined();
    expect(exprAt(doc, "Props")).toBeUndefined();
    expect(exprAt(doc, "total", 1)).toBeUndefined();
    expect(exprAt(doc, "Box")).toBeUndefined();
    expect(exprAt(doc, "title", 0)).toBeUndefined();
    expect(exprAt(doc, "const")).toBeUndefined();
  });
  test("the pointer just after a name still hovers it", () => {
    expect(exprAt(doc, "total", 0, 5)).toBe("total");
  });
});

describe("frameFor", () => {
  const paused = { reason: "breakpoint", frames: [{ id: "f0", name: "lib", url: "x", scopes: [] }, { id: "f1", name: "Card", file: "src/Card.tsx", url: "y", scopes: [] }, { id: "f2", name: "App", file: "src/App.tsx", url: "z", scopes: [] }, { id: "f3", name: "Card", file: "src/Card.tsx", url: "y", scopes: [] }] } as DebugPaused;
  test("the selected frame when it's in the file, else the topmost one there, else none", () => {
    expect(frameFor(paused, 3, "src/Card.tsx")?.id).toBe("f3");
    expect(frameFor(paused, 2, "src/Card.tsx")?.id).toBe("f1");
    expect(frameFor(paused, 0, "src/Other.tsx")).toBeUndefined();
    expect(frameFor(undefined, 0, "src/Card.tsx")).toBeUndefined();
  });
});

describe("HoverValueCache", () => {
  test("one request per name per pause; a new pause asks again", async () => {
    const cache = new HoverValueCache();
    let asked = 0;
    const ask = () => (asked++, Promise.resolve({ value: { t: "number" as const, v: asked } }));
    const p1 = {};
    await cache.get(p1, "f1", "a", ask);
    await cache.get(p1, "f1", "a", ask);
    expect(asked).toBe(1);
    await cache.get(p1, "f2", "a", ask);
    await cache.get(p1, "f1", "b", ask);
    expect(asked).toBe(3);
    // a step: a new pause
    const again = await cache.get({}, "f1", "a", ask);
    expect(asked).toBe(4);
    expect(again.value).toEqual({ t: "number", v: 4 });
    expect(cache.size).toBe(1);
    cache.clear();
    expect(cache.size).toBe(0);
  });
  test("a failed request is an answer with its error (kept too)", async () => {
    const cache = new HoverValueCache();
    const p = {};
    let asked = 0;
    const ask = () => (asked++, Promise.reject(new Error("x is not defined")));
    expect(await cache.get(p, "f", "x", ask)).toEqual({ error: "x is not defined" });
    await cache.get(p, "f", "x", ask);
    expect(asked).toBe(1);
  });
  test("what the hover shows: the value, a side-effect refusal, else nothing", () => {
    expect(hoverShows({ value: { t: "null" } })).toEqual({ value: { t: "null" } });
    expect(hoverShows({ error: "EvalError: Possible side-effect in debug-evaluate" })).toHaveProperty("note");
    expect(hoverShows({ error: "ReferenceError: x is not defined" })).toBeUndefined();
  });
  test("the hover value's menu: Add to Watch, then copy", () => {
    expect(labels(hoverValueMenu("user.name", { t: "string", v: "Ada" }))).toEqual(["Add to Watch", "|", "Copy value", "Copy expression"]);
  });
});

// ── L1: Edit props wherever the component is ───────────────────────────────────────────────────
const n = (id: string, kind: string, extra: Partial<GraphNode> = {}): GraphNode => ({ id, kind, name: id.split("#").at(-1)!, filePath: id.split("#")[0], loc: { line: 3, col: 1 }, moduleId: id.split("#")[0], ...extra }) as unknown as GraphNode;
const snap = (): Snapshot =>
  ({
    schemaVersion: 3,
    createdAt: "2026-12-21T00:00:00.000Z",
    rootDir: "/p",
    framework: "next",
    stats: { files: 3, durationMs: 1, phases: {}, cacheHits: 0, types: false },
    nodes: {
      "src/Badge.tsx#Badge": n("src/Badge.tsx#Badge", "component"),
      "app/Header.tsx#Header": n("app/Header.tsx#Header", "component"),
      "src/Off.tsx#Off": n("src/Off.tsx#Off", "component"),
      "src/util.ts#sum": n("src/util.ts#sum", "function"),
    },
    edges: [],
  }) as unknown as Snapshot;

beforeEach(() => {
  useExplorer.getState().setSnapshot(snap(), "s.json");
  useExplorer.getState().setViewMode("tree");
  usePreviewDebug.setState({ on: false, pageNodes: { "src/Badge.tsx#Badge": "client", "app/Header.tsx#Header": "server", "src/util.ts#sum": "client" }, editFor: undefined, watched: [], onPage: [] });
});
afterEach(() => usePreviewDebug.setState({ on: false, pageNodes: {}, editFor: undefined, bridge: undefined }));

describe("Edit props… entries", () => {
  test("a client component on the page: Edit props…, saying it turns Debug on while it's off", () => {
    const es = editPropsEntries("src/Badge.tsx#Badge", 7);
    expect(labels(es)).toEqual(["Edit props…"]);
    expect(item(es, "edit-props")!.note).toMatch(/Turns on Debug/);
    usePreviewDebug.setState({ on: true });
    expect(item(editPropsEntries("src/Badge.tsx#Badge"), "edit-props")!.note).toBeUndefined();
  });
  test("a server component: Show live props, read only", () => {
    const es = editPropsEntries("app/Header.tsx#Header");
    expect(labels(es)).toEqual(["Show live props"]);
    expect(item(es, "live-props")!.note).toMatch(/server component/);
  });
  test("nothing for a component not on the page, or what isn't a component", () => {
    expect(editPropsEntries("src/Off.tsx#Off")).toEqual([]);
    expect(editPropsEntries("src/util.ts#sum")).toEqual([]);
  });
  test("the element menu has it after the view's own entries, before Copy", () => {
    const l = labels(elementMenu("src/Badge.tsx#Badge", { own: [{ type: "item", value: "inspect", label: "Inspect", onSelect: () => {} }], instance: 3 }));
    expect(l.indexOf("Edit props…")).toBeGreaterThan(l.indexOf("Inspect"));
    expect(l.indexOf("Copy")).toBeGreaterThan(l.indexOf("Edit props…"));
    expect(labels(elementMenu("src/Off.tsx#Off"))).not.toContain("Edit props…");
  });
  test("picking it: Debug on (with a note), the component in the details, the request for that instance", () => {
    editLiveProps("src/Badge.tsx#Badge", 3);
    const d = usePreviewDebug.getState();
    expect(d.on).toBe(true);
    expect(d.editFor).toMatchObject({ id: "src/Badge.tsx#Badge", inst: 3 });
    const st = useExplorer.getState();
    expect(st.inspectedId ?? st.selectedId).toBe("src/Badge.tsx#Badge");
    expect(st.detailsOpen).toBe(true);
    expect(st.notice).toMatch(/Debug turned on/);
  });
  test("the palette: Edit Props of the shown component; Debug on / off while the preview is open", () => {
    useExplorer.getState().inspect("src/Badge.tsx#Badge");
    expect(debugCommands().map((c) => c.label)).toEqual(["Debug: Edit Props of Badge…"]);
    usePreviewDebug.setState({ bridge: { expand: async () => undefined, setProps: async () => undefined, setState: async () => undefined } });
    expect(debugCommands().map((c) => c.id)).toEqual(["debug.editProps", "debug.previewToggle"]);
    useExplorer.getState().inspect("app/Header.tsx#Header");
    expect(debugCommands()[0]!.label).toBe("Debug: Show Live Props of Header");
  });
});

describe("live values helpers", () => {
  test("editTarget: the instance asked when on the page, else the first", () => {
    expect(editTarget({ inst: 5 }, [4, 5])).toBe(5);
    expect(editTarget({ inst: 9 }, [4, 5])).toBe(4);
    expect(editTarget({}, [])).toBeUndefined();
    expect(editTarget(undefined, [1])).toBeUndefined();
  });
  test("editableWhy: props or state, else why not", () => {
    const base: LiveInstance = { id: 1, renders: 1 };
    expect(editableWhy({ ...base, props: { t: "object", entries: [["a", { t: "number", v: 1 }]] } }, [])).toBe(true);
    expect(editableWhy({ ...base, props: { t: "object", entries: [] } }, [{ hook: { kind: "state" } }])).toBe(true);
    expect(editableWhy({ ...base, server: true, readOnly: "A server component" }, [])).toBe("A server component");
    expect(editableWhy({ ...base, props: { t: "object", entries: [] } }, [])).toMatch(/no props or state/);
  });
  test("pageNodesOf: client wins over server; sameIds", () => {
    const matched = new Map([[1, "A"], [2, "A"], [3, "B"]]);
    expect(pageNodesOf(matched, [{ id: 1, server: true }, { id: 2 }, { id: 3, server: true }])).toEqual({ A: "client", B: "server" });
    expect(sameIds([1, 2], [1, 2])).toBe(true);
    expect(sameIds([1, 2], [2, 1])).toBe(false);
  });
});

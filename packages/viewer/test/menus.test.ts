import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { MenuEntry } from "@pervidere/design-system";
import type { GraphNode, Snapshot } from "@pervidere/schema";
import { copySubmenu, elementMenu, importStatement, showInSubmenu } from "../src/components/menus/elementMenu.tsx";
import { groups } from "../src/components/menus/menuParts.ts";
import { edgeMenuEntries, multiMenuEntries, nodeMenuEntries } from "../src/components/nodeMenu.tsx";
import { keyHint } from "../src/lib/keymap.ts";
import { useAgent } from "../src/lib/agent.ts";
import { openFromDiff, showNodeCode, useCodeEditor } from "../src/lib/codeEditor.ts";
import { isViewShown, moveViewTo, resetAllLocations, rightContent } from "../src/lib/viewContainers.ts";
import { usePanel } from "../src/lib/panel.ts";
import { VIEWS } from "../src/lib/views.tsx";
import { IconCode, IconViewTree } from "@pervidere/design-system/icons";
import { useExplorer } from "../src/store.ts";

const n = (id: string, kind: string, extra: Partial<GraphNode> = {}): GraphNode => ({ id, kind, name: id.split("/").at(-1)!.replace(/\.tsx$/, ""), filePath: "src/Button.tsx", loc: { line: 3, col: 1 }, ...extra }) as unknown as GraphNode;
const snap = (): Snapshot =>
  ({
    schemaVersion: 3,
    createdAt: "2026-12-09T00:00:00.000Z",
    rootDir: "/p",
    framework: "react",
    stats: { files: 2, durationMs: 1, phases: {}, cacheHits: 0, types: false },
    nodes: {
      "src/Button.tsx": n("src/Button.tsx", "module", { name: "Button.tsx" }),
      "src/Button.tsx#Button": n("src/Button.tsx#Button", "component", { name: "Button", moduleId: "src/Button.tsx", exportNames: ["Button"], endLine: 9 }),
      "src/App.tsx#App": n("src/App.tsx#App", "component", { name: "App", filePath: "src/App.tsx", exportNames: ["default"] }),
    },
    edges: [{ from: "src/App.tsx#App", to: "src/Button.tsx#Button", kind: "renders", line: 7 }],
  }) as unknown as Snapshot;

const labels = (es: MenuEntry[]) => es.map((e) => (e.type === "separator" ? "|" : e.type === "label" ? `#${String(e.label)}` : String(e.label)));
const find = (es: MenuEntry[], value: string) => es.find((e) => "value" in e && e.value === value);

beforeEach(() => {
  useExplorer.getState().setSnapshot(snap(), "s.json");
  useExplorer.getState().setViewMode("diagram");
  useExplorer.getState().addNodes(["src/App.tsx#App", "src/Button.tsx#Button"], { select: "src/Button.tsx#Button" });
});

describe("groups", () => {
  test("joins with one separator between non-empty groups, none at the ends", () => {
    const a: MenuEntry = { type: "item", value: "a", label: "A", onSelect: () => {} };
    const b: MenuEntry = { type: "item", value: "b", label: "B", onSelect: () => {} };
    expect(labels(groups([], [a], undefined, false, [b], []))).toEqual(["A", "|", "B"]);
    expect(groups()).toEqual([]);
  });
});

describe("importStatement", () => {
  test("named, default and none", () => {
    const s = snap();
    expect(importStatement(s.nodes["src/Button.tsx#Button"]!)).toBe('import { Button } from "./src/Button";');
    expect(importStatement(s.nodes["src/App.tsx#App"]!)).toBe('import App from "./src/App";');
    expect(importStatement(s.nodes["src/Button.tsx"]!)).toBeUndefined();
  });
});

describe("element menu", () => {
  test("IDE-4 groups in the shared order: navigate, the view's own, relations, …, copy/reveal, Claude, destructive last", () => {
    const es = nodeMenuEntries("src/Button.tsx#Button");
    const l = labels(es);
    expect(l[0]).toBe("Show details");
    expect(l.indexOf("Center")).toBeGreaterThan(l.indexOf("Show code"));
    expect(l.indexOf("Used by")).toBeGreaterThan(l.indexOf("Center"));
    expect(l.indexOf("Copy")).toBeGreaterThan(l.indexOf("Used by"));
    expect(l.indexOf("Show in")).toBe(l.indexOf("Copy") + 1);
    expect(l.at(-1)).toBe("Remove from diagram");
    expect(l).not.toContain("Select");
    // no doubled or trailing separators
    expect(l.some((x, i) => x === "|" && (i === 0 || l[i - 1] === "|" || i === l.length - 1))).toBe(false);
  });

  test("Show in leaves out the view on screen and Live preview", () => {
    useExplorer.setState({ panels: { diagram: true, preview: false }, area: "diagram" });
    const m = showInSubmenu("src/Button.tsx#Button");
    expect(m?.type).toBe("submenu");
    const l = labels(m!.type === "submenu" ? m!.entries : []);
    expect(l).not.toContain("Diagram");
    expect(l).not.toContain("Live preview");
    expect(l).toContain("Project tree");
  });

  test("Copy offers name, paths, path:line and the import", () => {
    const m = copySubmenu(["src/Button.tsx#Button"]);
    expect(labels(m!.type === "submenu" ? m!.entries : [])).toEqual(["Name", "Relative path", "Absolute path", "Path:line", "Import statement"]);
  });

  test("a selection of several gets the menu for all of them", () => {
    useExplorer.getState().selectMany(["src/App.tsx#App", "src/Button.tsx#Button"]);
    const l = labels(nodeMenuEntries("src/App.tsx#App"));
    expect(l).toContain("Remove 2 from diagram");
    expect(l).toContain("Ask Claude about 2 selected");
    expect(labels(multiMenuEntries(["src/App.tsx#App", "src/Button.tsx#Button"]))).toContain("Copy");
  });

  test("outside the diagram: no diagram actions, the view's own first after navigation", () => {
    useExplorer.getState().setViewMode("tree");
    const l = labels(elementMenu("src/Button.tsx#Button", { own: [{ type: "item", value: "x", label: "Own", onSelect: () => {} }] }));
    expect(l).not.toContain("Center");
    expect(l.indexOf("Own")).toBeGreaterThan(l.indexOf("Show details"));
  });
});

const pick = async (id: string, value: string) => {
  const e = find(elementMenu(id), value);
  if (e?.type !== "item") throw new Error(`no ${value} in the menu of ${id}`);
  e.onSelect?.();
  await new Promise((r) => setTimeout(r, 5)); // (after the menu closed)
};

describe("IDE-58 Show details brings the Details in front", () => {
  const button = "src/Button.tsx#Button";
  afterEach(() => {
    resetAllLocations();
    useAgent.setState({ open: false });
    useExplorer.getState().setDetailsOpen(true);
  });
  const shown = () => [isViewShown("details"), useExplorer.getState().selectedId ?? useExplorer.getState().inspectedId];

  test("IDE-58 the assistant's tab is in front: it gives way", async () => {
    useAgent.setState({ open: true });
    expect(isViewShown("details")).toBe(false);
    await pick(button, "details");
    expect(shown()).toEqual([true, button]);
  });
  test("IDE-58 the sidebar is folded, the assistant's tab the one in it", async () => {
    useAgent.setState({ open: true });
    useExplorer.getState().setDetailsOpen(false);
    await pick(button, "details");
    expect(shown()).toEqual([true, button]);
  });
  test("IDE-58 the Details moved to the bottom panel: it opens there, the assistant stays", async () => {
    moveViewTo("details", "bottom");
    usePanel.setState({ open: false });
    useAgent.setState({ open: true });
    await pick(button, "details");
    expect(shown()).toEqual([true, button]);
    expect(useAgent.getState().open).toBe(true);
  });
  test("IDE-58 the Details live in the sidebar's bottom place, behind another view there: they come in front below", async () => {
    moveViewTo("details", "right-low");
    moveViewTo("search", "right-low");
    useAgent.getState().setOpen(true);
    expect(rightContent()).toEqual({ split: ["claude", "search"] });
    await pick(button, "details");
    expect(rightContent()).toEqual({ split: ["claude", "details"] });
    expect(shown()).toEqual([true, button]);
  });
});

describe("IDE-59 code opens in the Code view, not in a dialog", () => {
  const at = () => {
    const { active, caret } = useCodeEditor.getState();
    return [useExplorer.getState().viewMode, active, active && caret[active]?.line, useExplorer.getState().codeView];
  };
  beforeEach(() => {
    useCodeEditor.setState({ tabs: [], active: undefined, other: undefined });
    useExplorer.getState().setFileView("tree");
  });
  test("IDE-59 Show code and Show file code land where Show in > Code does, with the Diagram worked in or not", async () => {
    for (const area of ["diagram", "editor"] as const) {
      useExplorer.getState().setFileView("tree");
      useExplorer.getState().setArea(area);
      await pick("src/Button.tsx#Button", "code");
      expect(at()).toEqual(["code", "src/Button.tsx", 3, undefined]);
      useExplorer.getState().setFileView("tree");
      await pick("src/Button.tsx#Button", "file-code");
      expect(at()).toEqual(["code", "src/Button.tsx", 1, undefined]);
      useExplorer.getState().setFileView("tree");
      const showIn = showInSubmenu("src/Button.tsx#Button");
      const code = showIn?.type === "submenu" ? find(showIn.entries, "view:code") : undefined;
      if (code?.type === "item") code.onSelect?.();
      await new Promise((r) => setTimeout(r, 5));
      expect(at()).toEqual(["code", "src/Button.tsx", 3, undefined]);
    }
  });
  test("IDE-59 a relation's line opens in the Code view too", async () => {
    const line = find(edgeMenuEntries(snap().edges[0]!), "line");
    if (line?.type === "item") line.onSelect?.();
    await new Promise((r) => setTimeout(r, 5));
    expect(at()).toEqual(["code", "src/App.tsx", 7, undefined]);
  });
  test("IDE-59 what a diff removed has no file to open: its diff shows; from a diff, an unchanged element opens in Code", () => {
    const s = snap();
    s.diff = { session: { at: "t" }, nodes: { "src/App.tsx#App": "removed" }, before: {}, removed: {}, edges: { added: [], removed: [] } } as unknown as Snapshot["diff"];
    useExplorer.setState({ snapshot: s });
    showNodeCode("src/App.tsx#App");
    expect(useExplorer.getState().codeView).toEqual({ stack: [{ id: "src/App.tsx#App" }], at: 0 });
    openFromDiff("src/Button.tsx#Button");
    expect(at()).toEqual(["code", "src/Button.tsx", 3, undefined]);
  });
});

test("the view switch: {} is Code, </> the Render tree", () => {
  const icon = (v: string) => (VIEWS.find((x) => x.value === v)!.icon as { type: unknown }).type;
  expect(icon("code")).toBe(IconCode);
  expect(icon("tree")).toBe(IconViewTree);
  expect([IconCode.displayName, IconViewTree.displayName]).toEqual(["Braces", "CodeXml"]);
});

describe("edge menu", () => {
  test("where it happens, its ends, its kind alone or hidden", () => {
    const l = labels(edgeMenuEntries(snap().edges[0]!));
    expect(l).toEqual(["Show where it happens", "Go to App", "Go to Button", "Select both ends", "|", "Show only Renders", "Hide Renders"]);
  });
});

test("key hints follow the keymap (JetBrains unless VS Code was picked)", () => {
  expect(keyHint("rename")).toBe("Shift+F6");
});

describe("theme editor: a group's live sample", () => {
  test("the bar's menu has its buttons, Delete last; the question's has its answers", async () => {
    const { leaveThemeMenu, themeEditorMenu } = await import("../src/components/settings/themeMenus.tsx");
    const no = () => {};
    expect(labels(themeEditorMenu({ save: no, cancel: no, duplicate: no, exportFile: no, copy: no, remove: no }))).toEqual(["Save", "Cancel", "Duplicate", "Export file", "|", "Copy", "|", "Delete"]);
    const said: string[] = [];
    for (const e of leaveThemeMenu((a) => said.push(a))) if (e.type === "item") e.onSelect();
    expect(said).toEqual(["save", "stay", "drop"]);
  });
  test("Reset the group's colours (only when one is set), then Copy ▸ the group as JSON", async () => {
    const { colorGroupMenu, aiThemeEntry, changeThemeMenu, newThemeMenu } = await import("../src/components/settings/themeMenus.tsx");
    // asking an assistant (IDE-209): under its own name, with the others beside it, gone with every one off
    const { menuFor } = await import("../src/lib/assistantMenus.ts");
    const both = { on: ["codex", "gemini"] as const, busy: true, askAs: () => {} };
    expect(labels(menuFor([aiThemeEntry((await import("@pervidere/design-system")).BUILT_IN_THEMES[0]!)], "codex", both))).toEqual(["New theme from this with Codex", "Ask another assistant"]);
    expect(labels(menuFor(newThemeMenu(() => {}), undefined))).toEqual(["New theme from the one in use"]);
    const box = changeThemeMenu({ ask: "darker", making: false, says: "Codex changed 1 colour.", change: () => {} });
    expect(labels(menuFor(box, "gemini", both))).toEqual(["Undo the last change", "|", "Copy the message", "|", "Change with Gemini", "Ask another assistant"]);
    // busy in the chat: a theme is asked apart from it
    const others = menuFor(box, "gemini", both).at(-1);
    expect(others?.type === "submenu" && others.entries[0]).toMatchObject({ label: "Change with Codex", disabled: false });
    const { BUILT_IN_THEMES, optionalDefaults } = await import("@pervidere/design-system");
    const paper = BUILT_IN_THEMES.find((t) => t.id === "paper")!;
    const defaults = optionalDefaults(paper);
    let reset = 0;
    const unset = colorGroupMenu("Tests & coverage", paper.colors, defaults, () => reset++);
    expect(labels(unset)).toEqual(["Copy", "|", "Reset Tests & coverage colours"]);
    expect(find(unset, "reset")).toMatchObject({ disabled: true });
    const set = colorGroupMenu("Tests & coverage", { ...paper.colors, testFailed: "#ff0000" }, defaults, () => reset++);
    const r = find(set, "reset")!;
    expect(r).toMatchObject({ disabled: false });
    if (r.type === "item") r.onSelect();
    expect(reset).toBe(1);
    const copy = find(set, "copy")!;
    expect(copy.type === "submenu" && labels(copy.entries)).toEqual(["Tests & coverage colours as JSON"]);
    const shapes = colorGroupMenu("Interface", { ...paper.colors, edgeTop: "#86efac" }, defaults, () => {});
    expect(labels(shapes).at(-1)).toBe("Reset Interface colours");
    expect(find(shapes, "reset")).toMatchObject({ disabled: false });
    expect(labels(colorGroupMenu("Issue trackers", paper.colors, defaults, () => {})).at(-1)).toBe("Reset Issue trackers colours");
    // the Changes sample (the "vs master" chip): its one seed, diffBase
    expect(find(colorGroupMenu("Changes", paper.colors, defaults, () => {}), "reset")).toMatchObject({ disabled: true });
    const changes = colorGroupMenu("Changes", { ...paper.colors, diffBase: "#123456" }, defaults, () => {});
    expect(labels(changes)).toEqual(["Copy", "|", "Reset Changes colours"]);
    expect(find(changes, "reset")).toMatchObject({ disabled: false });
  });

  test("Shape: the three shapes (not the one in use), Copy, then back to the default", async () => {
    const { shapeMenu } = await import("../src/components/settings/themeMenus.tsx");
    const picked: string[] = [];
    const menu = shapeMenu("round", (s) => picked.push(s));
    expect(labels(menu)).toEqual(["Use Simple", "Use Round", "Use Cut", "|", "Copy", "|", "Reset Shape to the default"]);
    expect(find(menu, "round")).toMatchObject({ disabled: true });
    for (const id of ["simple", "reset"]) {
      const e = find(menu, id)!;
      if (e.type === "item") e.onSelect();
    }
    expect(picked).toEqual(["simple", "cut"]);
    expect(find(shapeMenu("cut", () => {}), "reset")).toMatchObject({ disabled: true });
  });

  test("a colour row: Reset to the default (a set optional seed only), then Copy ▸ the colour and its key", async () => {
    const { colorRowMenu } = await import("../src/components/settings/themeMenus.tsx");
    let reset = 0;
    const set = colorRowMenu({ key: "testFailed", label: "Failed" }, "#ff00aa", () => reset++);
    expect(labels(set)).toEqual(["Copy", "|", "Reset Failed to the default"]);
    const r = find(set, "reset")!;
    if (r.type === "item") r.onSelect();
    expect(reset).toBe(1);
    const copy = find(set, "copy")!;
    expect(copy.type === "submenu" && labels(copy.entries)).toEqual(["Colour (#ff00aa)", "Theme-file key (testFailed)"]);
    expect(labels(colorRowMenu({ key: "background", label: "Background" }, "#ffffff"))).toEqual(["Copy"]);
  });
});

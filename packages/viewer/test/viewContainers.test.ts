import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import type { MenuEntry } from "@pervidere/design-system";
import type { GraphNode, Snapshot } from "@pervidere/schema";
import { BUILTIN_VIEWS, containerOf, DEFAULT_RATIO, EMPTY_LAYOUT, moveView, barFolds, normalizeLayout, putInHalf, ratioAt, resetLocations, rightShown, splitPair, type ViewInfo, viewsIn } from "../src/lib/viewLayout.ts";
import { isSplit, isViewShown, moveViewTo, panelTabOf, resetAllLocations, revealView, rightContent, setSplit, useViewLayout, whereIs } from "../src/lib/viewContainers.ts";
import { moveToEntries, railMenu, sashMenu, type ViewMenuActions, viewTabMenu } from "../src/components/containers/viewMenus.tsx";
import { codeBack, codeForward, openCode, useCodeEditor } from "../src/lib/codeEditor.ts";
import { agentHooks, toggleClaude, useAgent } from "../src/lib/agent.ts";
import { usePanel } from "../src/lib/panel.ts";
import { useExplorer } from "../src/store.ts";

/* View containers (Bart 2026-12-21, R1 / R2 / R5 / R6): the layout rules, the menus, the actions, Back restoring the details. */

const labels = (es: MenuEntry[]): string[] => es.map((e) => (e.type === "separator" ? "|" : e.type === "submenu" ? `${String(e.label)} ▸` : String(e.type === "item" ? e.label : e.label)));
const byValue = (es: MenuEntry[], value: string): MenuEntry | undefined => {
  for (const e of es) {
    if ((e.type === "item" || e.type === "submenu") && e.value === value) return e;
    if (e.type === "submenu") {
      const inner = byValue(e.entries, value);
      if (inner) return inner;
    }
  }
  return undefined;
};
const view = (id: string) => BUILTIN_VIEWS.find((v) => v.id === id)!;
const plugin: ViewInfo = { id: "plugin:linear/issues", title: "Issues", home: "right", movable: true };
const VIEWS = [...BUILTIN_VIEWS, plugin];

describe("the layout (lib/viewLayout.ts)", () => {
  test("every view starts at home; a move is an exception to it, moving home drops it", () => {
    expect(viewsIn(EMPTY_LAYOUT, VIEWS, "right").map((v) => v.id)).toEqual(["details", "claude", "plugin:linear/issues"]);
    expect(viewsIn(EMPTY_LAYOUT, VIEWS, "left").map((v) => v.id)).toEqual(["project", "search", "diff"]);
    const moved = moveView(EMPTY_LAYOUT, view("search"), "right");
    expect(moved.at).toEqual({ search: "right" });
    // home views first, then the ones moved in
    expect(viewsIn(moved, VIEWS, "right").map((v) => v.id)).toEqual(["details", "claude", "plugin:linear/issues", "search"]);
    expect(moveView(moved, view("search"), "left").at).toEqual({});
    expect(resetLocations(moveView(moved, view("details"), "bottom")).at).toEqual({});
  });
  test("an unmovable view stays where it is", () => {
    const fixed: ViewInfo = { id: "tests", title: "Tests", home: "left", movable: false };
    expect(moveView(EMPTY_LAYOUT, fixed, "right")).toBe(EMPTY_LAYOUT);
    expect(containerOf({ ...EMPTY_LAYOUT, at: { tests: "right" } }, fixed)).toBe("left");
  });
  test("a view leaving the right sidebar stops being its tab", () => {
    const l = { ...EMPTY_LAYOUT, right: "plugin:linear/issues" };
    expect(moveView(l, plugin, "bottom").right).toBeUndefined();
  });
  test("a stored layout is made safe", () => {
    expect(normalizeLayout(null)).toEqual(EMPTY_LAYOUT);
    const n = normalizeLayout({ at: { search: "right", x: "sideways", details: 3 }, split: true, pair: ["a", "a"], ratio: 4, railHidden: "yes" });
    expect(n).toEqual({ at: { search: "right" }, split: true, ratio: 0.85, railHidden: false });
    expect(normalizeLayout({ ratio: Number.NaN }).ratio).toBe(DEFAULT_RATIO);
  });
  test("the split: the pair remembered, else Claude over Details, else the first two", () => {
    const right = viewsIn(EMPTY_LAYOUT, VIEWS, "right");
    expect(splitPair(EMPTY_LAYOUT, right)).toEqual(["claude", "details"]);
    expect(splitPair({ ...EMPTY_LAYOUT, pair: ["plugin:linear/issues", "details"] }, right)).toEqual(["plugin:linear/issues", "details"]);
    // one of the pair gone: kept with the next other view
    const noDetails = right.filter((v) => v.id !== "details");
    expect(splitPair({ ...EMPTY_LAYOUT, pair: ["details", "plugin:linear/issues"] }, noDetails)).toEqual(["plugin:linear/issues", "claude"]);
    expect(splitPair(EMPTY_LAYOUT, [view("details")])).toBeUndefined();
    expect(putInHalf(["claude", "details"], 0, "details")).toEqual(["details", "claude"]);
    expect(putInHalf(["claude", "details"], 1, "plugin:linear/issues")).toEqual(["claude", "plugin:linear/issues"]);
  });
  test("the right sidebar's view: Claude while open, else the last picked, else the first", () => {
    const right = viewsIn(EMPTY_LAYOUT, VIEWS, "right");
    expect(rightShown(EMPTY_LAYOUT, right, true)).toBe("claude");
    expect(rightShown(EMPTY_LAYOUT, right, false)).toBe("details");
    expect(rightShown({ ...EMPTY_LAYOUT, right: "plugin:linear/issues" }, right, false)).toBe("plugin:linear/issues");
    expect(rightShown(EMPTY_LAYOUT, [view("claude")], false)).toBe("claude");
  });
  test("the sash's ratio stays between 15 % and 85 %", () => {
    expect(ratioAt(150, 100, 200)).toBe(0.25);
    expect(ratioAt(0, 100, 200)).toBe(0.15);
    expect(ratioAt(1000, 100, 200)).toBe(0.85);
  });
});

const calls: string[] = [];
const A: ViewMenuActions = {
  show: (id) => calls.push(`show ${id}`),
  move: (id, to) => calls.push(`move ${id} ${to}`),
  resetAll: () => calls.push("resetAll"),
  split: (on) => calls.push(`split ${on}`),
  swap: () => calls.push("swap"),
  half: (at, id) => calls.push(`half ${at} ${id}`),
  fold: (c) => calls.push(`fold ${c}`),
  hideRail: (h) => calls.push(`rail ${h}`),
  resetRatio: () => calls.push("ratio"),
};
const select = (es: MenuEntry[], value: string) => {
  const e = byValue(es, value);
  if (e?.type !== "item") throw new Error(`no item ${value}`);
  e.onSelect();
};

describe("the menus (components/containers/viewMenus.tsx)", () => {
  beforeEach(() => void (calls.length = 0));
  const right = [view("details"), view("claude")];
  test("a right sidebar tab: its views · Split · Move to ▸ · Reset all · Minimize", () => {
    const es = viewTabMenu({ container: "right", views: right, view: view("details"), shown: ["details"], split: false, canSplit: true, moved: false }, A);
    expect(labels(es)).toEqual(["Details ✓", "Claude", "|", "Split (two views stacked)", "|", "Move to ▸", "Reset all view locations", "|", "Minimize the sidebar"]);
    expect((byValue(es, "reset-all") as { disabled?: boolean }).disabled).toBe(true);
    select(es, "show-claude");
    select(es, "split");
    select(es, "move-bottom");
    select(es, "fold");
    expect(calls).toEqual(["show claude", "split true", "move details bottom", "fold right"]);
  });
  test("Claude's tab in a split: Unsplit and Swap; a half's pick goes to that half", () => {
    const es = viewTabMenu({ container: "right", views: right, view: view("claude"), shown: ["claude", "details"], split: true, canSplit: true, moved: true, half: 0 }, A);
    expect(labels(es)).toEqual(["Details ✓", "Claude ✓", "|", "Unsplit", "Swap top and bottom", "|", "Move to ▸", "Reset all view locations", "|", "Minimize the sidebar"]);
    select(es, "show-details");
    select(es, "swap");
    expect(calls).toEqual(["half 0 details", "swap"]);
  });
  test("a view with only itself can't split (disabled, says why)", () => {
    const es = viewTabMenu({ container: "right", views: [view("claude")], view: view("claude"), shown: ["claude"], split: false, canSplit: false, moved: true }, A);
    const split = byValue(es, "split") as Extract<MenuEntry, { type: "item" }>;
    expect(split.disabled).toBe(true);
    expect(split.note).toContain("two views");
  });
  test("Move to ▸: the current container checked and off, Reset location only away from home", () => {
    const m = moveToEntries(view("search"), "right", A);
    expect(m.type).toBe("submenu");
    const es = m.type === "submenu" ? m.entries : [];
    expect(labels(es)).toEqual(["Left sidebar", "Right sidebar ✓", "Bottom panel", "|", "Reset location"]);
    select(es, "move-reset");
    expect(calls).toEqual(["move search left"]);
    const home = moveToEntries(view("search"), "left", A);
    expect(home.type === "submenu" && (byValue(home.entries, "move-reset") as { disabled?: boolean }).disabled).toBe(true);
    // an unmovable view: one disabled item with the reason
    const fixed = moveToEntries({ id: "tests", title: "Tests", home: "left", movable: false, note: "Tests is a workspace" }, "left", A);
    expect(fixed).toMatchObject({ type: "item", disabled: true, note: "Tests is a workspace" });
  });
  test("a left / bottom tab: its container's fold", () => {
    expect(labels(viewTabMenu({ container: "bottom", views: [view("details")], view: view("details"), shown: ["details"], split: false, canSplit: false, moved: true }, A)).at(-1)).toBe("Minimize the panel");
    expect(labels(viewTabMenu({ container: "left", views: [view("project")], view: view("project"), shown: ["project"], split: false, canSplit: false, moved: false }, A)).at(-1)).toBe("Hide the side panel");
  });
  test("a rail icon: show each view · Move to ▸ · Hide the icon rail", () => {
    const es = railMenu(view("claude"), right, A);
    expect(labels(es)).toEqual(["Show Details", "Show Claude", "|", "Move to ▸", "|", "Hide the icon rail"]);
    select(es, "show-details");
    select(es, "hide-rail");
    expect(calls).toEqual(["show details", "rail true"]);
  });
  test("the sash: swap · reset the heights · unsplit", () => {
    const es = sashMenu(A);
    expect(labels(es)).toEqual(["Swap top and bottom", "Reset the heights", "|", "Unsplit"]);
    select(es, "unsplit");
    select(es, "reset");
    expect(calls).toEqual(["split false", "ratio"]);
  });
});

describe("the actions (lib/viewContainers.ts)", () => {
  const reset = () => {
    useViewLayout.setState({ layout: EMPTY_LAYOUT, dragging: undefined });
    useAgent.setState({ open: false });
    useExplorer.setState({ detailsOpen: true, treeOpen: true, treeView: "project", pluginSpace: null });
    usePanel.setState({ open: false, tab: "problems" });
  };
  beforeEach(reset);
  afterAll(reset);
  test("moving Details to the bottom panel shows it there, as a tab of its own", () => {
    moveViewTo("details", "bottom");
    expect(whereIs("details")).toBe("bottom");
    expect(usePanel.getState()).toMatchObject({ open: true, tab: panelTabOf("details") });
    expect(isViewShown("details")).toBe(true);
    // the right sidebar shows what's left: Claude
    expect(rightContent()).toEqual({ view: "claude" });
    resetAllLocations();
    expect(whereIs("details")).toBe("right");
    expect(usePanel.getState().open).toBe(false);
  });
  test("moving the Explorer to the right sidebar: the left shows the next view, the keys find it there", () => {
    moveViewTo("project", "right");
    expect(useExplorer.getState().treeView).toBe("search");
    expect(rightContent()).toEqual({ view: "project" });
    revealView("details");
    expect(rightContent()).toEqual({ view: "details" });
    revealView("project");
    expect(isViewShown("project")).toBe(true);
  });
  test("Claude moved left: ⌃⌘I shows it there and hides it again", () => {
    moveViewTo("claude", "left");
    useAgent.setState({ open: false });
    useExplorer.getState().setTreeView("project");
    toggleClaude();
    expect(useAgent.getState().open).toBe(true);
    expect(useExplorer.getState().treeView).toBe("claude");
    expect(agentHooks.shown()).toBe(true);
    toggleClaude();
    expect(useExplorer.getState().treeOpen).toBe(false);
    expect(useAgent.getState().open).toBe(false);
  });
  test("split: both shown; closing Claude ends the split with Details", () => {
    setSplit(true);
    expect(isSplit()).toBe(true);
    expect(rightContent()).toEqual({ split: ["claude", "details"] });
    expect(isViewShown("claude") && isViewShown("details")).toBe(true);
    useAgent.getState().setOpen(true);
    useAgent.getState().setOpen(false);
    expect(isSplit()).toBe(false);
    expect(rightContent()).toEqual({ view: "details" });
  });
  test("the split with only one view in the sidebar falls back to it", () => {
    setSplit(true);
    moveViewTo("claude", "bottom");
    expect(isSplit()).toBe(false);
    expect(rightContent()).toEqual({ view: "details" });
  });
  test("Claude in the split without having been opened (a start with the split kept): ⌃⌘I puts it away", () => {
    setSplit(true);
    useAgent.setState({ open: false });
    useViewLayout.setState({ layout: { ...EMPTY_LAYOUT, split: true } });
    expect(isViewShown("claude")).toBe(true);
    toggleClaude();
    expect(isSplit()).toBe(false);
    expect(rightContent()).toEqual({ view: "details" });
  });
});

describe("IDE-63 collapsing belongs to the panel, never to the view in it", () => {
  test("IDE-63 one collapse button for each panel, wherever a view is moved", () => {
    expect([barFolds("left"), barFolds("right"), barFolds("right", 0), barFolds("right", 1), barFolds("bottom")]).toEqual([true, true, true, false, false]);
  });
  test("IDE-63 no movable view draws a collapse or a close of its own", () => {
    const src = join(import.meta.dir, "../src/components");
    for (const f of ["DetailsPanel.tsx", "FolderDetails.tsx", "details/EmptyDetails.tsx", "explorer/SideViewBody.tsx", "plugins/PluginView.tsx", "agent/AgentPanel.tsx"]) {
      const code = readFileSync(join(src, f), "utf8");
      expect([f, code.includes("<ViewBar"), /<PanelBar|foldContainer|IconDetailsClose|IconPanelClose|setDetailsOpen|setTreeOpen|hidePanel|label="(Close|Minimize|Hide the side)/.exec(code)?.[0]]).toEqual([f, true, undefined]);
    }
  });
  test("IDE-63 a view's menu collapses the panel it's in, and closes nothing", () => {
    const right = [view("details"), view("claude")];
    for (const container of ["left", "right", "bottom"] as const) {
      const es = viewTabMenu({ container, views: right, view: view("claude"), shown: ["claude"], split: false, canSplit: true, moved: true }, A);
      calls.length = 0;
      select(es, "fold");
      expect(calls).toEqual([`fold ${container}`]);
      expect(labels(es).filter((l) => l.startsWith("Close"))).toEqual([]);
    }
  });
});

describe("R2: Back to the previous file shows its details again", () => {
  const node = (id: string): GraphNode => ({ id, kind: "component", name: id.split("#")[1] ?? id, filePath: id.split("#")[0], exported: true, loc: { line: 1, col: 1 } }) as unknown as GraphNode;
  const ids = ["src/a.tsx#A", "src/b.tsx#B"];
  const snap = { schemaVersion: 3, createdAt: "2026-12-21T00:00:00.000Z", rootDir: "/work/r2", framework: "react", stats: { files: 2, durationMs: 1, phases: {}, cacheHits: 0, types: false }, nodes: Object.fromEntries(ids.map((id) => [id, node(id)])), edges: [] } as unknown as Snapshot;
  const shown = () => useExplorer.getState().inspectedId ?? useExplorer.getState().selectedId;
  const tick = () => new Promise((r) => setTimeout(r, 0));
  test("a jump from the details (show B, open b.tsx in one go), then Back and Forward", async () => {
    useExplorer.setState({ snapshot: snap, inspectedId: undefined, selectedId: undefined });
    useCodeEditor.setState({ root: "/work/r2", tabs: [], active: undefined, past: [], future: [], caret: {} });
    openCode({ file: "src/a.tsx", line: 1 });
    useExplorer.getState().inspect("src/a.tsx#A");
    await tick();
    // a relation chip in the details: B's details, then its file (the same click)
    useExplorer.getState().inspect("src/b.tsx#B");
    openCode({ file: "src/b.tsx", line: 1 });
    await tick();
    expect(useCodeEditor.getState().past.at(-1)).toMatchObject({ file: "src/a.tsx", shown: "src/a.tsx#A" });
    codeBack();
    expect(useCodeEditor.getState().active).toBe("src/a.tsx");
    expect(shown()).toBe("src/a.tsx#A");
    await tick();
    codeForward();
    expect(useCodeEditor.getState().active).toBe("src/b.tsx");
    expect(shown()).toBe("src/b.tsx#B");
    // a step's element gone from the project: the details stay as they are
    useCodeEditor.setState({ past: [{ file: "src/a.tsx", line: 1, shown: "src/gone.tsx#G" }] });
    codeBack();
    expect(shown()).toBe("src/b.tsx#B");
    // the caret never keeps a step's element
    expect(useCodeEditor.getState().caret["src/a.tsx"]?.shown).toBeUndefined();
  });
});

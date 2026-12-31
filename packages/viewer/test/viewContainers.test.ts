import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import type { MenuEntry } from "@pervidere/design-system";
import type { GraphNode, Snapshot } from "@pervidere/schema";
import { ACTION_ICONS, arrange, putBeside, railDropAt, type RailSpot, SPACE_VIEWS, railGroups, BUILTIN_VIEWS, containerOf, DEFAULT_RATIO, EMPTY_LAYOUT, isLow, lowShownIn, lowViews, markOf, moveView, barFolds, normalizeLayout, placeOf, ratioAt, resetLocations, rightShown, topViews, type ViewInfo, viewsIn } from "../src/lib/viewLayout.ts";
import { dropOnRail, isSplit, isViewShown, leftTop, lowShownOf, moveViewTo, railGroupsOf, railOf, resetViewLocation, spaceList, panelTabOf, placeOfView, resetAllLocations, revealView, rightContent, useViewLayout, whereIs } from "../src/lib/viewContainers.ts";
import { pickSideView } from "../src/lib/sideViews.ts";
import { iconMenu, moveToEntries, railMenu, sashMenu, type ViewMenuActions, viewTabMenu } from "../src/components/containers/viewMenus.tsx";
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
    const n = normalizeLayout({ at: { search: "right", x: "sideways", details: 3 }, low: ["search", 4, "search"], lowShown: { right: "search", left: 7 }, ratio: 4, leftRatio: "x", railHidden: "yes" });
    expect(n).toEqual({ at: { search: "right" }, low: ["search"], lowShown: { right: "search" }, ratio: 0.85, leftRatio: DEFAULT_RATIO, railHidden: false, order: {} });
    expect(normalizeLayout({ order: { left: ["git", 3, "git", "search"], right: "x" } }).order).toEqual({ left: ["git", "search"] });
    expect(normalizeLayout({ ratio: Number.NaN }).ratio).toBe(DEFAULT_RATIO);
  });
  test("IDE-110 a layout from before the places: the split's lower view lives in right bottom", () => {
    const old = normalizeLayout({ at: {}, split: true, pair: ["plugin:linear/issues", "details"], ratio: 0.4 });
    expect([old.low, old.lowShown, old.right, old.ratio]).toEqual([["details"], { right: "details" }, "plugin:linear/issues", 0.4]);
    expect(normalizeLayout({ split: true }).low).toEqual(["details"]);
    expect(normalizeLayout({ split: false, pair: ["claude", "details"] }).low).toEqual([]);
  });
  test("IDE-110 a view lives in one of five places; the bottom place of a side panel is its own", () => {
    const l = moveView(EMPTY_LAYOUT, view("search"), "left-low");
    expect([placeOf(l, view("search")), containerOf(l, view("search")), isLow(l, view("search")), l.at]).toEqual(["left-low", "left", true, {}]);
    expect(topViews(l, VIEWS, "left").map((v) => v.id)).toEqual(["project", "diff"]);
    expect(lowViews(l, VIEWS, "left").map((v) => v.id)).toEqual(["search"]);
    const r = moveView(l, view("search"), "right-low");
    expect([placeOf(r, view("search")), r.at, r.lowShown]).toEqual(["right-low", { search: "right" }, { right: "search" }]);
    // back on top of its home: no exception is left
    const home = moveView(r, view("search"), "left");
    expect([home.at, home.low, home.lowShown]).toEqual([{}, [], {}]);
    // the bottom panel has no bottom place of its own
    expect(placeOf({ ...EMPTY_LAYOUT, at: { search: "bottom" }, low: ["search"] }, view("search"))).toBe("bottom");
    expect(resetLocations(r)).toMatchObject({ at: {}, low: [], lowShown: {} });
  });
  test("IDE-110 a bottom place shows one view: the last shown there, else the first; none lives there: nothing", () => {
    expect(lowShownIn(EMPTY_LAYOUT, VIEWS, "left")).toBeUndefined();
    const two = moveView(moveView(EMPTY_LAYOUT, view("search"), "left-low"), view("diff"), "left-low");
    expect(lowShownIn(two, VIEWS, "left")).toBe("diff");
    expect(lowShownIn({ ...two, lowShown: { left: "search" } }, VIEWS, "left")).toBe("search");
    expect(lowShownIn({ ...two, lowShown: { left: "gone" } }, VIEWS, "left")).toBe("search");
    expect(lowShownIn(two, VIEWS, "right")).toBeUndefined();
  });
  test("IDE-112 the rail's marks: one view shown is whole, of two the top has the upper half and the bottom the lower", () => {
    expect([markOf("a", "a", undefined), markOf("b", "a", undefined)]).toEqual(["full", undefined]);
    expect([markOf("a", "a", "b"), markOf("b", "a", "b"), markOf("c", "a", "b")]).toEqual(["top", "bottom", undefined]);
    // nothing on top: the bottom place's view has the whole height
    expect(markOf("b", undefined, "b")).toBe("full");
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
  fold: (c) => calls.push(`fold ${c}`),
  hideRail: (h) => calls.push(`rail ${h}`),
  resetRatio: (side) => calls.push(`ratio ${side}`),
  foot: (id) => calls.push(`foot ${id}`),
  beside: (id, side, beside, after, low) => calls.push(`${id} ${after ? "after" : "before"} ${beside} ${side}${low ? "-low" : ""}`),
};
const select = (es: MenuEntry[], value: string) => {
  const e = byValue(es, value);
  if (e?.type !== "item") throw new Error(`no item ${value}`);
  e.onSelect();
};

test("IDE-114 a rail's icons are in two groups: the views of the top place, then the views of the bottom place, each in the rail's order", () => {
  const rail: ViewInfo[] = ["project", "search", "diff", "panel:project/my-day"].map((id) => ({ id, title: id, home: "left", movable: true }));
  expect(railGroups(EMPTY_LAYOUT, rail)).toEqual({ top: rail, low: [], foot: [] });
  const g = railGroups({ ...EMPTY_LAYOUT, low: ["panel:project/my-day", "search"] }, rail);
  expect(g.top.map((v) => v.id)).toEqual(["project", "diff"]);
  expect(g.low.map((v) => v.id)).toEqual(["search", "panel:project/my-day"]);
  // both rails draw the groups with a line between them, and only while something lives below
  const bar = readFileSync(new URL("../src/components/ActivityBar.tsx", import.meta.url), "utf8");
  const right = readFileSync(new URL("../src/components/containers/RightSidebar.tsx", import.meta.url), "utf8");
  expect(bar).toMatch(/g\.low\.length > 0 && <Box[^>]*data-rail-divider/);
  expect(right).toMatch(/groups\.low\.length > 0 && <div[^>]*data-rail-divider/);
});
test("IDE-112 of two views shown, the half a view doesn't own is dimmed, not empty", () => {
  const css = readFileSync(new URL("../src/components/containers/containers.css", import.meta.url), "utf8");
  for (const sel of ['.pv-hexmark[data-mark="top"]', '.pv-hexmark[data-mark="bottom"]', '.pv-rail__item[data-mark="top"] .pv-rail__btn', '.pv-rail__item[data-mark="bottom"] .pv-rail__btn']) {
    const rule = css.slice(css.indexOf(`${sel} {`), css.indexOf("}", css.indexOf(`${sel} {`)));
    expect(rule).toContain("var(--chakra-colors-filled-solid) 50%");
    expect(rule).toContain("color-mix(in srgb, var(--chakra-colors-filled-solid) 32%, transparent) 50%");
  }
});

describe("the menus (components/containers/viewMenus.tsx)", () => {
  beforeEach(() => void (calls.length = 0));
  const right = [view("details"), view("claude")];
  test("a right sidebar view's title: its views · Move to ▸ · Reset all · Minimize", () => {
    const es = viewTabMenu({ container: "right", views: right, view: view("details"), place: "right", shown: ["details"], moved: false }, A);
    expect(labels(es)).toEqual(["Details ✓", "Claude", "|", "Move to ▸", "Reset all view locations", "|", "Minimize the sidebar"]);
    expect((byValue(es, "reset-all") as { disabled?: boolean }).disabled).toBe(true);
    select(es, "show-claude");
    select(es, "move-right-low");
    select(es, "move-bottom");
    select(es, "fold");
    expect(calls).toEqual(["show claude", "move details right-low", "move details bottom", "fold right"]);
  });
  test("a panel that shows two views: both ticked, and nothing splits or swaps (a view is moved)", () => {
    const es = viewTabMenu({ container: "right", views: right, view: view("claude"), place: "right-low", shown: ["claude", "details"], moved: true }, A);
    expect(labels(es)).toEqual(["Details ✓", "Claude ✓", "|", "Move to ▸", "Reset all view locations", "|", "Minimize the sidebar"]);
    select(es, "show-details");
    expect(calls).toEqual(["show details"]);
  });
  test("IDE-110 Move to ▸: the five places, the current one ticked and off, Reset location only away from home", () => {
    const m = moveToEntries(view("search"), "right-low", A);
    expect(m.type).toBe("submenu");
    const es = m.type === "submenu" ? m.entries : [];
    expect(labels(es)).toEqual(["Left top", "Left bottom", "Right top", "Right bottom ✓", "Bottom panel", "|", "Reset location"]);
    select(es, "move-left-low");
    select(es, "move-reset");
    expect(calls).toEqual(["move search left-low", "move search left"]);
    const home = moveToEntries(view("search"), "left", A);
    expect(home.type === "submenu" && (byValue(home.entries, "move-reset") as { disabled?: boolean }).disabled).toBe(true);
    // an unmovable view: one disabled item with the reason
    const fixed = moveToEntries({ id: "tests", title: "Tests", home: "left", movable: false, note: "Tests is a workspace" }, "left", A);
    expect(fixed).toMatchObject({ type: "item", disabled: true, note: "Tests is a workspace" });
  });
  test("a left / bottom tab: its container's fold", () => {
    expect(labels(viewTabMenu({ container: "bottom", views: [view("details")], view: view("details"), place: "bottom", shown: ["details"], moved: true }, A)).at(-1)).toBe("Minimize the panel");
    expect(labels(viewTabMenu({ container: "left", views: [view("project")], view: view("project"), place: "left", shown: ["project"], moved: false }, A)).at(-1)).toBe("Hide the side panel");
  });
  test("a rail icon: show each view · Move to ▸ · Hide the icon rail", () => {
    const es = railMenu(view("claude"), right, A);
    expect(labels(es)).toEqual(["Show Details", "Show Claude", "|", "Move to ▸", "|", "Hide the icon rail"]);
    select(es, "show-details");
    select(es, "hide-rail");
    expect(calls).toEqual(["show details", "rail true"]);
  });
  test("IDE-113 the right panel's title has the tabs' menu, and brings a hidden rail back", () => {
    const st = { container: "right" as const, views: right, view: view("details"), place: "right" as const, shown: ["details"], moved: false };
    expect(labels(viewTabMenu(st, A))).not.toContain("Show the icon rail");
    const es = viewTabMenu({ ...st, railHidden: true }, A);
    expect(labels(es)).toEqual(["Details ✓", "Claude", "|", "Move to ▸", "Reset all view locations", "|", "Show the icon rail", "Minimize the sidebar"]);
    select(es, "show-rail");
    expect(calls).toEqual(["rail false"]);
    // the left panel's title never offers it: its rail is the activity bar
    expect(labels(viewTabMenu({ container: "left", views: [view("project")], view: view("project"), place: "left", shown: ["project"], moved: false, railHidden: true }, A))).not.toContain("Show the icon rail");
  });
  test("the sash: reset the heights · the bottom view back on top", () => {
    resetAllLocations();
    expect(labels(sashMenu("left", A))).toEqual(["Reset the heights"]);
    moveViewTo("search", "left-low");
    const es = sashMenu("left", A);
    expect(labels(es)).toEqual(["Reset the heights", "|", "Move Search to left top"]);
    select(es, "move-up");
    select(es, "reset");
    expect(calls).toEqual(["move search left", "ratio left"]);
    resetAllLocations();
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
  test("IDE-110 a view moved to right bottom: the sidebar shows two; moved away again, one", () => {
    expect([isSplit("right"), rightContent()]).toEqual([false, { view: "details" }]);
    moveViewTo("claude", "right-low");
    expect([isSplit("right"), rightContent(), placeOfView("claude")]).toEqual([true, { split: ["details", "claude"] }, "right-low"]);
    expect(isViewShown("claude") && isViewShown("details")).toBe(true);
    moveViewTo("claude", "bottom");
    expect([isSplit("right"), rightContent()]).toEqual([false, { view: "details" }]);
  });
  test("IDE-110 nothing on top: the bottom place's view has the whole height", () => {
    moveViewTo("details", "right-low");
    moveViewTo("claude", "left");
    expect([isSplit("right"), rightContent()]).toEqual([false, { view: "details" }]);
  });
  test("IDE-111 a view opens in the place it lives in: the left's top changes, its bottom stays", () => {
    const ex = useExplorer.getState();
    ex.setTreeView("project");
    moveViewTo("search", "left-low");
    expect([useExplorer.getState().treeView, lowShownOf("left"), isSplit("left")]).toEqual(["project", "search", true]);
    revealView("diff");
    expect([useExplorer.getState().treeView, lowShownOf("left")]).toEqual(["diff", "search"]);
    expect(isViewShown("diff") && isViewShown("search")).toBe(true);
    // whatever picks the bottom view as the side view shows it below, never on top
    useExplorer.getState().setTreeView("search");
    expect([useExplorer.getState().treeView, lowShownOf("left")]).toEqual(["diff", "search"]);
    // a second view there: one at a time, the one opened last
    moveViewTo("project", "left-low");
    expect(lowShownOf("left")).toBe("project");
    revealView("search");
    expect([lowShownOf("left"), isViewShown("project")]).toEqual(["search", false]);
    // folded, opening the bottom view unfolds the panel as it was
    useExplorer.getState().setTreeOpen(false);
    revealView("project");
    expect([useExplorer.getState().treeOpen, useExplorer.getState().treeView, lowShownOf("left")]).toEqual([true, "diff", "project"]);
    // the top view moved below: the next one of the top place takes its room
    moveViewTo("diff", "left-low");
    expect(useExplorer.getState().treeView).not.toBe("diff");
    resetAllLocations();
    expect([isSplit("left"), lowShownOf("left")]).toEqual([false, undefined]);
  });
  test("Claude in right bottom: ⌃⌘I puts it away by folding the sidebar, and brings both views back", () => {
    moveViewTo("claude", "right-low");
    expect(isViewShown("claude")).toBe(true);
    toggleClaude();
    expect([isViewShown("claude"), isViewShown("details")]).toEqual([false, false]);
    toggleClaude();
    expect(rightContent()).toEqual({ split: ["details", "claude"] });
    expect(isViewShown("claude") && isViewShown("details")).toBe(true);
  });
});

describe("any icon on any rail, in any order", () => {
  const reset = () => {
    useViewLayout.setState({ layout: EMPTY_LAYOUT, dragging: undefined, covered: undefined });
    useAgent.setState({ open: false });
    useExplorer.setState({ detailsOpen: true, treeOpen: true, treeView: "project", pluginSpace: null });
    usePanel.setState({ open: false, tab: "problems" });
  };
  beforeEach(reset);
  afterAll(reset);
  const ids = (side: "left" | "right") => {
    const g = railGroupsOf(side);
    return [g.top, g.low, g.foot].map((x) => x.map((v) => v.id).join(" ")).join(" | ");
  };
  const ex = () => useExplorer.getState();

  test("IDE-200 the usual rails: every icon is there, Scripts and Settings at the foot", () => {
    expect(ids("left")).toBe("projects project search diff overview git tests contracts flows |  | scripts settings");
    expect(ids("right")).toBe("details claude |  | ");
  });
  test("IDE-200 every icon can live in each side panel place; only a view of the side panels goes to the bottom panel too", () => {
    for (const v of railOf("left").filter((x) => x.id !== "scripts")) for (const p of ["left-low", "right", "right-low", "left"] as const) {
      moveViewTo(v.id, p);
      expect([v.id, placeOfView(v.id)]).toEqual([v.id, p]);
    }
    reset();
    moveViewTo("tests", "bottom");
    expect(placeOfView("tests")).toBe("left");
    moveViewTo("projects", "bottom");
    expect(placeOfView("projects")).toBe("bottom");
  });
  test("IDE-200 moving a full view's icon opens nothing; its list opens in the icon's place, and the full view is still full", () => {
    moveViewTo("tests", "left-low");
    expect([ex().pluginSpace, isSplit("left"), ids("left")]).toEqual([null, false, "projects project search diff overview git contracts flows | tests | scripts settings"]);
    ex().enterPluginSpace("tests");
    expect([ex().pluginSpace?.view, leftTop(), lowShownOf("left")]).toEqual(["tests", "project", "tests"]);
    ex().leavePluginSpace();
    expect([leftTop(), lowShownOf("left"), isSplit("left")]).toEqual(["project", undefined, false]);
    // from the right rail, with the sidebar folded: opened for the list, folded again after it
    moveViewTo("tests", "right");
    ex().setDetailsOpen(false);
    ex().enterPluginSpace("tests");
    expect([rightContent(), ex().detailsOpen, leftTop()]).toEqual([{ view: "tests" }, true, "project"]);
    ex().leavePluginSpace();
    expect(ex().detailsOpen).toBe(false);
  });
  test("IDE-200 a full view on screen takes its list along when its icon moves", () => {
    ex().enterPluginSpace("contracts");
    expect([leftTop(), ex().treeView]).toEqual(["contracts", "contracts"]);
    moveViewTo("contracts", "left-low");
    expect([ex().pluginSpace?.view, leftTop(), lowShownOf("left")]).toEqual(["contracts", "project", "contracts"]);
    resetAllLocations();
    expect([ex().pluginSpace?.view, leftTop(), lowShownOf("left")]).toEqual(["contracts", "contracts", undefined]);
  });
  test("IDE-200 Git has no list: wherever its icon is, it takes the left panel's room as before", () => {
    moveViewTo("git", "right-low");
    ex().enterPluginSpace("git");
    expect([ex().treeView, spaceList(), rightContent()]).toEqual(["git", undefined, undefined]);
  });
  test("IDE-200 the assistant opened over a full view's list: the full view stays, and the list comes back", () => {
    moveViewTo("tests", "right");
    ex().enterPluginSpace("tests");
    toggleClaude();
    expect([isViewShown("claude"), ex().pluginSpace?.view]).toEqual([true, "tests"]);
    toggleClaude();
    expect([rightContent(), ex().pluginSpace?.view]).toEqual([{ view: "tests" }, "tests"]);
    // or with its own icon, which leaves the full view only once the list is there
    toggleClaude();
    // (leaving a full view puts the keys back in the editor on the next frame)
    const had = globalThis.requestAnimationFrame;
    globalThis.requestAnimationFrame = () => 0;
    pickSideView("tests", true);
    expect([rightContent(), ex().pluginSpace?.view]).toEqual([{ view: "tests" }, "tests"]);
    pickSideView("tests", true);
    globalThis.requestAnimationFrame = had;
    expect(ex().pluginSpace).toBeNull();
  });
  test("IDE-200 everything moved away: the left panel shows nothing of its own", () => {
    for (const id of ["project", "search", "diff", "projects"]) moveViewTo(id, "right");
    expect([leftTop(), lowShownOf("left")]).toEqual([undefined, undefined]);
  });
  test("IDE-201 an icon dropped beside another goes there and into its place; the order is kept, and reset with the places", () => {
    dropOnRail("git", "left", { low: false, beside: "projects", after: true, y: 0 });
    expect(ids("left")).toBe("projects git project search diff overview tests contracts flows |  | scripts settings");
    dropOnRail("settings", "left", { low: false, beside: "projects", after: false, y: 0 });
    expect(ids("left")).toBe("settings projects git project search diff overview tests contracts flows |  | scripts");
    dropOnRail("tests", "right", { low: false, beside: "details", after: false, y: 0 });
    expect(ids("right")).toBe("tests details claude |  | ");
    dropOnRail("settings", "left", { low: false, foot: true, beside: "scripts", after: false, y: 0 });
    expect(ids("left")).toBe("projects git project search diff overview contracts flows |  | settings scripts");
    // a view is never put at the foot
    dropOnRail("search", "left", { low: false, foot: true, beside: "scripts", after: false, y: 0 });
    expect(ids("left")).toContain("project search diff");
    resetViewLocation("scripts");
    resetAllLocations();
    expect(ids("left")).toBe("projects project search diff overview git tests contracts flows |  | scripts settings");
  });
  test("IDE-201 an order doesn't lose an icon that isn't there now, and a new one follows its usual neighbour", () => {
    expect(arrange(["a", "b", "c"], undefined)).toEqual(["a", "b", "c"]);
    expect(arrange(["a", "b", "new", "c"], ["c", "gone", "b", "a"])).toEqual(["c", "gone", "b", "new", "a"]);
    expect(arrange(["new", "a"], ["a"])).toEqual(["new", "a"]);
    expect([putBeside(["a", "b", "c"], "c", "a", false), putBeside(["a", "b", "c"], "a", "b", true), putBeside(["a"], "a", "a", true)]).toEqual([["c", "a", "b"], ["b", "a", "c"], ["a"]]);
  });
  test("IDE-201 where a drop on a rail goes: beside the icon under the pointer, else the end of a place", () => {
    const rail = { top: 0, bottom: 800 };
    const top: RailSpot[] = [{ id: "a", group: "top", top: 0, bottom: 36 }, { id: "b", group: "top", top: 40, bottom: 76 }];
    const foot: RailSpot = { id: "settings", group: "foot", top: 760, bottom: 796 };
    const spots = [...top, foot];
    expect(railDropAt(45, spots, rail, false)).toEqual({ low: false, beside: "b", after: false, y: 40 });
    expect(railDropAt(70, spots, rail, false)).toEqual({ low: false, beside: "b", after: true, y: 76 });
    expect(railDropAt(200, spots, rail, false)).toEqual({ low: false, beside: "b", after: true, y: 76 });
    // the rail's lower half: the bottom place, though nothing lives there yet
    expect(railDropAt(600, spots, rail, false)).toEqual({ low: true, y: 600 });
    expect(railDropAt(780, spots, rail, false)).toEqual({ low: true, y: 780 });
    expect(railDropAt(765, spots, rail, true)).toEqual({ low: false, foot: true, beside: "settings", after: false, y: 760 });
    expect(railDropAt(300, [...top, { id: "c", group: "low", top: 90, bottom: 126 }, foot], rail, false)).toEqual({ low: true, beside: "c", after: true, y: 126 });
  });
  test("IDE-200 a full view's and an action's icon menu: open or close · Move to ▸ without the bottom panel · its order", () => {
    calls.length = 0;
    const git = SPACE_VIEWS.find((v) => v.id === "git")!;
    const spot = { side: "left" as const, low: false, foot: false, before: "diff" };
    const es = iconMenu({ view: git, label: "Git", on: false, run: () => calls.push("run"), place: "left", spot, moved: false }, A);
    expect(labels(es)).toEqual(["Open Git", "|", "Move to ▸", "Move icon up", "Move icon down", "Reset all view locations"]);
    const move = byValue(es, "move");
    expect(move?.type === "submenu" && labels(move.entries)).toEqual(["Left top ✓", "Left bottom", "Right top", "Right bottom", "|", "Reset location"]);
    expect((byValue(es, "icon-down") as { disabled?: boolean }).disabled).toBe(true);
    select(es, "run");
    select(es, "icon-up");
    const settings = ACTION_ICONS.find((v) => v.id === "settings")!;
    const at = iconMenu({ view: settings, label: "Settings", on: true, run: () => {}, place: "right", spot: { ...spot, side: "right" }, moved: true }, A);
    expect(labels(at)[0]).toBe("Close Settings");
    select(at, "move-reset");
    expect(calls).toEqual(["run", "git before diff left", "foot settings"]);
    // a rail that holds such an icon can't be hidden
    expect((byValue(railMenu(view("claude"), [view("claude")], A, undefined, true), "hide-rail") as { disabled?: boolean }).disabled).toBe(true);
  });
});

describe("IDE-63 collapsing belongs to the panel, never to the view in it", () => {
  test("IDE-63 one collapse button for each panel, wherever a view is moved", () => {
    expect([barFolds("left"), barFolds("left", 0), barFolds("left", 1), barFolds("right"), barFolds("right", 0), barFolds("right", 1), barFolds("bottom")]).toEqual([true, true, false, true, true, false, false]);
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
      const es = viewTabMenu({ container, views: right, view: view("claude"), place: container, shown: ["claude"], moved: true }, A);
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

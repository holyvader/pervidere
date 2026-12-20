import { beforeEach, describe, expect, test } from "bun:test";
import { clampPanelWidth, effectiveView, migrateViews, PANEL_MAX, PANEL_MIN, readGroupViews, readPanels } from "../src/lib/viewModel.ts";
import { diagramShown, previewShown, showCode, useExplorer } from "../src/store.ts";

// the editor area's model: file views per group, the Diagram and Live preview as right panels
describe("old view settings read as the new model", () => {
  test("a file view stays the group's view, no panel", () => {
    expect(migrateViews({ viewMode: "tree" })).toEqual({ groupViews: { left: "tree", right: "tree" }, panels: { diagram: false, preview: false } });
    expect(migrateViews({ viewMode: "code" }).groupViews.left).toBe("code");
    // the render stack (until 0.1.41) became the call tree
    expect(migrateViews({ viewMode: "stack" }).groupViews.left).toBe("calls");
  });
  test("the diagram as the main view becomes its panel, the group shows Code", () => {
    expect(migrateViews({ viewMode: "diagram" })).toEqual({ groupViews: { left: "code", right: "code" }, panels: { diagram: true, preview: false } });
  });
  test("nothing stored (the diagram was the default) opens the diagram panel", () => {
    expect(migrateViews({}).panels).toEqual({ diagram: true, preview: false });
  });
  test("the live preview, main or beside, becomes its panel", () => {
    expect(migrateViews({ viewMode: "preview" }).panels).toEqual({ diagram: false, preview: true });
    expect(migrateViews({ viewMode: "code", beside: "preview" })).toEqual({ groupViews: { left: "code", right: "code" }, panels: { diagram: false, preview: true } });
    expect(migrateViews({ viewMode: "preview", beside: "code" }).groupViews.left).toBe("code");
  });
});

describe("stored values are checked", () => {
  test("group views fall back per side", () => {
    expect(readGroupViews({ left: "calls", right: "diagram" }, { left: "code", right: "tree" })).toEqual({ left: "calls", right: "tree" });
    expect(readGroupViews("junk", { left: "code", right: "code" })).toEqual({ left: "code", right: "code" });
  });
  test("panels fall back per panel", () => {
    expect(readPanels({ diagram: true }, { diagram: false, preview: true })).toEqual({ diagram: true, preview: true });
    expect(readPanels(null, { diagram: false, preview: false })).toEqual({ diagram: false, preview: false });
  });
  test("the dock's width stays within its bounds", () => {
    expect(clampPanelWidth(10)).toBe(PANEL_MIN);
    expect(clampPanelWidth(99999)).toBe(PANEL_MAX);
    expect(clampPanelWidth(Number.NaN)).toBe(440);
  });
});

describe("a file without the remembered view shows Code", () => {
  test("the remembered view when the file has it", () => {
    expect(effectiveView("tree", { tree: true, calls: true })).toBe("tree");
    expect(effectiveView("calls", { tree: false, calls: true })).toBe("calls");
  });
  test("Code when it hasn't (a util has no render tree, CSS neither tree)", () => {
    expect(effectiveView("tree", { tree: false, calls: true })).toBe("code");
    expect(effectiveView("calls", { tree: false, calls: false })).toBe("code");
    expect(effectiveView("tree", undefined)).toBe("code");
  });
});

describe("the store keeps the model", () => {
  beforeEach(() => {
    useExplorer.getState().setPanel("diagram", false);
    useExplorer.getState().setPanel("preview", false);
    useExplorer.getState().setFileView("code");
  });
  test("a file view picked is the group's remembered view", () => {
    useExplorer.getState().setFileView("calls");
    expect(useExplorer.getState().groupViews.left).toBe("calls");
    expect(useExplorer.getState().viewMode).toBe("calls");
    expect(useExplorer.getState().panels).toEqual({ diagram: false, preview: false });
  });
  test("a panel opened and closed", () => {
    useExplorer.getState().setFileView("tree");
    useExplorer.getState().setPanel("diagram", true);
    expect(diagramShown(useExplorer.getState())).toBe(true);
    expect(useExplorer.getState().panels.diagram).toBe(true);
    useExplorer.getState().setPanel("diagram", false);
    expect(useExplorer.getState().viewMode).toBe("tree");
    expect(useExplorer.getState().panels.diagram).toBe(false);
  });
  test("the live preview opened from Code sits beside it (its panel)", () => {
    useExplorer.getState().setFileView("code");
    useExplorer.getState().setPanel("preview");
    expect(useExplorer.getState().viewMode).toBe("code");
    expect(previewShown(useExplorer.getState())).toBe(true);
    expect(useExplorer.getState().panels).toEqual({ diagram: false, preview: true });
  });
  test("showCode puts Code on screen once", () => {
    showCode();
    expect(useExplorer.getState().viewMode).toBe("code");
    expect(useExplorer.getState().groupViews.left).toBe("code");
  });
  test("the dock's width is clamped", () => {
    useExplorer.getState().setPanelWidth(5);
    expect(useExplorer.getState().panelWidth).toBe(PANEL_MIN);
  });
});

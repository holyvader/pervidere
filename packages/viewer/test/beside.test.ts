import { beforeEach, describe, expect, test } from "bun:test";
import { diagramShown, useExplorer } from "../src/store.ts";

// the Diagram and the Live preview are panels on the right (design: per-file views and side panels):
// asked for as views (the old main views, "to the side"), their panel opens; the editor stays
describe("the right panels", () => {
  beforeEach(() => {
    const st = useExplorer.getState();
    st.setPanel("diagram", false);
    st.setPanel("preview", false);
    st.setFileView("code");
  });
  const state = () => [useExplorer.getState().viewMode, useExplorer.getState().panels.diagram, useExplorer.getState().panels.preview];

  test("the Diagram asked for as a view opens its panel; the editor keeps its view", () => {
    useExplorer.getState().setFileView("tree");
    useExplorer.getState().setViewMode("diagram");
    expect(state()).toEqual(["tree", true, false]);
    expect(diagramShown(useExplorer.getState())).toBe(true);
  });

  test("both panels open at once; toggling closes one", () => {
    useExplorer.getState().setPanel("diagram");
    useExplorer.getState().setPanel("preview");
    expect(state()).toEqual(["code", true, true]);
    useExplorer.getState().setPanel("diagram");
    expect(state()).toEqual(["code", false, true]);
  });

  test("the Live preview to the side is its panel", () => {
    useExplorer.getState().setBeside("preview");
    expect(state()).toEqual(["code", false, true]);
    expect(useExplorer.getState().beside).toBeUndefined();
  });

  test("the area worked in: a panel opened, then the editor again when it closes", () => {
    useExplorer.getState().setPanel("preview", true);
    expect(useExplorer.getState().area).toBe("preview");
    useExplorer.getState().setArea("editor");
    expect(useExplorer.getState().area).toBe("editor");
    useExplorer.getState().setArea("diagram");
    expect(useExplorer.getState().area).toBe("editor"); // (its panel is closed)
    useExplorer.getState().setPanel("diagram", true);
    useExplorer.getState().setPanel("diagram", false);
    expect(useExplorer.getState().area).toBe("editor");
  });

  test("Code to the side of the editor is its second group, not a view beside", () => {
    useExplorer.getState().setBeside("code");
    expect(useExplorer.getState().viewMode).toBe("code");
    expect(useExplorer.getState().beside).toBeUndefined();
  });
});

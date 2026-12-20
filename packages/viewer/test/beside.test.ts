import { beforeEach, describe, expect, test } from "bun:test";
import { useExplorer } from "../src/store.ts";

// two views side by side (store `beside`): Code or the live preview next to the main view
describe("a view beside the main one", () => {
  beforeEach(() => {
    useExplorer.getState().setBeside(undefined);
    useExplorer.getState().setViewMode("diagram");
  });
  const state = () => [useExplorer.getState().viewMode, useExplorer.getState().beside];

  test("opens next to the main view and closes", () => {
    useExplorer.getState().setBeside("code");
    expect(state()).toEqual(["diagram", "code"]);
    useExplorer.getState().setBeside(undefined);
    expect(state()).toEqual(["diagram", undefined]);
  });

  test("picking the view beside as the main one swaps the two", () => {
    useExplorer.getState().setViewMode("preview");
    useExplorer.getState().setBeside("code");
    useExplorer.getState().setViewMode("code");
    expect(state()).toEqual(["code", "preview"]);
  });

  test("a tree as the main view: Code beside it is the editor's second group (no view beside)", () => {
    useExplorer.getState().setViewMode("tree");
    useExplorer.getState().setBeside("code");
    useExplorer.getState().setViewMode("code");
    expect(state()).toEqual(["code", undefined]);
  });

  test("Code to the side of the editor is its second group, not a view beside", () => {
    useExplorer.getState().setViewMode("code");
    useExplorer.getState().setBeside("code");
    expect(state()).toEqual(["code", undefined]);
  });

  test("the live preview beside opened as the main view keeps Code beside it; a file view main clears Code beside", () => {
    useExplorer.getState().setBeside("code");
    useExplorer.getState().setViewMode("tree");
    expect(state()).toEqual(["tree", undefined]);
  });
});

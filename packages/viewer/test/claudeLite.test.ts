import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import "../src/lib/assistantWiring.ts";
import { agentHooks, useAgent } from "../src/lib/agent.ts";
import { setAssistants } from "../src/lib/assistants.ts";
import { openClassic, openLite, useLite } from "../src/lib/claudeLite.ts";
import { usePanel } from "../src/lib/panel.ts";
import { isViewShown, moveViewTo, revealView, useViewLayout } from "../src/lib/viewContainers.ts";
import { EMPTY_LAYOUT } from "../src/lib/viewLayout.ts";
import { useExplorer } from "../src/store.ts";

/* Dock mode against the view containers: wherever the assistant's panel is, Dock puts it away and the panel's own places bring it back. */

const reset = () => {
  useLite.setState({ on: false });
  setAssistants(["claude"]);
  useViewLayout.setState({ layout: EMPTY_LAYOUT, dragging: undefined });
  useAgent.setState({ open: true });
  useExplorer.setState({ detailsOpen: true, treeOpen: true, treeView: "project", pluginSpace: null });
  usePanel.setState({ open: false, tab: "problems" });
};
const now = () => ({ lite: useLite.getState().on, panel: isViewShown("claude") });
const LITE = { lite: true, panel: false };
const PANEL = { lite: false, panel: true };

beforeEach(reset);
afterAll(reset);

describe("IDE-62 the panel or dock mode, never both", () => {
  test("IDE-62 from its tab beside Details, and back", () => {
    openLite();
    expect(now()).toEqual(LITE);
    openClassic();
    expect(now()).toEqual(PANEL);
  });
  test("IDE-62 the only view left in the right sidebar", () => {
    moveViewTo("details", "bottom");
    openLite();
    expect(now()).toEqual(LITE);
    // the sidebar unfolded: the panel is there again, and Dock works again
    useExplorer.getState().setDetailsOpen(true);
    expect(now()).toEqual(PANEL);
    openLite();
    expect(now()).toEqual(LITE);
  });
  test("IDE-62 moved to the left sidebar or the bottom panel", () => {
    for (const to of ["left", "bottom"] as const) {
      reset();
      moveViewTo("claude", to);
      expect(now()).toEqual(PANEL);
      openLite();
      expect(now()).toEqual(LITE);
      revealView("claude");
      expect(now()).toEqual(PANEL);
    }
  });
  test("IDE-62 in the sidebar's bottom place: Dock takes the panel off the screen, showing it there brings it back", () => {
    moveViewTo("claude", "right-low");
    expect(now()).toEqual(PANEL);
    openLite();
    expect([now(), isViewShown("claude")]).toEqual([LITE, false]);
    revealView("claude");
    expect(now()).toEqual(PANEL);
    openLite();
    expect(now()).toEqual(LITE);
  });
  test("IDE-62 its tab opens the panel; Ask Claude goes to the message box", () => {
    openLite();
    useAgent.getState().setOpen(true);
    expect(now()).toEqual(LITE);
    revealView("claude");
    expect(now()).toEqual(PANEL);
  });
  test("IDE-62 a plugin's workspace with the Details away doesn't end dock mode", () => {
    openLite();
    useExplorer.setState({ detailsOpen: true });
    useExplorer.setState({ pluginSpace: { view: "tests" } as never });
    expect(now()).toEqual(LITE);
  });
});

describe("the assistant's panel", () => {
  test("Esc with nothing else in the sidebar folds it", () => {
    moveViewTo("details", "bottom");
    useAgent.setState({ open: true });
    agentHooks.hide();
    expect([isViewShown("claude"), useExplorer.getState().detailsOpen]).toEqual([false, false]);
  });
  test("the first assistant turned on shows on the right; all off, it's gone", () => {
    setAssistants([]);
    expect([useAgent.getState().open, isViewShown("claude")]).toEqual([false, false]);
    setAssistants(["codex"]);
    expect([useAgent.getState().open, isViewShown("claude")]).toEqual([true, true]);
  });
});

import { describe, expect, test } from "bun:test";
import { RECOVERY } from "../src/components/errors/recovery.ts";
import { hostChip, paneLayout } from "../src/components/gitlog/gitLogView.ts";
import { useCodeEditor } from "../src/lib/codeEditor.ts";
import { keyHint } from "../src/lib/keymap.ts";
import { hidePanel, isMaximized, showPanel, toggleGitPanel, usePanel } from "../src/lib/panel.ts";
import { useExplorer } from "../src/store.ts";
import type { GitRefs, GitTools } from "@rae/schema";

describe("the panel store with the Git tab (A13, D4)", () => {
  test("the first Git open of a session is maximized; later opens keep the choice; another tab restores", () => {
    usePanel.setState({ open: false, tab: "problems", maximized: false, gitOpened: false });
    showPanel("git");
    expect(usePanel.getState()).toMatchObject({ open: true, tab: "git", maximized: true, gitOpened: true });
    expect(isMaximized()).toBe(true);
    usePanel.setState({ maximized: false });
    hidePanel();
    showPanel("git");
    expect(isMaximized()).toBe(false);
    usePanel.setState({ maximized: true });
    showPanel("scripts");
    expect(usePanel.getState().maximized).toBe(false);
    hidePanel();
  });
  test("clearing results doesn't close the Git tab; new results may still take the panel to theirs", () => {
    showPanel("git");
    useCodeEditor.setState({ results: { kind: "usages", title: "x", locations: [] } as never });
    expect(usePanel.getState().tab).toBe("usages");
    showPanel("git");
    useCodeEditor.setState({ results: undefined });
    expect(usePanel.getState()).toMatchObject({ open: true, tab: "git" });
    hidePanel();
  });
  test("⌘9 / the activity item toggle; the palette's entry always shows it", () => {
    toggleGitPanel();
    expect(usePanel.getState()).toMatchObject({ open: true, tab: "git" });
    toggleGitPanel();
    expect(usePanel.getState().open).toBe(false);
    // the palette's entry forces it open (never hides): toggleGitPanel(true)
    toggleGitPanel(true);
    toggleGitPanel(true);
    expect(usePanel.getState()).toMatchObject({ open: true, tab: "git" });
    expect(keyHint("gitLog")).toMatch(/^(⌘9|Alt\+9)$/);
    hidePanel();
  });
  test("maximized, picking another view restores (D1)", () => {
    usePanel.setState({ open: true, tab: "git", maximized: true });
    useExplorer.getState().setViewMode(useExplorer.getState().viewMode === "code" ? "diagram" : "code");
    expect(usePanel.getState().maximized).toBe(false);
    hidePanel();
  });
});

describe("recovery (A24)", () => {
  test("Reset the Git panel clears rae.gitLog.* keys only", () => {
    const r = RECOVERY.gitlog.reset!;
    expect(r.label).toBe("Reset the Git panel");
    expect(r.keys("rae.gitLog.cols")).toBe(true);
    expect(r.keys("rae.gitLog.filters:/p")).toBe(true);
    expect(r.keys("rae.panelHeight")).toBe(false);
    expect(r.keys("rae.gitLogx")).toBe(false);
  });
});

describe("host chip (design §3)", () => {
  const refs = (provider?: "github" | "gitlab") => ({ repo: { root: "/r", head: "x", remote: { name: "origin", url: "u", provider } }, local: [], remote: [], tags: [] }) as unknown as GitRefs;
  const ok = { installed: true, authed: true };
  const tools = (gh: object, glab: object = ok): GitTools => ({ gh, glab, auto: "gh" }) as GitTools;
  test("states and tooltips", () => {
    expect(hostChip(refs("github"), tools(ok), undefined)).toEqual({ label: "GitHub · gh", tip: "Pull requests from the GitHub CLI", ok: true });
    expect(hostChip(refs("gitlab"), tools(ok, ok), undefined)?.label).toBe("GitLab · glab");
    expect(hostChip(refs("github"), tools({ installed: false }), undefined)?.tip).toBe("gh isn't installed: pull requests are matched from git's refs, without titles.");
    expect(hostChip(refs("github"), tools({ installed: true, authed: false, error: "gh isn't logged in" }), undefined)).toMatchObject({ label: "git only", tip: "gh isn't logged in" });
    expect(hostChip(refs("github"), tools(ok), { requests: [], source: "git", fallback: "gh: error connecting to api.github.com" })?.tip).toBe("Couldn't ask GitHub: gh: error connecting to api.github.com");
    expect(hostChip(refs(undefined), tools(ok), undefined)).toBeUndefined();
  });
});

describe("the panes' layout by the panel's size (D3, test report M2)", () => {
  test("wide: beside; narrow and tall: stacked; narrow and short (the docked default, 680×191): folded, filters folded", () => {
    expect(paneLayout(1400, 800)).toEqual({ layout: "side", short: false });
    expect(paneLayout(1400, 200)).toEqual({ layout: "side", short: true });
    expect(paneLayout(680, 600)).toEqual({ layout: "stacked", short: false });
    expect(paneLayout(680, 191)).toEqual({ layout: "folded", short: true });
    expect(paneLayout(899, 419).layout).toBe("folded");
    expect(paneLayout(899, 420).layout).toBe("stacked");
  });
});

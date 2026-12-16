import { describe, expect, test } from "bun:test";
import { RECOVERY } from "../src/components/errors/recovery.ts";
import { hostChip, paneLayout, providerOptions, providerValue, unknownHostText } from "../src/components/gitlog/gitLogView.ts";
import { hostAsks, panelProvider } from "../src/lib/gitLog.ts";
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

describe("host chip (design §3; self-hosted, Bart 2026-12-16)", () => {
  const refs = (provider?: "github" | "gitlab") => ({ repo: { root: "/r", head: "x", remote: { name: "origin", url: "u", provider } }, local: [], remote: [], tags: [] }) as unknown as GitRefs;
  const ok = { installed: true, authed: true };
  const off = { installed: true, authed: false };
  const tools = (gh: object, glab: object = ok, more: Partial<GitTools> = { provider: "github", providerFrom: "url", host: "github.com" }): GitTools => ({ remote: "origin", gh, glab, auto: "gh", ...more }) as GitTools;
  test("states and tooltips", () => {
    expect(hostChip(refs("github"), tools(ok), undefined)).toEqual({ label: "GitHub · gh", tip: "Pull requests from the GitHub CLI", ok: true, state: "ok" });
    expect(hostChip(refs("gitlab"), tools(ok, ok, { provider: "gitlab", providerFrom: "url", host: "gitlab.com" }), undefined)?.label).toBe("GitLab · glab");
    expect(hostChip(refs("github"), tools({ installed: false }), undefined)?.tip).toBe("gh isn't installed: pull requests are matched from git's refs, without titles.");
    expect(hostChip(refs("github"), tools({ installed: true, authed: false, error: "gh isn't logged in" }), undefined)).toMatchObject({ label: "git only", tip: "gh isn't logged in" });
    expect(hostChip(refs("github"), tools(ok), { requests: [], source: "git", fallback: "gh: error connecting to api.github.com" })?.tip).toBe("Couldn't ask GitHub: gh: error connecting to api.github.com");
    expect(hostChip(undefined, tools(ok), undefined)).toBeUndefined();
    expect(hostChip(refs("github"), undefined, undefined)).toBeUndefined();
  });
  test("a self-hosted GitLab found by glab's login: the chip names the host", () => {
    const t = tools(off, ok, { provider: "gitlab", providerFrom: "login", host: "repo.system4travel.com", auto: "glab" });
    expect(hostChip(refs(undefined), t, undefined)).toEqual({ label: "GitLab · glab (repo.system4travel.com)", tip: "Merge requests from the GitLab CLI (glab is logged in to repo.system4travel.com)", ok: true, state: "ok" });
    // set by hand, no login yet: git only, with glab's own words
    const set = tools(off, { ...off, error: "glab isn't logged in to repo.system4travel.com: run `glab auth login --hostname repo.system4travel.com`" }, { provider: "gitlab", providerFrom: "setting", setting: "gitlab", host: "repo.system4travel.com", auto: "git" });
    expect(hostChip(refs("gitlab"), set, undefined)).toMatchObject({ label: "git only", state: "git-only", tip: expect.stringContaining("glab auth login --hostname repo.system4travel.com") });
  });
  test("an unknown host: the honest message (never “Couldn't ask GitLab: No GitHub or GitLab remote”)", () => {
    const t = tools(off, off, { host: "repo.system4travel.com", auto: "git" });
    const chip = hostChip(refs(undefined), t, { requests: [], source: "git", fallback: "repo.system4travel.com isn't a known GitHub or GitLab host. Log in with glab/gh, or set the provider." })!;
    expect(chip).toEqual({ label: "Unknown host", tip: "repo.system4travel.com isn't a known GitHub or GitLab host. Log in with glab/gh, or set the provider.", ok: false, state: "unknown" });
    expect(unknownHostText(undefined)).toBe("This remote's host isn't a known GitHub or GitLab host. Log in with glab/gh, or set the provider.");
    expect(chip.tip).not.toMatch(/Couldn't ask/);
    // and Auto asks no host for "brought in by": the commit pane's line stays away
    expect(hostAsks(t)).toBeUndefined();
  });
  test("the provider set to None: a quiet chip, nothing asked", () => {
    const t = tools(ok, ok, { setting: "none", host: "repo.system4travel.com", auto: "git", detected: { provider: "gitlab", from: "login" } });
    expect(hostChip(refs(undefined), t, undefined)).toEqual({ label: "No provider", tip: "The provider of origin is set to None: no pull or merge requests are asked for.", ok: false, state: "none" });
    expect(hostAsks(t)).toBeUndefined();
    expect(panelProvider(refs(undefined), t)).toBeUndefined();
  });
  test("the Provider dropdown: Auto says what it finds; the value is the setting", () => {
    expect(providerOptions(tools(off, ok, { detected: { provider: "gitlab", from: "login" } })).map((o) => o.label)).toEqual(["Auto (GitLab via glab)", "GitLab", "GitHub", "None"]);
    expect(providerOptions(tools(ok, off, { detected: { provider: "github", from: "url" } }))[0]!.label).toBe("Auto (GitHub by its URL)");
    expect(providerOptions(undefined)[0]!.label).toBe("Auto (unknown host)");
    expect([providerValue(undefined), providerValue(tools(ok, ok, { setting: "gitlab" })), providerValue(tools(ok, ok, { setting: "none" }))]).toEqual(["auto", "gitlab", "none"]);
  });
  test("panelProvider: /tools when it's in (a login counts), else the repo's own", () => {
    expect(panelProvider(refs("github"), undefined)).toBe("github");
    expect(panelProvider(refs(undefined), tools(off, ok, { provider: "gitlab", providerFrom: "login" }))).toBe("gitlab");
    expect(panelProvider(refs(undefined), undefined)).toBeUndefined();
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

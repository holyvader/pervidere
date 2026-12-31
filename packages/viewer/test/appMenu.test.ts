import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { getThemeState } from "@pervidere/design-system";
import type { GitStatus, GraphNode, Snapshot } from "@pervidere/schema";
import type { EditorView } from "@codemirror/view";
import * as desktopMenu from "../../desktop/menu.cjs";
import { MENU_ACTIONS, menuState, nextMenuState, runMenuCommand, scheduleMenuUpdate, setMenuSnapshotList } from "../src/lib/appMenu.ts";
import { listCommands } from "../src/lib/commands.ts";
import { useCodeEditor } from "../src/lib/codeEditor.ts";
import { session } from "../src/lib/editorSession.ts";
import { canInitRepository, projectRepoState } from "../src/lib/gitInit.ts";
import { useGitStatus } from "../src/lib/gitStatus.ts";
import { menuHooks } from "../src/lib/menuHooks.ts";
import { useOpenProjects } from "../src/lib/openProjects.ts";
import { usePanel } from "../src/lib/panel.ts";
import { usePluginUi } from "../src/lib/pluginUi.ts";
import { useScripts } from "../src/lib/scripts.ts";
import { useTests } from "../src/lib/tests.ts";
import { useAttention } from "../src/lib/attention.ts";
import { useAgent } from "../src/lib/agent.ts";
import { viewSources } from "../src/lib/viewLayout.ts";
import { useExplorer } from "../src/store.ts";

/* The menu bar's page side (spec F1, F3, F4; owner feedback OF2): state, dispatcher, parity. */

const node = (id: string): GraphNode => ({ id, kind: "component", name: id.split("/").at(-1)!.replace(/\.tsx$/, ""), filePath: id, file: true, exported: true, loc: { line: 1, col: 1 } }) as unknown as GraphNode;
const snap = (rootDir: string, ids: string[]): Snapshot =>
  ({ schemaVersion: 3, createdAt: "2026-12-10T00:00:00.000Z", rootDir, framework: "react", stats: { files: ids.length, durationMs: 1, phases: {}, cacheHits: 0, types: false }, nodes: Object.fromEntries(ids.map((id) => [id, node(id)])), edges: [] }) as unknown as Snapshot;
const ROOT = "/work/app";
const cmd = (id: string) => menuState().commands[id]!;
const entry = (list: "views" | "spaces", id: string) => menuState().lists[list].find((e) => e.id === id);
const status = (repo: GitStatus["repo"], files: GitStatus["files"] = [], error?: string): GitStatus => ({ repo, against: "head", files, ...(error ? { error } : {}) });
const REPO = { root: ROOT, head: "a".repeat(40), branch: "main", remote: { name: "origin", url: "git@github.com:o/r.git" } };

// the palette lists the themes: their state is read once (painting it needs a DOM, which tests don't have)
beforeAll(() => {
  try {
    getThemeState();
  } catch {
    /* the state is kept before it's painted */
  }
});

// the project other test files left open comes back after these (stores react to a project switch)
const before = { snapshot: useExplorer.getState().snapshot, name: useExplorer.getState().snapshotName };
afterAll(() => {
  if (before.snapshot) useExplorer.getState().setSnapshot(before.snapshot, before.name ?? "");
});

beforeEach(() => {
  useExplorer.getState().setSnapshot(snap(ROOT, ["src/App.tsx", "src/Button.tsx"]), "app.json");
  useExplorer.getState().setFileView("tree");
  useCodeEditor.setState({ tabs: [], active: undefined, closed: [], past: [], future: [] });
  session.current = undefined;
  usePanel.setState({ open: false });
  useGitStatus.setState({ dir: undefined, status: undefined });
  usePluginUi.setState({ git: undefined });
  useOpenProjects.setState({ order: [], mru: [], active: undefined });
  useScripts.setState({ dir: ROOT, info: undefined, runs: {} });
  menuHooks.gitChip = undefined;
  menuHooks.folderSwitcher = undefined;
});

describe("parity with the bar's skeleton (packages/desktop/menu.cjs)", () => {
  test("F1.3 the same command ids on both sides; the same lists", () => {
    expect(Object.keys(MENU_ACTIONS).sort()).toEqual([...desktopMenu.COMMAND_IDS].sort());
    expect(Object.keys(menuState().lists).sort()).toEqual(Object.keys(desktopMenu.LISTS).sort());
  });
  test("the state the page sends goes through main's sanitiser whole, and builds a template", () => {
    const s = { ...menuState(), version: 1 };
    const clean = desktopMenu.sanitizeState(JSON.stringify(s))!;
    expect(Object.keys(clean.commands).sort()).toEqual([...desktopMenu.COMMAND_IDS].sort());
    // every key the page shows converts to a shortcut
    for (const [id, c] of Object.entries(s.commands)) if (c.keys) expect({ id, ok: !!clean.commands[id]!.accelerator }).toEqual({ id, ok: true });
    expect(desktopMenu.buildTemplate(clean, { platform: "linux", isPackaged: true }).length).toBeGreaterThan(5);
  });
});

describe("F1 state", () => {
  test("F1.1 the file view is a radio: Render tree now, Code after setFileView; the version grows", async () => {
    expect(cmd("view.tree").checked).toBe(true);
    expect(cmd("view.code").checked).toBe(false);
    const first = JSON.parse(await nextMenuState(-1)) as { version: number };
    useExplorer.getState().setFileView("code");
    scheduleMenuUpdate();
    const next = JSON.parse(await nextMenuState(first.version)) as { version: number; commands: Record<string, { checked?: boolean }> };
    expect(next.version).toBeGreaterThan(first.version);
    expect(next.commands["view.code"]!.checked).toBe(true);
    expect(next.commands["view.tree"]!.checked).toBe(false);
  });

  test("F1.2 the panels' marks follow their stores", () => {
    usePanel.setState({ open: true });
    useExplorer.getState().setTreeOpen(false);
    useExplorer.getState().setDetailsOpen(true);
    useAgent.setState({ open: true });
    expect([cmd("panel.toggle").checked, cmd("side.toggle").checked, cmd("details.toggle").checked, entry("views", "claude")?.checked]).toEqual([true, false, true, true]);
    usePanel.setState({ open: false });
    useAgent.setState({ open: false });
    expect([cmd("panel.toggle").checked, entry("views", "claude")?.checked]).toEqual([false, false]);
  });

  test("F1.4 unknown ids and list entries not listed do nothing and never throw", () => {
    for (const id of ["nope", "", "recent:/not/listed", "projects:/x", "scripts:evil", "running:", ":", "__proto__", "constructor", 42, null, undefined]) expect(runMenuCommand(id as string)).toBe(false);
  });

  test("F1.5 a palette-backed item is enabled exactly when the palette lists it", () => {
    const has = (id: string) => listCommands().some((c) => c.id === id);
    useTests.setState({ info: { packages: [{ dir: ROOT, state: "ready", runner: "vitest", can: { coverage: false } }] } as never, results: {}, fileResults: {} });
    expect(cmd("tests.runFailed").enabled).toBe(false);
    expect(has("tests.runFailed")).toBe(false);
    useTests.setState({ results: { t: { status: "failed" } } as never });
    expect(cmd("tests.runFailed").enabled).toBe(true);
    expect(has("tests.runFailed")).toBe(true);
    useTests.setState({ info: undefined, results: {} });
    // code.split: in Code only
    expect(cmd("code.split").enabled).toBe(has("code.split"));
    expect(cmd("code.split").enabled).toBe(false);
    useCodeEditor.setState({ tabs: ["src/App.tsx"], active: "src/App.tsx" });
    useExplorer.getState().setFileView("code");
    expect(cmd("code.split").enabled).toBe(true);
    expect(has("code.split")).toBe(true);
  });

  test("a click on a disabled command runs nothing", () => {
    useExplorer.getState().setFileView("tree");
    expect(cmd("file.save").enabled).toBe(false);
    expect(runMenuCommand("file.save")).toBe(false);
  });

  test("Panels → Bottom Panel runs togglePanel", () => {
    expect(runMenuCommand("panel.toggle")).toBe(true);
    expect(usePanel.getState().open).toBe(true);
    expect(runMenuCommand("panel.toggle")).toBe(true);
    expect(usePanel.getState().open).toBe(false);
  });
});

describe("F3 the Code view's commands", () => {
  const CODE = ["file.save", "edit.format", "file.closeTab", "go.declaration", "go.usages", "edit.rename"];
  test("F3.1 enabled with a file in Code and its editor; off in a tree or with no tab", () => {
    useCodeEditor.setState({ tabs: ["src/App.tsx"], active: "src/App.tsx" });
    useExplorer.getState().setFileView("code");
    session.current = { view: { focus() {}, state: {} } as unknown as EditorView, key: "k" };
    expect(CODE.map((id) => [id, cmd(id).enabled])).toEqual(CODE.map((id) => [id, true]));
    useExplorer.getState().setFileView("tree");
    expect(CODE.map((id) => [id, cmd(id).enabled])).toEqual(CODE.map((id) => [id, false]));
    useExplorer.getState().setFileView("code");
    useCodeEditor.setState({ tabs: [], active: undefined });
    expect(CODE.map((id) => [id, cmd(id).enabled])).toEqual(CODE.map((id) => [id, false]));
  });

  test("F3.2 Back / Forward: the Code view's own history in Code, the selection's elsewhere", () => {
    useExplorer.getState().setFileView("code");
    useCodeEditor.setState({ past: [{ file: "a", line: 1 }] as never, future: [] });
    expect([cmd("go.back").enabled, cmd("go.forward").enabled]).toEqual([true, false]);
    useExplorer.getState().setFileView("tree");
    menuHooks.history = () => ({ canBack: false, canForward: true });
    expect([cmd("go.back").enabled, cmd("go.forward").enabled]).toEqual([false, true]);
    menuHooks.history = () => ({ canBack: false, canForward: false });
  });

  test("F3.5 a caret move with no editor does nothing and doesn't throw", () => {
    session.current = undefined;
    expect(() => MENU_ACTIONS["go.declaration"]!.run()).not.toThrow();
  });

  test("JetBrains' ⌘B: Go to Declaration's key where the caret is, the side panel's elsewhere (no key twice)", () => {
    useCodeEditor.setState({ tabs: ["src/App.tsx"], active: "src/App.tsx" });
    useExplorer.getState().setFileView("code");
    session.current = { view: { focus() {}, state: {} } as unknown as EditorView, key: "k" };
    const s = menuState().commands;
    const shown = Object.entries(s).filter(([, c]) => c.keys).map(([, c]) => c.keys!);
    // (both maps: the side panel's ⌘B / Ctrl+B is dropped only when the caret's key is the same)
    if (s["go.declaration"]!.keys === s["side.toggle"]!.keys) expect(s["side.toggle"]!.keys).toBeUndefined();
    expect(shown.length).toBeGreaterThan(20);
  });
});

describe("F4 lists", () => {
  test("F4.1 open projects with the active one checked; a switch only to one listed", () => {
    useOpenProjects.setState({ order: ["/a", "/b"], mru: ["/a", "/b"], active: "/a" });
    expect(menuState().lists.projects).toEqual([
      { id: "/a", label: "a", checked: true },
      { id: "/b", label: "b", checked: false },
    ]);
    expect(runMenuCommand("projects:/elsewhere")).toBe(false);
  });

  test("F4.2 recent folders: the current one and thread worktrees left out, at most 10", () => {
    const at = (rootDir: string, i: number) => ({ file: `${i}.json`, rootDir, createdAt: `2026-12-${String(10 + (i % 15)).padStart(2, "0")}T00:00:00Z`, framework: "react" });
    setMenuSnapshotList({ snapshots: [at(ROOT, 1), at("/data/threads/x/tree", 2), ...Array.from({ length: 14 }, (_, i) => at(`/p/${i}`, i + 3))], threadsRoot: "/data/threads" } as never);
    const recent = menuState().lists.recent;
    expect(recent.length).toBe(10);
    expect(recent.some((r) => r.id === ROOT || r.id.startsWith("/data/threads"))).toBe(false);
    setMenuSnapshotList(undefined);
  });

  test("F4.3 scripts: one entry per script, running ones checked and stoppable; others ignored", async () => {
    const calls: string[] = [];
    useScripts.setState({
      info: { scripts: { dev: "vite", build: "vite build" } } as never,
      runs: { dev: { summary: { status: "running" }, log: "", next: 0 } } as never,
      run: async (n: string) => !!calls.push(`run ${n}`),
      stop: async (n: string) => void calls.push(`stop ${n}`),
    });
    const { scripts, running } = menuState().lists;
    expect(scripts).toEqual([
      { id: "dev", label: "dev", checked: true },
      { id: "build", label: "build", checked: false },
    ]);
    expect(running).toEqual([{ id: "dev", label: "dev" }]);
    expect(runMenuCommand("scripts:build")).toBe(true);
    expect(runMenuCommand("running:dev")).toBe(true);
    expect(runMenuCommand("scripts:rm -rf")).toBe(false);
    expect(runMenuCommand("running:build")).toBe(false);
    expect(calls).toEqual(["run build", "stop dev"]);
  });

  test("F4.5 tests: all off in a project without tests; Stop only while a run runs", () => {
    useTests.setState({ info: undefined, run: undefined });
    for (const id of ["tests.runAll", "tests.runFailed", "tests.stop", "tests.runFile", "tests.refresh"]) expect([id, cmd(id).enabled]).toEqual([id, false]);
    useTests.setState({ info: { packages: [{ dir: ROOT, state: "ready", runner: "vitest", can: { coverage: false } }] } as never, results: {}, fileResults: {} });
    expect(cmd("tests.runAll").enabled).toBe(true);
    expect(cmd("tests.stop").enabled).toBe(false);
    useTests.setState({ run: { status: "running" } as never });
    expect(cmd("tests.stop").enabled).toBe(true);
    useTests.setState({ info: undefined, run: undefined });
  });
});

describe("OF2 the Git menu", () => {
  const GIT_REPO_ITEMS = ["git.commit", "git.commitPush", "git.fetch", "git.pull", "git.switch", "git.newBranch", "git.log", "git.changes", "git.allChanges", "git.compare", "git.goTo"];
  test("not a repository: Initialize on, every repository item greyed; the palette lists Initialize", () => {
    useGitStatus.setState({ dir: ROOT, status: status(null) });
    expect(projectRepoState()).toBe("none");
    expect(canInitRepository()).toBe(true);
    expect(cmd("git.init").enabled).toBe(true);
    expect(cmd("git.branch")).toMatchObject({ enabled: false, label: "Not a Git Repository" });
    for (const id of GIT_REPO_ITEMS) expect([id, cmd(id).enabled]).toEqual([id, false]);
    expect(listCommands().some((c) => c.id === "git.init")).toBe(true);
  });

  test("a repository: Initialize off, the branch shown, items by the app's own rules", () => {
    useGitStatus.setState({ dir: ROOT, status: status(REPO, [{ path: "src/App.tsx", status: "modified" }] as never) });
    menuHooks.gitChip = { openBranches: () => {}, fetch: () => {}, pull: () => {} };
    expect(cmd("git.init").enabled).toBe(false);
    expect(cmd("git.branch").label).toBe("Branch: main");
    for (const id of GIT_REPO_ITEMS) expect([id, cmd(id).enabled]).toEqual([id, true]);
    // nothing to commit: Commit… and Show All Changes off; no remote: Fetch / Update off; dirty: Update off
    useGitStatus.setState({ dir: ROOT, status: status({ ...REPO, remote: undefined }) });
    expect(["git.commit", "git.commitPush", "git.allChanges", "git.fetch", "git.pull"].map((id) => cmd(id).enabled)).toEqual([false, false, false, false, false]);
    useGitStatus.setState({ dir: ROOT, status: status({ ...REPO, dirty: true }) });
    expect([cmd("git.fetch").enabled, cmd("git.pull").enabled]).toEqual([true, false]);
    // no branch chip on screen (e.g. a comparison): its items off
    menuHooks.gitChip = undefined;
    expect([cmd("git.switch").enabled, cmd("git.fetch").enabled]).toEqual([false, false]);
    // the palette lists the git commands it can run
    menuHooks.gitChip = { openBranches: () => {}, fetch: () => {}, pull: () => {} };
    const ids = listCommands().map((c) => c.id);
    expect(ids).toEqual(expect.arrayContaining(["git.fetch", "git.switch", "git.newBranch", "git.goTo"]));
    expect(ids).not.toContain("git.init");
  });

  test("review #3 just initialized (no commit yet): Commit… on for the new files; the commit-only items wait for the first commit", () => {
    const unborn = { root: ROOT, head: "", branch: "main" };
    const files = [{ path: "src/App.tsx", status: "untracked", additions: 3, deletions: 0 }] as GitStatus["files"];
    useGitStatus.setState({ dir: ROOT, status: { ...status(unborn, files), compared: { ref: "HEAD", sha: "4b825dc642cb6eb9a060e54bf8d69288fbee4904", unborn: true } } });
    menuHooks.gitChip = { openBranches: () => {}, fetch: () => {}, pull: () => {} };
    expect(cmd("git.init").enabled).toBe(false);
    expect(cmd("git.branch").label).toBe("Branch: main");
    expect(["git.commit", "git.commitPush", "git.allChanges", "git.log", "git.changes"].map((id) => [id, cmd(id).enabled])).toEqual([["git.commit", true], ["git.commitPush", true], ["git.allChanges", true], ["git.log", true], ["git.changes", true]]);
    expect([cmd("git.newBranch").enabled, cmd("git.goTo").enabled, cmd("git.fetch").enabled]).toEqual([false, false, false]);
    // the first commit made: HEAD now names it, and the history's items come on
    useGitStatus.setState({ dir: ROOT, status: { ...status({ ...unborn, head: "c".repeat(40) }), compared: { ref: "HEAD", sha: "c".repeat(40) } } });
    expect([cmd("git.commit").enabled, cmd("git.newBranch").enabled, cmd("git.goTo").enabled]).toEqual([false, true, true]);
    menuHooks.gitChip = undefined;
  });

  test("unknown (git missing, nothing read yet): neither Initialize nor the repository's items", () => {
    expect(projectRepoState()).toBe("unknown");
    expect(cmd("git.init").enabled).toBe(false);
    useGitStatus.setState({ dir: ROOT, status: status(null, [], "Git isn't installed") });
    expect(projectRepoState()).toBe("unknown");
    expect(cmd("git.init").enabled).toBe(false);
    expect(cmd("git.commit").enabled).toBe(false);
  });

  test("the top bar's overview answers while git status hasn't", () => {
    usePluginUi.setState({ git: { dir: ROOT, overview: { repo: REPO, branches: [] } } });
    expect(projectRepoState()).toBe("repo");
    expect(cmd("git.branch").label).toBe("Branch: main");
    usePluginUi.setState({ git: { dir: ROOT, overview: { repo: null, branches: [] } } });
    expect(projectRepoState()).toBe("none");
  });
});

test("the desktop close prompt can distinguish background edits and assistant work", () => {
  const agent = useAgent.getState().running;
  const projects = useOpenProjects.getState().unsaved;
  const dirty = useCodeEditor.getState().dirty;
  try {
    useCodeEditor.setState({ dirty: {} });
    useOpenProjects.setState({ unsaved: { "/background-edit": ["file.ts"] } });
    useAgent.setState({ running: true });
    const parsed = () => desktopMenu.sanitizeState(JSON.stringify(menuState()));
    expect(parsed()).toMatchObject({ unsaved: true, assistantRunning: true });
    expect(parsed()?.calls).toBeUndefined();
    useAttention.setState({ calls: 2 });
    expect(parsed()?.calls).toBe(2);
    useOpenProjects.setState({ unsaved: {} });
    expect(parsed()?.unsaved).toBeUndefined();
    useCodeEditor.setState({ dirty: { "active.ts": true } });
    expect(parsed()?.unsaved).toBe(true);
  } finally {
    useAgent.setState({ running: agent });
    useOpenProjects.setState({ unsaved: projects });
    useCodeEditor.setState({ dirty });
  }
});

describe("the Panels menu", () => {
  test("IDE-221 every panel and full view is listed, also one a plugin or you added; Tests only in a project with tests", () => {
    const names = () => [menuState().lists.views.map((e) => e.label), menuState().lists.spaces.map((e) => e.label)];
    useTests.setState({ info: undefined });
    expect(names()).toEqual([["Projects", "Explorer", "Search", "Changes", "Details", "Claude"], ["Overview", "Git", "Contracts", "Agents & flows"]]);
    const panels = viewSources.panels;
    viewSources.panels = () => [{ id: "panel:user/mine", title: "Mine", home: "left", movable: true }];
    useTests.setState({ info: { packages: [{ dir: ROOT, state: "ready", runner: "vitest", can: { coverage: false } }] } as never });
    try {
      expect(names()[0]).toContain("Mine");
      expect(names()[1]).toContain("Tests");
    } finally {
      viewSources.panels = panels;
      useTests.setState({ info: undefined });
    }
  });
  test("IDE-221 a click shows a panel where it lives and checks it, a second one hides it", () => {
    useExplorer.setState({ treeOpen: true, treeView: "project", detailsOpen: false, pluginSpace: null });
    useAgent.setState({ open: false });
    expect([entry("views", "project")?.checked, entry("views", "diff")?.checked]).toEqual([true, false]);
    expect(runMenuCommand("views:diff")).toBe(true);
    expect([entry("views", "project")?.checked, entry("views", "diff")?.checked]).toEqual([false, true]);
    expect(runMenuCommand("views:diff")).toBe(true);
    expect([entry("views", "diff")?.checked, useExplorer.getState().treeOpen]).toEqual([false, false]);
    for (const id of ["details", "claude"]) {
      runMenuCommand(`views:${id}`);
      expect([id, entry("views", id)?.checked]).toEqual([id, true]);
      runMenuCommand(`views:${id}`);
      expect([id, entry("views", id)?.checked]).toEqual([id, false]);
    }
  });
  test("IDE-221 a full view the same, and a tab of the bottom panel, which a full view covers", () => {
    useExplorer.setState({ treeOpen: true, treeView: "project", pluginSpace: null });
    for (const id of ["overview", "git", "contracts", "flows"]) {
      runMenuCommand(`spaces:${id}`);
      expect([id, entry("spaces", id)?.checked]).toEqual([id, true]);
      runMenuCommand(`spaces:${id}`);
      expect([id, entry("spaces", id)?.checked]).toEqual([id, false]);
    }
    runMenuCommand("panel.scripts");
    expect([cmd("panel.scripts").checked, cmd("panel.problems").checked, cmd("panel.toggle").checked]).toEqual([true, false, true]);
    runMenuCommand("spaces:overview");
    expect([cmd("panel.scripts").checked, cmd("panel.toggle").checked]).toEqual([false, false]);
    runMenuCommand("panel.scripts");
    expect([entry("spaces", "overview")?.checked, cmd("panel.scripts").checked]).toEqual([false, true]);
    runMenuCommand("panel.scripts");
    expect(cmd("panel.toggle").checked).toBe(false);
  });
});

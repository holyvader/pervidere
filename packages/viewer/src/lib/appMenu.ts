import { session } from "./editorSession.ts";
import { usePluginUi } from "./pluginUi.ts";
import { anyRunning, useThreads } from "./threads.ts";
import type { SnapshotList } from "./api.ts";
import { currentEngine, useAgent } from "./agent.ts";
import { nameOf, sayAs, useAssistants } from "./assistants.ts";
import { type Command, listCommands, projectRepo } from "./commands.ts";
import { canCodeBack, canCodeForward, closeAllTabs, closeOtherTabs, closeTab, openPalette, useCodeEditor } from "./codeEditor.ts";
import { type CaretAction, editorWatchers, findInCurrent, reformatCurrent, runAtCaret, saveCurrent } from "./codeEditorSession.ts";
import { stepUncoveredInEditor } from "./coverageGutter.ts";
import { useCoverage } from "./coverage.ts";
import { OPEN_FIND, runFindHandler } from "./findText.ts";
import { scannedFolders } from "./folders.ts";
import { projectRepoState, useGitInit } from "./gitInit.ts";
import { useGitLog } from "./gitLog.ts";
import { useBlame } from "./blame.ts";
import { useGitStatus } from "./gitStatus.ts";
import { openIntro } from "./intro.ts";
import { keyHint, keymapWatchers } from "./keymap.ts";
import { menuHooks } from "./menuHooks.ts";
import { openFolderDialog } from "./openFolder.ts";
import { hasUnsavedDocuments, nextProject, switchTo, useOpenProjects } from "./openProjects.ts";
import { hidePanel, type PanelTab, showPanel, usePanel } from "./panel.ts";
import { usePanels } from "./panels.ts";
import { panelShown, panelViews, togglePanelView } from "./panelToggles.ts";
import { usePlugins } from "./pluginsStore.ts";
import { useViewLayout } from "./viewContainers.ts";
import type { ViewInfo } from "./viewLayout.ts";
import { labelOf } from "./projectLabels.ts";
import { openServerLog } from "./revealFile.ts";
import { scriptLabel, useScripts } from "./scripts.ts";
import { useTests } from "./tests.ts";
import { MOD } from "./views.tsx";
import { detailsShown, previewShown, useExplorer } from "../store.ts";
import { useAppUpdate } from "./appUpdate.ts";
import { useAttention } from "./attention.ts";
import { type BackgroundState, backgroundState, setCloseChoice, useBackground } from "./background.ts";
import { useFlowRuns } from "./flowRuns.ts";
import { useFlowTriggers } from "./flowTriggers.ts";
import { useLoopFiles } from "./loopFiles.ts";
import { canWhatsNew, closeWelcome, openWhatsNew, useWelcome, welcomeInFront } from "./welcome.ts";

/*
 * The desktop app's menu bar, the page's side (spec F1–F6, owner feedback OF1 / OF2; the bar's
 * skeleton is packages/desktop/menu.cjs). Each command id maps to a function the app already has
 * and to when it applies; most reuse the palette's own command (`listCommands()`), so an item is
 * enabled exactly when the palette lists it. The state is published through
 * `window.__pvMenu = { next, run }`, which the desktop app's main process calls with
 * `executeJavaScript` on this page only: `next(v)` resolves with the state (a JSON string) once its
 * version is above `v`; `run(id)` runs a command or a list entry ("projects:<root>"), and an id it
 * doesn't know does nothing. In a browser nothing calls it: nothing shows.
 */

export interface MenuCommandState {
  enabled: boolean;
  checked?: boolean;
  /** The key as menus show it (keyHint): the desktop app turns it into the item's shortcut. */
  keys?: string;
  label?: string;
}
export interface MenuListEntry {
  id: string;
  label: string;
  checked?: boolean;
  /** Its key, as a command's. */
  keys?: string;
}
export interface MenuState {
  v: 1;
  unsaved: boolean;
  assistantRunning: boolean;
  /** How often an assistant began to wait while the app was behind (lib/attention.ts): the Dock icon bounces when it grows. */
  calls: number;
  /** The live preview's own window comes to the front when it grows (lib/previewWindow.ts). */
  previewRaise: number;
  /** Flows with the window closed (lib/background.ts). */
  background: BackgroundState;
  version: number;
  commands: Record<string, MenuCommandState>;
  lists: { recent: MenuListEntry[]; projects: MenuListEntry[]; scripts: MenuListEntry[]; running: MenuListEntry[]; views: MenuListEntry[]; spaces: MenuListEntry[] };
}

/** What a command's rules look at, computed once per state. */
interface Ctx {
  project: boolean;
  /** The Code view with a tab shown. */
  code: boolean;
  /** Code with an editor to act on (the caret's moves). */
  caret: boolean;
  /** The palette's commands now, by id. */
  palette: Map<string, Command>;
}

interface MenuAction {
  run: () => void;
  enabled: (c: Ctx) => boolean;
  checked?: (c: Ctx) => boolean;
  keys?: (c: Ctx) => string | undefined;
  label?: (c: Ctx) => string;
}

const st = () => useExplorer.getState();
const SHIFT_MOD = MOD === "⌘" ? "⇧⌘" : "Ctrl+Shift+";
const isMacKeys = MOD === "⌘";

/** A palette command: enabled exactly when the palette lists it, run as the palette runs it. */
const palette = (id: string, extra: Partial<MenuAction> = {}): MenuAction => ({
  run: () => listCommands().find((c) => c.id === id)?.run(),
  enabled: (c) => c.palette.has(id),
  keys: (c) => c.palette.get(id)?.keys,
  ...extra,
});
/** A palette command that needs the open project's repository too (the Git menu greys outside one). */
const inRepo = (id: string, extra: Partial<MenuAction> = {}): MenuAction => palette(id, { enabled: (c) => c.palette.has(id) && projectRepoState() === "repo", ...extra });
const caretMove = (action: CaretAction, key: Parameters<typeof keyHint>[0]): MenuAction => ({ run: () => void runAtCaret(action), enabled: (c) => c.caret, keys: () => keyHint(key) });
/** The pickers (⌘P …) under the same rule as their keys (QuickOpen.tsx): a project, no code diff dialog, no settings. */
const picker = (which: "files" | "symbols" | "project" | "line", keys: string): MenuAction => ({
  run: () => openPalette(which),
  enabled: (c) => c.project && !st().codeView && !st().settingsOpen,
  keys: () => keys,
});
/** The bottom panel is on screen (a full view covers it), with `tab` in front. */
const bottomShown = (tab?: PanelTab) => {
  const p = usePanel.getState();
  return p.open && !st().pluginSpace && (!tab || p.tab === tab);
};
/** One of the bottom panel's own tabs in the Panels menu: shows it, or hides the panel when it is in front. */
const bottomTab = (tab: "problems" | "usages" | "scripts" | "terminal"): MenuAction => {
  const show = palette(`panel.${tab}`);
  return { ...show, run: () => (bottomShown(tab) ? hidePanel() : tab === "scripts" ? showPanel("scripts") : show.run()), checked: () => bottomShown(tab) };
};
const activeTab = () => useCodeEditor.getState().active;

/** The menu's commands (their ids are menu.cjs's COMMAND_IDS: a test checks both lists). */
export const MENU_ACTIONS: Record<string, MenuAction> = {
  // App (File off the Mac)
  "app.settings": { run: () => st().setSettingsOpen(!st().settingsOpen), enabled: () => true, keys: () => `${MOD},` },
  "app.checkUpdates": palette("app.checkUpdates"),
  "app.plugins": palette("plugins.manage"),
  // File
  "file.openFolder": { run: () => openFolderDialog.open(), enabled: () => true },
  "git.clone": palette("git.clone"),
  "file.switchProject": { run: () => menuHooks.folderSwitcher?.(), enabled: () => !!menuHooks.folderSwitcher, keys: () => `${MOD}O` },
  "claude.thread": palette("claude.thread", { label: () => sayAs("New Claude Thread", currentEngine()) }),
  "file.save": { run: () => void saveCurrent(), enabled: (c) => c.code, keys: () => `${MOD}S` },
  "code.reopen": palette("code.reopen", { enabled: (c) => c.palette.has("code.reopen") && useCodeEditor.getState().closed.length > 0 }),
  // ⌘W: menu.cjs gives it the key and fires it from the menu (OF1); the same path as the tab's ✕
  "file.closeTab": { run: () => (welcomeInFront() ? closeWelcome() : activeTab() && closeTab(activeTab()!)), enabled: (c) => c.code || welcomeInFront() },
  "file.closeOthers": { run: () => activeTab() && closeOtherTabs(activeTab()!), enabled: (c) => c.code && !welcomeInFront() && useCodeEditor.getState().tabs.length > 1 },
  "file.closeAll": { run: () => (closeWelcome(), closeAllTabs()), enabled: (c) => c.code || welcomeInFront() },
  "project.close": palette("project.close"),
  // Edit
  "edit.find": {
    // a dialog's own find first (the code diff, All changes' Code tab), then the view's
    run: () => (runFindHandler() ? undefined : st().viewMode === "code" && session.current ? findInCurrent() : window.dispatchEvent(new Event(OPEN_FIND))),
    enabled: (c) => c.project,
    keys: () => `${MOD}F`,
  },
  "side.search": palette("side.search"),
  "edit.format": { run: () => void reformatCurrent(), enabled: (c) => c.caret, keys: () => keyHint("format") },
  "edit.rename": caretMove("rename", "rename"),
  // View
  palette: { run: () => openPalette("commands"), enabled: (c) => c.project && !st().codeView && !st().settingsOpen, keys: () => `${SHIFT_MOD}P` },
  "view.code": palette("view.code", { checked: () => st().viewMode === "code" }),
  "view.tree": palette("view.tree", { checked: () => st().viewMode === "tree" }),
  "view.calls": palette("view.calls", { checked: () => st().viewMode === "calls" }),
  "view.diagram": palette("view.diagram", { checked: () => !!st().panels.diagram }),
  "view.preview": palette("view.preview", { checked: () => previewShown(st()) }),
  "preview.window": palette("preview.window", { checked: () => st().previewOut }),
  "view.appRoot": palette("view.appRoot"),
  "claude.follow": palette("claude.follow", { checked: () => useAgent.getState().follow, label: () => sayAs("Follow Claude Edits", currentEngine()) }),
  "coverage.toggle": palette("coverage.toggle", { checked: () => useCoverage.getState().mode !== "off" }),
  // Panels: the three containers, then the lists `views` and `spaces` (menuLists), then the bottom panel's own tabs
  "side.toggle": palette("side.toggle", { checked: () => st().treeOpen }),
  "details.toggle": palette("details.toggle", { checked: () => detailsShown(st()), label: () => (currentEngine() ? `Right Sidebar (Details · ${nameOf(currentEngine())})` : "Right Sidebar (Details)") }),
  "panel.toggle": palette("panel.toggle", { checked: () => bottomShown() }),
  "panel.problems": bottomTab("problems"),
  "panel.usages": bottomTab("usages"),
  "panel.scripts": bottomTab("scripts"),
  "panel.terminal": bottomTab("terminal"),
  "terminal.new": palette("terminal.new"),
  "code.split": palette("code.split"),
  "beside.code": palette("beside.code"),
  "view.zoomIn": { run: () => menuHooks.zoom?.zoomIn(), enabled: () => !!st().panels.diagram && !!menuHooks.zoom },
  "view.zoomOut": { run: () => menuHooks.zoom?.zoomOut(), enabled: () => !!st().panels.diagram && !!menuHooks.zoom },
  "view.fit": { run: () => menuHooks.zoom?.fit(), enabled: () => !!st().panels.diagram && !!menuHooks.zoom },
  // Go
  "go.back": { run: () => menuHooks.back(), enabled: (c) => (st().viewMode === "code" ? canCodeBack() : c.project && menuHooks.history().canBack), keys: () => `${MOD}[` },
  "go.forward": { run: () => menuHooks.forward(), enabled: (c) => (st().viewMode === "code" ? canCodeForward() : c.project && menuHooks.history().canForward), keys: () => `${MOD}]` },
  "go.file": picker("files", `${MOD}P`),
  "go.symbolInFile": picker("symbols", keyHint("symbolInFile")),
  "go.symbol": picker("project", `${MOD}T`),
  "go.line": picker("line", keyHint("line")),
  "go.declaration": caretMove("declaration", "declaration"),
  "go.typeDefinition": caretMove("typeDefinition", "typeDefinition"),
  "go.implementation": caretMove("implementation", "implementation"),
  "go.usages": caretMove("usages", "usages"),
  "go.callHierarchy": caretMove("callHierarchy", "callHierarchy"),
  "coverage.next": palette("coverage.next", { run: () => void stepUncoveredInEditor(1) }),
  "coverage.prev": palette("coverage.next", { run: () => void stepUncoveredInEditor(-1), keys: () => keyHint("prevUncovered") }),
  "project.next": { run: () => stepProject(1), enabled: () => !!projectStep(1), keys: () => keyHint("switchProject") },
  "project.prev": { run: () => stepProject(-1), enabled: () => !!projectStep(-1), keys: () => (isMacKeys ? "⌃⇧Tab" : "Ctrl+Shift+Tab") },
  // Run
  "run.showScripts": palette("panel.scripts"),
  "tests.runAll": palette("tests.runAll"),
  "tests.runAllCoverage": palette("tests.runAllCoverage"),
  "tests.runFailed": palette("tests.runFailed"),
  "tests.stop": palette("tests.stop"),
  "tests.runFile": palette("tests.runFile"),
  "tests.debugFile": palette("tests.debugFile"),
  "tests.runChanged": palette("tests.runChanged"),
  "tests.toggleWatch": palette("tests.toggleWatch", { checked: () => useTests.getState().watch.on }),
  "tests.refresh": palette("tests.refresh"),
  // Git (OF2): the repository's items, greyed outside one; Initialize outside one
  "git.branch": {
    run: () => {},
    enabled: () => false,
    label: () => {
      const state = projectRepoState();
      const repo = projectRepo();
      if (state === "none") return "Not a Git Repository";
      if (state !== "repo" || !repo) return "No Repository";
      return repo.branch ? `Branch: ${repo.branch}` : repo.head ? `Detached at ${repo.head.slice(0, 7)}` : "No Commits Yet";
    },
  },
  "git.init": palette("git.init"),
  "git.commit": inRepo("git.commit"),
  "git.commitPush": inRepo("git.commitPush"),
  "git.fetch": inRepo("git.fetch"),
  "git.pull": inRepo("git.pull"),
  "git.switch": inRepo("git.switch"),
  "git.newBranch": inRepo("git.newBranch"),
  "git.log": inRepo("panel.git"),
  "git.requests": inRepo("git.requests"),
  "git.changes": inRepo("side.changes", { keys: () => undefined }),
  "git.allChanges": inRepo("git.allChanges"),
  "git.compare": inRepo("compare.open"),
  "git.goTo": inRepo("git.goTo"),
  // Git blame (GT2): the Code view's file, its label following the toggle
  "git.blame": inRepo("git.blame", { label: (c) => (c.palette.get("git.blame")?.label === "Git: Close Annotations" ? "Close Annotations" : "Annotate with Git Blame") }),
  // Help
  "help.welcome": palette("help.welcome"),
  "help.whatsNew": { run: () => openWhatsNew(), enabled: canWhatsNew },
  "help.tour": { run: () => openIntro(), enabled: () => true },
  "help.viewKeys": palette("help.viewKeys"),
  "help.keys": { run: () => st().setSettingsOpen(true, "Editor"), enabled: () => true },
  "help.log": { run: () => void openServerLog().catch((e: Error) => st().notify(e.message, "failed")), enabled: () => true },
};

function projectStep(dir: 1 | -1) {
  const { order, mru, active } = useOpenProjects.getState();
  return nextProject(order, mru, active, dir);
}
function stepProject(dir: 1 | -1) {
  const to = projectStep(dir);
  if (to) void switchTo(to);
}

// ── lists ────────────────────────────────────────────────────────────────────────────────────────

/** The snapshot list App.tsx loaded (File → Open Recent is the folder switcher's Recent). */
let snapshotList: SnapshotList | undefined;
export function setMenuSnapshotList(list: SnapshotList | undefined) {
  snapshotList = list;
  scheduleMenuUpdate();
}

const LIST_CAPS = { recent: 10, projects: 12, scripts: 30, running: 30, views: 40, spaces: 20 };

function menuLists(): MenuState["lists"] {
  const current = st().snapshot?.rootDir;
  const recent = scannedFolders(snapshotList)
    .filter((f) => f.dir !== current)
    .slice(0, LIST_CAPS.recent)
    .map((f) => ({ id: f.dir, label: labelOf(f.dir) }));
  const { order, active } = useOpenProjects.getState();
  const projects = order.slice(0, LIST_CAPS.projects).map((r) => ({ id: r, label: labelOf(r), checked: r === active }));
  const s = useScripts.getState();
  const isRunning = (name: string) => s.runs[name]?.summary.status === "running";
  const names = Object.keys(s.info?.scripts ?? {});
  const scripts = names.slice(0, LIST_CAPS.scripts).map((n) => ({ id: n, label: scriptLabel(n), checked: isRunning(n) }));
  const running = names.filter(isRunning).slice(0, LIST_CAPS.running).map((n) => ({ id: n, label: scriptLabel(n) }));
  const { views, spaces } = panelViews();
  const keys = panelKeys();
  const entry = (v: ViewInfo): MenuListEntry => ({ id: v.id, label: v.title, checked: panelShown(v), ...(keys[v.id] ? { keys: keys[v.id] } : {}) });
  return { recent, projects, scripts, running, views: views.slice(0, LIST_CAPS.views).map(entry), spaces: spaces.slice(0, LIST_CAPS.spaces).map(entry) };
}

/** The keys that show a panel (Search's and Git's are beside Find in Files and Show Git Log). */
const panelKeys = (): Record<string, string | undefined> => {
  const c = new Map(listCommands().map((x) => [x.id, x.keys]));
  return { project: c.get("side.explorer"), diff: c.get("side.changes"), claude: keyHint("claude") };
};

/** A list entry's click ("projects:<root>"): only what the list shows now. */
function runListEntry(id: string): boolean {
  const at = id.indexOf(":");
  if (at <= 0) return false;
  const list = id.slice(0, at) as keyof MenuState["lists"];
  const key = id.slice(at + 1);
  const lists = menuLists();
  if (!(list in lists) || !lists[list].some((e) => e.id === key)) return false;
  if (list === "recent" || list === "projects") void switchTo(key);
  else if (list === "scripts") void useScripts.getState().run(key);
  else if (list === "running") void useScripts.getState().stop(key);
  else togglePanelView(key);
  return true;
}

// ── the state ────────────────────────────────────────────────────────────────────────────────────

function ctxNow(): Ctx {
  const s = st();
  const project = !!s.snapshot;
  const code = project && !welcomeInFront() && s.viewMode === "code" && !!useCodeEditor.getState().active;
  return { project, code, caret: code && !!session.current, palette: new Map(listCommands().map((c) => [c.id, c])) };
}

/** What the menu shows now (the version is added when it's published). */
export function menuState(): Omit<MenuState, "version"> {
  const c = ctxNow();
  const commands: Record<string, MenuCommandState> = {};
  for (const [id, a] of Object.entries(MENU_ACTIONS)) {
    let enabled = false;
    let s: MenuCommandState;
    try {
      enabled = a.enabled(c);
      s = { enabled };
      if (a.checked) s.checked = a.checked(c);
      const keys = a.keys?.(c);
      if (keys) s.keys = keys;
      if (a.label) s.label = a.label(c);
    } catch {
      s = { enabled: false };
    }
    commands[id] = s;
  }
  // where the editor has the caret, its keys win (JetBrains' ⌘B is Go to Declaration there, the
  // side panel elsewhere): another item showing the same key drops it
  if (c.caret) {
    const caretKeys = new Set(["go.declaration", "go.typeDefinition", "go.implementation", "go.usages", "go.callHierarchy", "edit.rename", "edit.format"].map((id) => commands[id]?.keys).filter(Boolean));
    for (const [id, s] of Object.entries(commands)) if (s.keys && caretKeys.has(s.keys) && !(id.startsWith("go.") || id.startsWith("edit."))) delete s.keys;
  }
  const lists = menuLists();
  // where the caret's commands have a key, a panel doesn't show it too
  if (c.caret) for (const e of [...lists.views, ...lists.spaces]) if (e.keys && Object.entries(commands).some(([id, s]) => s.keys === e.keys && (id.startsWith("go.") || id.startsWith("edit.")))) delete e.keys;
  return { v: 1, unsaved: hasUnsavedDocuments(), assistantRunning: anyRunning(), calls: useAttention.getState().calls, previewRaise: st().previewRaise, background: backgroundState(), commands, lists };
}

/** Runs a menu command or list entry; anything else does nothing (and never throws). */
export function runMenuCommand(id: unknown): boolean {
  if (typeof id !== "string" || !id) return false;
  if (id === "background:keep" || id === "background:quit") {
    // "Don't ask again" in the desktop app's question
    setCloseChoice(id === "background:keep" ? "keep" : "quit");
    return true;
  }
  try {
    const a = Object.prototype.hasOwnProperty.call(MENU_ACTIONS, id) ? MENU_ACTIONS[id] : undefined;
    if (a) {
      if (!a.enabled(ctxNow())) return false;
      menuCalls.n++;
      a.run();
      scheduleMenuUpdate();
      return true;
    }
    const done = runListEntry(id);
    if (done) {
      menuCalls.n++;
      scheduleMenuUpdate();
    }
    return done;
  } catch (e) {
    st().notify((e as Error).message, "failed");
    return false;
  }
}

// ── publishing: a version, bumped when the state's JSON changes (50 ms coalesced) ───────────────

/** How many commands the menu ran (the e2e checks a key press never went through the menu). */
export const menuCalls = { n: 0 };
let version = 0;
let published = "";
let timer: ReturnType<typeof setTimeout> | undefined;
const waiting = new Set<{ v: number; resolve: (json: string) => void }>();

function publish() {
  timer = undefined;
  let json: string;
  try {
    const s = menuState();
    const body = JSON.stringify(s);
    if (body === published) return;
    published = body;
    version++;
    json = JSON.stringify({ ...s, version });
  } catch {
    return;
  }
  for (const w of [...waiting]) {
    if (version > w.v) {
      waiting.delete(w);
      w.resolve(json);
    }
  }
  lastJson = json;
}
let lastJson = "";

/** Something the menu shows may have changed: computed again shortly (changes coalesce). */
export function scheduleMenuUpdate() {
  if (timer === undefined) timer = setTimeout(publish, 50);
}

/** The state once its version is above `v` (at once when it already is). */
export function nextMenuState(v: unknown): Promise<string> {
  // only the desktop app asks
  if (!useBackground.getState().desktop) useBackground.setState({ desktop: true });
  const after = typeof v === "number" && Number.isFinite(v) ? v : -1;
  if (!lastJson) publish();
  if (version > after && lastJson) return Promise.resolve(lastJson);
  return new Promise((resolve) => waiting.add({ v: after, resolve }));
}

let started = false;
/** Follows the stores the menu reads and defines `window.__pvMenu` (main.tsx, once, after the store). */
export function startAppMenu() {
  if (started) return;
  started = true;
  const bump = () => scheduleMenuUpdate();
  menuHooks.changed = bump;
  for (const store of [useExplorer, useCodeEditor, usePanel, useAgent, useThreads, useAssistants, useCoverage, useTests, useScripts, useOpenProjects, useGitStatus, usePluginUi, useGitLog, useGitInit, useBlame, useAppUpdate, useAttention, useWelcome, useBackground, useFlowRuns, useFlowTriggers, useLoopFiles, useViewLayout, usePanels, usePlugins] as { subscribe: (l: () => void) => unknown }[]) store.subscribe(bump);
  editorWatchers.add(bump);
  keymapWatchers.add(bump);
  if (typeof window !== "undefined") (window as unknown as { __pvMenu?: unknown }).__pvMenu = Object.freeze({ next: nextMenuState, run: runMenuCommand, calls: () => menuCalls.n });
  publish();
}

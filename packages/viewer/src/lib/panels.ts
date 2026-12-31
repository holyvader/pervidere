import type { AgentEngine, LibraryScope } from "@pervidere/schema";
import { type Panel, type PanelEntry, type PanelFiles, PANEL_LIMITS, panelAnswer, panelNameOf, panelText, READY_PANELS, type ReadyPanel, readyPanel } from "@pervidere/schema/panels";
import { create } from "zustand";
import { useExplorer, type TreeView, type NoticeKind } from "../store.ts";
import { threadHooks } from "./agent.ts";
import { nameOf, useAssistants } from "./assistants.ts";
import { catalogue, sourcesOn } from "./panelCatalogue.ts";
import { forgetPanel, isShown, markSeen, setShown, toTell } from "./panelPlaces.ts";
import { askSource } from "./pluginSources.ts";
import { moveViewTo, revealView, touchViews } from "./viewContainers.ts";
import { type Place, viewSources } from "./viewLayout.ts";

/*
 * Custom panels (Bart, 2026-12-30): the saved recipes of the open project (its own and the user's), and
 * what is done with one: made or changed by an assistant, renamed, duplicated, deleted, shown. A panel is
 * a side view like any other (`panel:<scope>/<name>`, View containers), so it moves left, right or to the
 * bottom. The recipe's format and checks are @pervidere/schema/panels; rows come from lib/panelSources.ts.
 */

/** The most panels with an item in the side bar; the rest open from Agents & flows. */
export const BAR_PANELS = 8;

export type PanelKey = string;
export const panelKey = (e: Pick<PanelEntry, "scope" | "name">): PanelKey => `${e.scope}/${e.name}`;
export const panelViewId = (key: PanelKey) => `panel:${key}` as TreeView;
export const isPanelView = (id: string) => id.startsWith("panel:");
export const keyOfView = (id: string): PanelKey => id.slice("panel:".length);

/** `at`: the place of the rail New panel… was picked on; the panel opens there (contract IDE-209). */
export type PanelDialog = { mode: "new"; at?: Place } | { mode: "change"; key: PanelKey } | { mode: "rename"; key: PanelKey } | { mode: "delete"; key: PanelKey };
interface PanelsState {
  root?: string;
  list?: PanelEntry[];
  error?: string;
  loading: boolean;
  dialog?: PanelDialog;
  /** An assistant is making one: what was asked, and who. */
  making?: { ask: string; by: string };
  /** Why the last ask came to nothing. */
  failed?: string;
}
export const usePanels = create<PanelsState>(() => ({ loading: false }));
const set = usePanels.setState;
const get = usePanels.getState;

export const entryOf = (key: PanelKey | undefined): PanelEntry | undefined => (key ? get().list?.find((e) => panelKey(e) === key) : undefined);
export const panelOf = (key: PanelKey | undefined): Panel | undefined => {
  const e = entryOf(key);
  return e && "panel" in e ? e.panel : undefined;
};
/** The panels that can be drawn (an unusable file is only listed, with why). */
export const usablePanels = (list: readonly PanelEntry[] | undefined) => (list ?? []).flatMap((e) => ("panel" in e ? [{ key: panelKey(e), scope: e.scope, panel: e.panel }] : []));

// the view containers learn the panels from here (no import of this file there)
/** The panels with a place in the side bar: yours, and the project's you chose to show (IDE-195). */
export const shownPanels = (list: readonly PanelEntry[] | undefined, root: string | undefined) => usablePanels((list ?? []).filter((e) => isShown(root, e)));
viewSources.panels = () =>
  shownPanels(get().list, get().root)
    .slice(0, BAR_PANELS)
    .map((p) => ({ id: panelViewId(p.key), title: p.panel.title, home: "left" as const, movable: true }));

const post = async (sub: string, body: unknown, signal?: AbortSignal): Promise<Record<string, unknown>> => {
  let res: Response;
  try {
    res = await fetch(`/api/panels/${sub}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), ...(signal ? { signal } : {}) });
  } catch (e) {
    if ((e as Error).name === "AbortError") throw e;
    throw new Error("The app's server can't be reached. Check that the app is still running, then try again.");
  }
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new Error(typeof data.error === "string" ? data.error : `The app's server answered ${res.status}. Try again.`);
  return data;
};

let seq = 0;
/** Reads the panels of `root` (another project starts over). */
export async function loadPanels(root: string | undefined): Promise<void> {
  const mine = ++seq;
  if (!root) {
    set({ root: undefined, list: undefined, error: undefined, loading: false });
    return touchViews();
  }
  if (get().root !== root) set({ root, list: undefined, error: undefined });
  set({ loading: true });
  let list: PanelEntry[] | undefined;
  let error: string | undefined;
  try {
    const res = await fetch(`/api/panels?${new URLSearchParams({ path: root })}`, { cache: "no-store" });
    const body = (await res.json().catch(() => ({}))) as Partial<PanelFiles> & { error?: string };
    if (res.ok && Array.isArray(body.panels)) list = body.panels;
    else error = body.error ?? `The app's server answered ${res.status}. Try again.`;
  } catch {
    error = "The app's server can't be reached. Check that the app is still running, then try again.";
  }
  if (mine !== seq) return;
  set({ ...(list ? { list } : {}), error, loading: false });
  touchViews();
  if (list) tellOnce(root, list);
}

const titles = (es: readonly PanelEntry[]) => es.map((e) => ("panel" in e ? e.panel.title : e.name));
/** Once per project: its panels wait in Agents & flows until you show them. */
function tellOnce(root: string, list: readonly PanelEntry[]) {
  const waiting = toTell(root, list);
  if (!waiting.length) return;
  const names = titles(waiting);
  const words = waiting.length === 1 ? `This project has a panel: ${names[0]}.` : `This project has ${waiting.length} panels: ${names.slice(0, 3).join(", ")}${names.length > 3 ? ` and ${names.length - 3} more` : ""}.`;
  useExplorer.getState().notify(`${words} They are listed in Agents & flows.`, "info", { label: waiting.length === 1 ? "Show it" : "Show them", run: () => showProjectPanels(waiting.map(panelKey)) });
}

/** Gives the project's panels their place in the side bar and brings the first on screen. */
export function showProjectPanels(keys: readonly PanelKey[]) {
  const root = get().root;
  const es = keys.map(entryOf).filter((e): e is PanelEntry => !!e && e.scope === "project" && "panel" in e);
  if (!root || !es.length) return;
  setShown(root, es.map((e) => e.name), true);
  markSeen(root, es);
  touchViews();
  showPanelView(panelKey(es[0]!));
}
/** Takes a project's panel off the side bar; it stays listed. */
export function hidePanel(key: PanelKey) {
  const root = get().root;
  const e = entryOf(key);
  if (!root || !e || e.scope !== "project") return;
  setShown(root, [e.name], false);
  touchViews();
}

/** After this computer made or changed a panel: a project's one is shown, and counts as seen. */
function mine(root: string, scope: LibraryScope, name: string, show = true) {
  if (scope !== "project") return;
  const e = entryOf(panelKey({ scope, name }));
  if (!e) return;
  if (show) setShown(root, [name], true);
  markSeen(root, [e]);
  touchViews();
}

/** Where the New panel dialog was asked to put its panel. */
const placeAsked = (): Place | undefined => {
  const d = get().dialog;
  return d?.mode === "new" ? d.at : undefined;
};
/** Shows a panel just made: in the place it was asked for on a rail, else where such a panel lives. */
function showNew(key: PanelKey, at: Place | undefined) {
  if (at) moveViewTo(panelViewId(key), at);
  showPanelView(key);
}

/** A name no panel of that scope has: `my-day`, then `my-day-2`… */
export function freeName(title: string, taken: readonly string[]): string {
  const base = panelNameOf(title);
  if (!taken.includes(base)) return base;
  for (let i = 2; ; i++) if (!taken.includes(`${base}-${i}`)) return `${base}-${i}`;
}
const takenIn = (scope: LibraryScope) => (get().list ?? []).filter((e) => e.scope === scope).map((e) => e.name);

let asking: AbortController | undefined;
/** Stops the assistant; nothing is saved. */
export const stopMaking = () => asking?.abort();

/** How long a plugin has to say what its fields hold now before the assistant is asked without it. */
const HINTS_MS = 4000;
/**
 * What the assistant is told about the plugins that are on: their sources, and what some text fields hold
 * now (a tracker's statuses and projects), so "tickets in review" names the user's own status. Names only:
 * no ticket leaves the plugin for this.
 */
export async function pluginsTold(): Promise<{ sources: string[]; hints: Record<string, Record<string, string[]>> }> {
  const on = sourcesOn();
  const hints: Record<string, Record<string, string[]>> = {};
  await Promise.all(
    on.map(async (s) => {
      const got = await Promise.race([askSource(s.plugin!.id, s.plugin!.source, { where: {}, hints: true }), new Promise<undefined>((done) => setTimeout(() => done(undefined), HINTS_MS))]);
      if (got?.hints) hints[s.id] = got.hints;
    }),
  );
  return { sources: on.map((s) => s.id), hints };
}

async function draft(root: string, ask: string, engine: AgentEngine, panel?: Panel): Promise<Panel> {
  const model = engine === "claude" ? threadHooks.settings(root).model : useAssistants.getState().model[engine] || undefined;
  asking = new AbortController();
  const told = await pluginsTold();
  const data = await post("draft", { path: root, ask, engine, ...(model ? { model } : {}), ...(panel ? { panel } : {}), ...(told.sources.length ? told : {}) }, asking.signal);
  return data.panel as Panel;
}

/** A new panel as asked, saved and shown. True when it's there. */
export async function makePanel(ask: string, scope: LibraryScope, engine: AgentEngine, ready?: string): Promise<boolean> {
  const root = get().root;
  const words = ask.trim().slice(0, PANEL_LIMITS.ask);
  if (!root || !words || get().making) return false;
  // a ready-made panel was picked too: the assistant starts from it
  const from = ready ? readyPanel(ready, "panel", readySources()) : undefined;
  if (Array.isArray(from)) {
    set({ failed: `${from[0]}.` });
    return false;
  }
  const at = placeAsked();
  set({ making: { ask: words, by: nameOf(engine) }, failed: undefined });
  try {
    const got = await draft(root, words, engine, from);
    const panel: Panel = { ...got, name: freeName(got.title, takenIn(scope)) };
    await post("save", { path: root, scope, create: true, panel });
    await loadPanels(root);
    mine(root, scope, panel.name);
    set({ dialog: undefined });
    showNew(panelKey({ scope, name: panel.name }), at);
    return true;
  } catch (e) {
    if ((e as Error).name !== "AbortError") set({ failed: (e as Error).message });
    return false;
  } finally {
    set({ making: undefined });
  }
}

/** What a ready-made panel is made from: the app's sources and the trackers that are on (one that is off lists nothing). */
const readySources = () => [...catalogue().filter((x) => !x.plugin), ...sourcesOn()];
/** Whether a ready-made panel can be added now: one that lists tickets needs a ticket source that is on. */
export const readyUsable = (r: ReadyPanel): boolean => !r.tickets || !Array.isArray(readyPanel(r.id, "panel", readySources()));
export const readyPanels = (): readonly ReadyPanel[] => READY_PANELS;
/** Adds a ready-made panel as an ordinary panel, with no assistant; it is shown at once. Says what is wrong when it can't. */
export async function addReady(id: string, scope: LibraryScope): Promise<string | undefined> {
  const root = get().root;
  const ready = READY_PANELS.find((r) => r.id === id);
  if (!root || !ready) return "Open a project first.";
  const panel = readyPanel(id, freeName(ready.title, takenIn(scope)), readySources());
  if (Array.isArray(panel)) return `${panel[0]}.`;
  const at = placeAsked();
  try {
    await post("save", { path: root, scope, create: true, panel });
    await loadPanels(root);
    mine(root, scope, panel.name);
    set({ dialog: undefined });
    showNew(panelKey({ scope, name: panel.name }), at);
    return undefined;
  } catch (e) {
    return (e as Error).message;
  }
}

/** The panel changed as asked, saved in its place. */
export async function changePanel(key: PanelKey, ask: string, engine: AgentEngine): Promise<boolean> {
  const root = get().root;
  const e = entryOf(key);
  const words = ask.trim().slice(0, PANEL_LIMITS.ask);
  if (!root || !e || !("panel" in e) || !words || get().making) return false;
  set({ making: { ask: words, by: nameOf(engine) }, failed: undefined });
  try {
    const got = await draft(root, words, engine, e.panel);
    await post("save", { path: root, scope: e.scope, create: false, panel: { ...got, name: e.name } });
    await loadPanels(root);
    mine(root, e.scope, e.name, false);
    set({ dialog: undefined });
    return true;
  } catch (err) {
    if ((err as Error).name !== "AbortError") set({ failed: (err as Error).message });
    return false;
  } finally {
    set({ making: undefined });
  }
}

const notify = (text: string, kind: NoticeKind) => useExplorer.getState().notify(text, kind);

/** Another title; the file keeps its name, so the panel stays where it was put. */
export async function renamePanel(key: PanelKey, title: string): Promise<string | undefined> {
  const root = get().root;
  const e = entryOf(key);
  if (!root || !e || !("panel" in e)) return "This panel no longer exists.";
  try {
    await post("save", { path: root, scope: e.scope, create: false, panel: { ...e.panel, title: title.trim() } });
    await loadPanels(root);
    mine(root, e.scope, e.name, false);
    set({ dialog: undefined });
    return undefined;
  } catch (err) {
    return (err as Error).message;
  }
}

export async function duplicatePanel(key: PanelKey): Promise<void> {
  const root = get().root;
  const e = entryOf(key);
  if (!root || !e || !("panel" in e)) return;
  const title = `${e.panel.title} copy`.slice(0, PANEL_LIMITS.title);
  const name = freeName(title, takenIn(e.scope));
  try {
    await post("save", { path: root, scope: e.scope, create: true, panel: { ...e.panel, name, title } });
    await loadPanels(root);
    mine(root, e.scope, name);
    showPanelView(panelKey({ scope: e.scope, name }));
  } catch (err) {
    notify((err as Error).message, "failed");
  }
}

export async function deletePanel(key: PanelKey): Promise<string | undefined> {
  const root = get().root;
  const e = entryOf(key);
  if (!root || !e) return undefined;
  try {
    await post("delete", { path: root, scope: e.scope, name: e.name });
    if (e.scope === "project") forgetPanel(root, e.name);
    await loadPanels(root);
    set({ dialog: undefined });
    return undefined;
  } catch (err) {
    return (err as Error).message;
  }
}

/** Brings a panel on screen, wherever it lives. One past the side bar's room has no view: its place in Agents & flows says so. */
export function showPanelView(key: PanelKey) {
  const id = panelViewId(key);
  const root = get().root;
  const e = entryOf(key);
  // a project's panel takes its place in the side bar the first time you show it
  if (root && e?.scope === "project" && "panel" in e) {
    if (!isShown(root, e)) setShown(root, [e.name], true);
    markSeen(root, [e]);
    touchViews();
  }
  if (viewSources.panels().some((v) => v.id === id)) revealView(id);
  else notify(`Only the first ${BAR_PANELS} panels have a place in the side bar. Delete one you don't use to show this one.`, "warning");
}

/**
 * Puts a copy of a panel in the other place: the project's (`.claude/panels`, shared with the repository)
 * or yours. `move` takes the original away after the copy is saved, so nothing is lost if saving fails.
 */
async function copyTo(key: PanelKey, scope: LibraryScope, move: boolean): Promise<void> {
  const root = get().root;
  const e = entryOf(key);
  if (!root || !e || !("panel" in e) || e.scope === scope) return;
  const name = freeName(e.panel.title, takenIn(scope));
  try {
    await post("save", { path: root, scope, create: true, panel: { ...e.panel, name } });
    if (move) {
      await post("delete", { path: root, scope: e.scope, name: e.name });
      if (e.scope === "project") forgetPanel(root, e.name);
    }
    await loadPanels(root);
    mine(root, scope, name);
    showPanelView(panelKey({ scope, name }));
    notify(scope === "project" ? `${e.panel.title} is now in the project, in .claude/panels/${name}.json. Commit that file to share it.` : move ? `${e.panel.title} is now yours only. Commit the removed file to stop sharing it.` : `You have your own copy of ${e.panel.title}.`, "done");
  } catch (err) {
    notify((err as Error).message, "failed");
  }
}
export const sharePanel = (key: PanelKey) => copyTo(key, "project", true);
export const keepCopy = (key: PanelKey) => copyTo(key, "user", false);
export const stopSharing = (key: PanelKey) => copyTo(key, "user", true);

/** A panel as text, to paste into another project or a chat. */
export const panelClip = (key: PanelKey): string | undefined => {
  const p = panelOf(key);
  return p ? panelText(p) : undefined;
};
/** A pasted panel, saved for you after the server checked it as strictly as an assistant's answer. Says what is wrong when it can't. */
export async function pastePanel(text: string, scope: LibraryScope = "user", at?: Place): Promise<string | undefined> {
  const root = get().root;
  if (!root) return "Open a project first.";
  const v = panelAnswer(text.slice(0, PANEL_LIMITS.file));
  if (!v || typeof v !== "object" || Array.isArray(v)) return "What you copied isn't a panel. Copy one with Copy ▸ Panel, then paste again.";
  const o = v as Record<string, unknown>;
  const title = typeof o.title === "string" ? o.title : "Panel";
  const name = freeName(title, takenIn(scope));
  try {
    await post("save", { path: root, scope, create: true, panel: { ...o, name } });
    await loadPanels(root);
    mine(root, scope, name);
    showNew(panelKey({ scope, name }), at);
    return undefined;
  } catch (err) {
    return (err as Error).message;
  }
}

export const openPanelDialog = (dialog: PanelDialog | undefined) => set({ dialog, failed: undefined });

let started = false;
/** Called once (App): the panels follow the open project. */
export function startPanels(): () => void {
  if (started) return () => {};
  started = true;
  void loadPanels(useExplorer.getState().snapshot?.rootDir);
  const stop = useExplorer.subscribe((s, prev) => {
    if (s.snapshot?.rootDir !== prev.snapshot?.rootDir) void loadPanels(s.snapshot?.rootDir);
  });
  return () => {
    started = false;
    stop();
  };
}

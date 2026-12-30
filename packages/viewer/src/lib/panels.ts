import type { AgentEngine, LibraryScope } from "@pervidere/schema";
import { type Panel, type PanelEntry, type PanelFiles, PANEL_LIMITS, panelNameOf } from "@pervidere/schema/panels";
import { create } from "zustand";
import { useExplorer, type TreeView } from "../store.ts";
import { threadHooks } from "./agent.ts";
import { nameOf, useAssistants } from "./assistants.ts";
import { sourcesOn } from "./panelCatalogue.ts";
import { askSource } from "./pluginSources.ts";
import { revealView, touchViews } from "./viewContainers.ts";
import { viewSources } from "./viewLayout.ts";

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

export type PanelDialog = { mode: "new" } | { mode: "change"; key: PanelKey } | { mode: "rename"; key: PanelKey } | { mode: "delete"; key: PanelKey };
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
viewSources.panels = () =>
  usablePanels(get().list)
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
export async function makePanel(ask: string, scope: LibraryScope, engine: AgentEngine): Promise<boolean> {
  const root = get().root;
  const words = ask.trim().slice(0, PANEL_LIMITS.ask);
  if (!root || !words || get().making) return false;
  set({ making: { ask: words, by: nameOf(engine) }, failed: undefined });
  try {
    const got = await draft(root, words, engine);
    const panel: Panel = { ...got, name: freeName(got.title, takenIn(scope)) };
    await post("save", { path: root, scope, create: true, panel });
    await loadPanels(root);
    set({ dialog: undefined });
    showPanelView(panelKey({ scope, name: panel.name }));
    return true;
  } catch (e) {
    if ((e as Error).name !== "AbortError") set({ failed: (e as Error).message });
    return false;
  } finally {
    set({ making: undefined });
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
    set({ dialog: undefined });
    return true;
  } catch (err) {
    if ((err as Error).name !== "AbortError") set({ failed: (err as Error).message });
    return false;
  } finally {
    set({ making: undefined });
  }
}

const notify = (text: string) => useExplorer.getState().notify(text);

/** Another title; the file keeps its name, so the panel stays where it was put. */
export async function renamePanel(key: PanelKey, title: string): Promise<string | undefined> {
  const root = get().root;
  const e = entryOf(key);
  if (!root || !e || !("panel" in e)) return "This panel no longer exists.";
  try {
    await post("save", { path: root, scope: e.scope, create: false, panel: { ...e.panel, title: title.trim() } });
    await loadPanels(root);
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
    showPanelView(panelKey({ scope: e.scope, name }));
  } catch (err) {
    notify((err as Error).message);
  }
}

export async function deletePanel(key: PanelKey): Promise<string | undefined> {
  const root = get().root;
  const e = entryOf(key);
  if (!root || !e) return undefined;
  try {
    await post("delete", { path: root, scope: e.scope, name: e.name });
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
  if (viewSources.panels().some((v) => v.id === id)) revealView(id);
  else notify(`Only the first ${BAR_PANELS} panels have a place in the side bar. Delete one you don't use to show this one.`);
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

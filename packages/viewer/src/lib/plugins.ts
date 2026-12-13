import { setContributedThemes, type AppTheme } from "@rae/design-system";
import type { PluginInfo, PluginList } from "@rae/schema/plugins";
import { create } from "zustand";
import { useExplorer } from "../store.ts";
import { editorWatchers, session } from "./codeEditorSession.ts";
import { fileFacet } from "./codeMirror.ts";
import { useCodeEditor } from "./codeEditor.ts";
import { editorLanguage } from "./editorThemes.ts";
import { userBusy } from "./followClaude.ts";
import { type ActiveEditor, allowNotice, type EditorAdapter, invokeCommand, LIMITS, noticeTiming, sendEvent, startPlugin, statusDelay, stopPlugin } from "./pluginHost.ts";
import { assignLanguages, languageEvents, type LanguageInput, setPluginLanguages } from "./pluginLanguages.ts";
import { type Consent, type Consents, pluginLanguageInputs, pluginState, type PluginStateName, pluginThemes, shouldPauseCode, STARTING_CLEAR_MS, STARTING_KEY } from "./pluginRules.ts";
import { readSetting, writeSetting } from "./settings.ts";
import { parseSnippets, setPluginSnippets, type SnippetDef } from "./pluginSnippets.ts";

/*
 * Plugins in the viewer (F1–F8): the list from /api/plugins, the user's consents (`rae.plugins`),
 * the master switch (`rae.pluginsOff`), and what the plugins that are on add: themes
 * (design-system), languages (pluginLanguages.ts), and, for code plugins, a sandbox each
 * (pluginHost.ts) whose commands, menu entries, status items and notices land here. Started from
 * main.tsx (A3) once the app is up; the app never waits for it.
 */

export type RuntimeState = { status: "starting" | "running" | "failed"; reason?: string };

interface PluginsState {
  list?: PluginList;
  loading: boolean;
  error?: string;
  consents: Consents;
  masterOff: boolean;
  /** A20: code plugins not started because the app closed while starting them. */
  paused: boolean;
  runtime: Record<string, RuntimeState>;
  /** Messages over the size limit, and plugin notices not shown, per plugin (the Plugins page's only counts). */
  dropped: Record<string, { messages: number; notices: number }>;
  /** Warnings the viewer found (themes, grammars, extensions), per plugin. */
  found: Record<string, string[]>;
  /** A language the breaker turned off (A11c), per plugin. */
  slow: Record<string, string>;
  /** The status items' texts: `<plugin>/<item>` → text. */
  status: Record<string, string>;
}

const CONSENTS = "rae.plugins";
const MASTER = "rae.pluginsOff";

export const usePlugins = create<PluginsState>(() => ({
  loading: false,
  consents: readSetting<Consents>(CONSENTS, {}),
  masterOff: readSetting(MASTER, false),
  paused: false,
  runtime: {},
  dropped: {},
  found: {},
  slow: {},
  status: {},
}));

const set = usePlugins.setState;
const get = usePlugins.getState;

/** A plugin's state as the page shows it (consent + listing + what its sandbox did). */
export function stateOf(info: PluginInfo, s: Pick<PluginsState, "consents" | "runtime" | "paused"> = get()): { state: PluginStateName | "starting" | "running" | "failed" | "paused"; reason?: string } {
  const base = pluginState(info, s.consents[info.id]);
  if (base.state !== "run") return base;
  if (s.paused) return { state: "paused" };
  const r = s.runtime[info.id];
  return r ? { state: r.status, reason: r.reason } : { state: "starting" };
}

const running = (info: PluginInfo) => stateOf(info).state === "running";
const plugins = () => get().list?.plugins ?? [];

// ── The editor, as plugins see it ────────────────────────────────────────────────────────────────

const editor: EditorAdapter = {
  active(): ActiveEditor | null {
    const view = session.current?.view;
    if (!view) return null;
    const file = view.state.facet(fileFacet);
    const sel = view.state.selection.main;
    return { file, language: editorLanguage(file) ?? "text", lineCount: view.state.doc.lines, readOnly: view.state.readOnly, selection: { from: sel.from, to: sel.to, text: view.state.sliceDoc(sel.from, sel.to).slice(0, LIMITS.writeBytes) } };
  },
  text: () => session.current?.view.state.doc.toString() ?? null,
  replace(text) {
    const view = session.current?.view;
    if (view) view.dispatch(view.state.replaceSelection(text), { userEvent: "input.plugin", scrollIntoView: true });
  },
};

const watching = new Set<string>();
let editorTimer: ReturnType<typeof setTimeout> | undefined;
function editorChanged() {
  clearTimeout(editorTimer);
  editorTimer = setTimeout(() => {
    const a = editor.active();
    for (const id of watching) sendEvent(id, a);
  }, LIMITS.editorDebounceMs);
}
editorWatchers.add(() => watching.size && editorChanged());
useCodeEditor.subscribe((s, prev) => {
  if (watching.size && (s.active !== prev.active || s.tabs !== prev.tabs)) editorChanged();
});

// ── Notices, status items: the calm budget (D13) ─────────────────────────────────────────────────

const noticeLog = new Map<string, number[]>();
let held: { text: string; since: number; plugin: string } | undefined;
let heldTimer: ReturnType<typeof setTimeout> | undefined;
let pluginNotice: string | undefined;
let appNoticeAt: number | undefined;
useExplorer.subscribe((s, prev) => {
  if (s.notice && s.notice !== prev.notice && s.notice !== pluginNotice) appNoticeAt = Date.now();
});

const countDropped = (id: string, key: "messages" | "notices") => set((s) => ({ dropped: { ...s.dropped, [id]: { ...(s.dropped[id] ?? { messages: 0, notices: 0 }), [key]: (s.dropped[id]?.[key] ?? 0) + 1 } } }));

function flushHeld() {
  clearTimeout(heldTimer);
  if (!held) return;
  const now = Date.now();
  const t = noticeTiming({ now, since: held.since, busy: userBusy(now), appNoticeAt });
  if (t === "drop") {
    countDropped(held.plugin, "notices");
    held = undefined;
  } else if (t === "show") {
    pluginNotice = held.text;
    useExplorer.getState().notify(held.text);
    held = undefined;
  } else heldTimer = setTimeout(flushHeld, 300);
}

function pluginNotify(info: PluginInfo, message: string) {
  const now = Date.now();
  const log = noticeLog.get(info.id) ?? [];
  if (!allowNotice(log, now)) return countDropped(info.id, "notices");
  noticeLog.set(info.id, [...log.filter((t) => now - t < 30_000), now]);
  if (held) countDropped(held.plugin, "notices");
  held = { text: `${info.manifest!.name}: ${message}`, since: now, plugin: info.id };
  flushHeld();
}

/** The app's own notice about plugins (D9): never held, with "Open plugins". */
export const openPluginsPage = () => useExplorer.getState().setSettingsOpen(true, "Plugins");
const appNotify = (message: string) => useExplorer.getState().notify(message, { label: "Open plugins", run: openPluginsPage });

const statusApplied = new Map<string, number>();
const statusTimers = new Map<string, ReturnType<typeof setTimeout>>();
function setStatus(key: string, text: string | null) {
  clearTimeout(statusTimers.get(key));
  const apply = () => {
    statusApplied.set(key, Date.now());
    set((s) => {
      const status = { ...s.status };
      if (text) status[key] = text;
      else delete status[key];
      return { status };
    });
  };
  const wait = statusDelay(statusApplied.get(key) ?? 0, Date.now());
  if (wait) statusTimers.set(key, setTimeout(apply, wait));
  else apply();
}

function storageOf(id: string) {
  const key = `rae.pluginData:${id}`;
  return {
    get: (k: string) => readSetting<Record<string, unknown>>(key, {})[k],
    set: (k: string, v: unknown) => {
      const next = { ...readSetting<Record<string, unknown>>(key, {}), [k]: v };
      if (JSON.stringify(next).length > LIMITS.storageBytes) return false;
      writeSetting(key, next);
      return true;
    },
  };
}

// ── Applying the list ────────────────────────────────────────────────────────────────────────────

const failedOnce = new Set<string>();
const startedFor = new Map<string, string>();
let startingTimer: ReturnType<typeof setTimeout> | undefined;

async function start(info: PluginInfo) {
  const m = info.manifest!;
  const consent = get().consents[info.id]!;
  startedFor.set(info.id, info.integrity);
  set((s) => ({ runtime: { ...s.runtime, [info.id]: { status: "starting" } } }));
  let code: { code: string; integrity: string };
  try {
    const res = await fetch(`/api/plugins/code?id=${encodeURIComponent(info.id)}`);
    const body = (await res.json()) as { code?: unknown; integrity?: unknown; error?: string };
    if (!res.ok || typeof body.code !== "string" || typeof body.integrity !== "string") throw new Error(body.error ?? `HTTP ${res.status}`);
    code = { code: body.code, integrity: body.integrity };
  } catch (e) {
    return markFailed(info, `Couldn't read its code: ${(e as Error).message}`);
  }
  // the integrity of the code actually read (A14): changed since the consent → review
  if (code.integrity !== consent.integrity || startedFor.get(info.id) !== info.integrity) {
    set((s) => ({ runtime: { ...s.runtime, [info.id]: undefined as unknown as RuntimeState } }));
    return void load();
  }
  const registered = new Set<string>();
  startPlugin({
    id: info.id,
    version: m.version,
    code: code.code,
    ctx: {
      plugin: { id: info.id, name: m.name, permissions: consent.permissions.filter((p) => (m.permissions ?? []).includes(p)), commands: new Set((m.contributes?.commands ?? []).map((c) => c.id)), statusItems: new Set((m.contributes?.statusItems ?? []).map((s) => s.id)) },
      editor,
      registered,
      setStatus: (id, text) => setStatus(`${info.id}/${id}`, text),
      notify: (msg) => pluginNotify(info, msg),
      appNotice: (msg) => useExplorer.getState().notify(msg),
      watch: () => {
        watching.add(info.id);
        editorChanged();
      },
      storage: storageOf(info.id),
    },
    onRunning: () => set((s) => ({ runtime: { ...s.runtime, [info.id]: { status: "running" } } })),
    onFailed: (reason) => markFailed(info, reason),
    onDropped: () => countDropped(info.id, "messages"),
  });
}

function markFailed(info: PluginInfo, reason: string) {
  stopRuntime(info.id);
  set((s) => ({ runtime: { ...s.runtime, [info.id]: { status: "failed", reason } } }));
  if (!failedOnce.has(info.id)) {
    failedOnce.add(info.id);
    const name = info.manifest?.name ?? info.id;
    const text = reason.startsWith("Stopped: ") ? `${name} stopped: ${reason.slice(9)}` : reason.startsWith("Didn't start") ? `${name} didn't start${reason.slice(12)}` : `${name}: ${reason}`;
    appNotify(text.endsWith(".") ? text : `${text}.`);
  }
}

function stopRuntime(id: string) {
  stopPlugin(id);
  watching.delete(id);
  startedFor.delete(id);
  set((s) => {
    const status = Object.fromEntries(Object.entries(s.status).filter(([k]) => !k.startsWith(`${id}/`)));
    return { status };
  });
}

/** What the plugins that are on add, applied; code plugins started or stopped to match. */
function apply() {
  const s = get();
  const list = plugins();
  const found: Record<string, string[]> = {};
  const themes: AppTheme[] = [];
  const langs: LanguageInput[] = [];
  const snippets: { language: string; snippets: SnippetDef[] }[] = [];
  const active = s.masterOff ? [] : list.filter((p) => ["on", "run"].includes(pluginState(p, s.consents[p.id]).state));
  for (const p of active) {
    const t = pluginThemes(p);
    themes.push(...t.themes);
    const l = pluginLanguageInputs(p);
    langs.push(...l.languages);
    found[p.id] = [...t.warnings, ...l.warnings];
    for (const sn of p.manifest!.contributes?.snippets ?? []) {
      const r = parseSnippets(p.files.find((f) => f.path === sn.path)?.text ?? "", p.manifest!.name);
      snippets.push({ language: sn.language, snippets: r.snippets });
      found[p.id]!.push(...r.warnings);
    }
  }
  const assigned = assignLanguages(langs);
  for (const w of assigned.warnings) (found[w.plugin] ??= []).push(w.message);
  setContributedThemes(themes);
  setPluginLanguages(assigned.accepted);
  setPluginSnippets(snippets);
  set({ found });
  // code: stop what shouldn't run, start what should
  const shouldRun = new Set(active.filter((p) => pluginState(p, s.consents[p.id]).state === "run" && !s.paused).map((p) => p.id));
  for (const id of [...startedFor.keys()]) if (!shouldRun.has(id) || startedFor.get(id) !== list.find((p) => p.id === id)?.integrity) stopRuntime(id);
  for (const id of Object.keys(s.runtime)) if (!shouldRun.has(id)) set((st) => ({ runtime: Object.fromEntries(Object.entries(st.runtime).filter(([k]) => k !== id)) }));
  const toStart = list.filter((p) => shouldRun.has(p.id) && !startedFor.has(p.id) && get().runtime[p.id]?.status !== "failed");
  if (toStart.length) {
    // A20: marked while starting; cleared once every code plugin settled, after 10 s
    writeSetting(STARTING_KEY, Date.now());
    clearTimeout(startingTimer);
    const settle = () => {
      const r = get().runtime;
      if ([...startedFor.keys()].some((id) => r[id]?.status === "starting")) startingTimer = setTimeout(settle, 1000);
      else writeSetting(STARTING_KEY, undefined);
    };
    startingTimer = setTimeout(settle, STARTING_CLEAR_MS);
    for (const p of toStart) void start(p);
  }
}

let loaded = false;
/** Reads the plugins folder again (the page's Reload); the old list stays until the new one arrives. */
export async function load() {
  set({ loading: true });
  try {
    const res = await fetch("/api/plugins", { cache: "no-store" });
    const body = (await res.json()) as PluginList & { error?: string };
    if (!res.ok || !Array.isArray(body.plugins)) throw new Error(body.error ?? `HTTP ${res.status}`);
    set({ list: body, error: undefined, loading: false });
  } catch (e) {
    set({ error: (e as Error).message, loading: false });
    return;
  }
  loaded = true;
  apply();
}

function saveConsents(consents: Consents) {
  writeSetting(CONSENTS, consents);
  set({ consents });
  apply();
}

/** Turns a plugin on (a code plugin: with the consent the dialog gave, its integrity and permissions) or off. */
export function setOn(id: string, on: boolean) {
  const info = plugins().find((p) => p.id === id);
  if (!info?.manifest) return;
  const c = get().consents;
  if (!on) return saveConsents({ ...c, [id]: { ...(c[id] ?? { integrity: info.integrity, permissions: [] }), on: false } });
  const consent: Consent = { on: true, integrity: info.integrity, permissions: [...(info.manifest.permissions ?? [])] };
  failedOnce.delete(id);
  set((s) => ({ runtime: Object.fromEntries(Object.entries(s.runtime).filter(([k]) => k !== id)) }));
  saveConsents({ ...c, [id]: consent });
}

/** POSTs to /api/plugins/<op>: the server's answer, or its error. */
async function post(op: "install" | "remove", body: unknown): Promise<{ status: number; error?: string }> {
  try {
    const res = await fetch(`/api/plugins/${op}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const b = (await res.json().catch(() => ({}))) as { error?: unknown };
    return { status: res.status, ...(res.ok ? {} : { error: typeof b.error === "string" ? b.error : `HTTP ${res.status}` }) };
  } catch (e) {
    return { status: 0, error: (e as Error).message };
  }
}

/** Installs a plugin folder's files (F3): always off; a replaced code plugin needs review again. */
export async function install(id: string, files: { path: string; text: string }[], replace = false) {
  const r = await post("install", { id, files, replace });
  if (!r.error) {
    const c = get().consents;
    if (c[id]) saveConsents({ ...c, [id]: { ...c[id]!, on: false } });
    await load();
  }
  return r;
}

/** Removes a plugin's folder, its consent and the data it saved (F3, A21). */
export async function remove(id: string) {
  const r = await post("remove", { id });
  if (!r.error) {
    const c = { ...get().consents };
    delete c[id];
    writeSetting(`rae.pluginData:${id}`, undefined);
    saveConsents(c);
    await load();
  }
  return r;
}

/** Restart a failed code plugin. */
export function restart(id: string) {
  failedOnce.delete(id);
  set((s) => ({ runtime: Object.fromEntries(Object.entries(s.runtime).filter(([k]) => k !== id)) }));
  apply();
}

/** The master switch: nothing applied or started while on; off again brings everything back. */
export function setMasterOff(off: boolean) {
  writeSetting(MASTER, off);
  set({ masterOff: off });
  apply();
}

/** D6: start the paused code plugins now (through the normal A20 path). */
export function resume() {
  writeSetting(STARTING_KEY, undefined);
  set({ paused: false });
  apply();
}

// ── Contribution points (F8) ─────────────────────────────────────────────────────────────────────

/** The running plugins' commands for the palette: "<Plugin>: <title>", detail "plugin" (D10, A18). */
export function pluginCommands(): { id: string; label: string; detail: string; run: () => void }[] {
  return plugins()
    .filter(running)
    .flatMap((p) => (p.manifest!.contributes?.commands ?? []).map((c) => ({ id: `plugin.${p.id}.${c.id}`, label: `${p.manifest!.name}: ${c.title}`, detail: "plugin", run: () => invokeCommand(p.id, c.id, true) })));
}

/** The running plugins' editor menu entries that apply to a file (D11). */
export function pluginMenuEntries(file: string): { key: string; label: string; hint: string; run: () => void }[] {
  const lang = editorLanguage(file);
  return plugins()
    .filter(running)
    .flatMap((p) => {
      const m = p.manifest!;
      return (m.contributes?.menus?.["editor/context"] ?? [])
        .filter((e) => !e.languages || (lang !== undefined && e.languages.includes(lang)))
        .map((e) => ({ key: `${p.id}.${e.command}`, label: m.contributes?.commands?.find((c) => c.id === e.command)?.title ?? e.command, hint: m.name, run: () => invokeCommand(p.id, e.command, true) }));
    });
}

/** The status items with text, in plugin id order (D12). */
export function statusItemsOf(s: Pick<PluginsState, "list" | "status">): { key: string; plugin: string; text: string; run?: () => void }[] {
  return (s.list?.plugins ?? []).flatMap((p) =>
    (p.manifest?.contributes?.statusItems ?? []).flatMap((it) => {
      const text = s.status[`${p.id}/${it.id}`];
      return text ? [{ key: `${p.id}/${it.id}`, plugin: p.manifest!.name, text, ...(it.command ? { run: () => invokeCommand(p.id, it.command!, true) } : {}) }] : [];
    }),
  );
}

// ── Start ────────────────────────────────────────────────────────────────────────────────────────

languageEvents.failed = (lang) => {
  set((s) => ({ slow: { ...s.slow, [lang.plugin.id]: `${lang.label} highlighting is off: too slow on ${useCodeEditor.getState().active ?? "a file"}. Turn the plugin off and on to try again.` } }));
  appNotify(`${lang.label} highlighting was turned off: too slow on ${useCodeEditor.getState().active ?? "a file"}.`);
};

/** Called once from main.tsx (A3): the crash-loop check, then the list once the app is idle. */
export function startPlugins() {
  if (loaded) return;
  if (shouldPauseCode(readSetting<unknown>(STARTING_KEY, null))) {
    set({ paused: true });
    appNotify("Plugins with code were paused because the app closed while starting them.");
  }
  const go = () => void load();
  if (typeof requestIdleCallback === "function") requestIdleCallback(go, { timeout: 2000 });
  else setTimeout(go, 0);
}

import type { GitOverview } from "@pervidere/schema";
import { viewSources } from "./viewLayout.ts";
import { allowedUrl, type BranchIssue, linkHostsOf, type PluginHostSlot, type PluginInfo, type PluginManifest, type PluginSecretDecl, type PluginViewDecl, type SecretBackend, slotOf } from "@pervidere/schema/plugins";
import { create } from "zustand";
import { isPluginTreeView, useExplorer } from "../store.ts";
import { currentEngine, useAgent } from "./agent.ts";
import { nameOf, TOOL_NAME, toolStatus } from "./assistants.ts";
import { refreshGitStatus } from "./gitStatus.ts";
import { type CallResult, type HostCtx, invokeCommand, LIMITS, no, ok, sendFilter, sendOpen, sendSearch, sendSecrets } from "./pluginHost.ts";
import { load, stateOf, usePlugins } from "./plugins.ts";
import { closeTabs, type Detail, docKey, type DocState, filterValues, findRow, NO_TABS, openTab, pickedValues, putCapped, readTabs, RESET_FILTERS, savedTabs, withSavedUrls, type TabHead, usePluginViews, type ViewFilter, type ViewMessage, type ViewState, type ViewTabs, VIEW_LIMITS, viewDelay } from "./pluginViews.ts";
import { readSetting, writeSetting } from "./settings.ts";
import { rememberTickets } from "./ticketLinks.ts";
import { cancelDraft, draftDone, useThreads } from "./threads.ts";

/*
 * Host API v2 in the page (spec F2–F6, design §1–§5, §14–§18): the adapters a running plugin's
 * `handleCall` reaches (network through /api/plugins/fetch, secrets by reference, views, git,
 * threads), the dialogs they open, the side views' filters, and the plugin workspace's ticket tabs
 * and documents. Calm: nothing here polls; every request follows a user's action or a plugin's start.
 */

const FILTERS_KEY = "pervidere.pluginFilters";
const TABS_KEY = "pervidere.pluginTabs";
const SPACE_KEY = "pervidere.pluginWorkspace";

export const viewKeyOf = (plugin: string, view: string) => `${plugin}/${view}`;
export const treeViewOf = (key: string) => `plugin:${key}` as const;
export const splitKey = (key: string) => {
  const i = key.indexOf("/");
  return { plugin: key.slice(0, i), view: key.slice(i + 1) };
};
const root = () => useExplorer.getState().snapshot?.rootDir;
/** What the bridge sends to a plugin's worker (tests swap these; there is no sandbox under bun). */
export const bridgeIo = { sendOpen, sendFilter, sendSearch, sendSecrets };
const infoOf = (id: string) => usePlugins.getState().list?.plugins.find((p) => p.id === id);
const running = (id: string) => {
  const info = infoOf(id);
  return !!info && stateOf(info).state === "running";
};

// ── Dialogs ──────────────────────────────────────────────────────────────────────────────────────

export interface SecretAsk {
  plugin: string;
  name: string;
  version: string;
  /** The integrity the user consented to (undefined: no consent, so the save is refused). */
  integrity: string | undefined;
  decl: PluginSecretDecl;
  links: string[];
  replace: boolean;
  /** A `userHost` secret's slot (the dialog draws the site field). */
  slot?: PluginHostSlot;
  /** Replace: the saved site and user name, from `GET /secrets` only, never from the plugin (A2). */
  site?: string;
  username?: string;
  resolve: (saved: boolean) => void;
}
export interface BranchAsk {
  plugin: string;
  pluginName: string;
  dir: string;
  name: string;
  from?: string;
  head?: string;
  dirty?: boolean;
  issue?: BranchIssue;
  /**
   * Refused before anything ran (the branch exists, the project isn't in git): the dialog still opens
   * and shows it (design §4), so a user's click never ends in silence; closing it tells the plugin.
   */
  refusal?: { code: "exists" | "busy"; text: string };
  resolve: (r: CallResult) => void;
}
interface PluginUi {
  secret?: SecretAsk;
  branch?: BranchAsk;
  /** Per plugin: where its secrets are kept, which are set, and a slot / basic secret's saved site and user name. */
  secrets: Record<string, SecretsState>;
  /** The toolbar's last `GET /api/git` for the project on screen (the branch ↔ ticket links). */
  git?: { dir: string; overview: GitOverview };
  /** Bumped after the app changed the branch: the toolbar reads git again. */
  gitTick: number;
}
export interface SecretsState {
  backend: SecretBackend;
  set: Record<string, boolean>;
  saved: Record<string, { host?: string; username?: string }>;
}
export const usePluginUi = create<PluginUi>(() => ({ secrets: {}, gitTick: 0 }));

/** The hosts the user saved for a plugin's slots (valid ones only: the server checked them, A5). */
export const savedHostsOf = (id: string, st: Record<string, SecretsState> = usePluginUi.getState().secrets): string[] => [...new Set(Object.values(st[id]?.saved ?? {}).flatMap((s) => (s.host ? [s.host] : [])))];
/** Where a plugin's links may go (A4): `links` + `network.hosts` + its saved site. One helper for every page call site. */
export const linkHostsFor = (info: PluginInfo | undefined, st?: Record<string, SecretsState>): string[] => linkHostsOf(info?.manifest, info ? savedHostsOf(info.id, st) : []);
/** What a plugin's `net.fetch` may reach, checked on the page first: `network.hosts` + its saved site. */
export const netHostsFor = (info: PluginInfo): string[] => [...(info.manifest?.network?.hosts ?? []), ...savedHostsOf(info.id)];

/**
 * Where the page loads a ticket's picture, video or recording: the app's /api/plugins/media, which adds the
 * plugin's secret for that site (Bart 2026-12-15). Only the plugin's network hosts and saved site; else undefined.
 */
export function mediaSrcFor(info: PluginInfo, url: string): string | undefined {
  if (!info.integrity || !allowedUrl(url, netHostsFor(info))) return undefined;
  return `/api/plugins/media?${new URLSearchParams({ id: info.id, integrity: info.integrity, url })}`;
}

async function postJson(url: string, body: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
  try {
    const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    return { status: res.status, body: ((await res.json().catch(() => ({}))) ?? {}) as Record<string, unknown> };
  } catch (e) {
    return { status: 0, body: { error: (e as Error).message, code: "network" } };
  }
}

/** Reads a plugin's secrets' state (`GET /api/plugins/secrets`): names and set/not set, never values. */
export async function loadSecrets(id: string) {
  try {
    const res = await fetch(`/api/plugins/secrets?id=${encodeURIComponent(id)}`, { cache: "no-store" });
    const b = (await res.json()) as { backend?: SecretBackend; secrets?: { name: string; set: boolean; host?: unknown; username?: unknown }[] };
    if (!res.ok || !b.backend) return undefined;
    const text = (x: unknown) => (typeof x === "string" && x ? x : undefined);
    const before = usePluginUi.getState().secrets[id]?.saved;
    const v: SecretsState = {
      backend: b.backend,
      set: Object.fromEntries((b.secrets ?? []).map((s) => [s.name, s.set])),
      saved: Object.fromEntries((b.secrets ?? []).filter((s) => s.set && (text(s.host) || text(s.username))).map((s) => [s.name, { ...(text(s.host) ? { host: text(s.host) } : {}), ...(text(s.username) ? { username: text(s.username) } : {}) }])),
    };
    usePluginUi.setState((s) => ({ secrets: { ...s.secrets, [id]: v } }));
    // a slot site replaced or forgotten: the old site's tickets go (their keys mean other issues on the new one, impl review N2)
    if (before && Object.entries(before).some(([name, b]) => b.host && b.host !== v.saved[name]?.host)) dropPluginTabs(id);
    restoreTabUrls(id);
    return v;
  } catch {
    return undefined;
  }
}

/** Saves a secret's value (the dialog's Save), with a slot secret's site and a basic secret's user name: the server keeps them; the page never does. */
export async function saveSecret(info: PluginInfo, name: string, value: string, integrity: string | undefined, extra: { host?: string; username?: string } = {}): Promise<{ error?: string; changed?: boolean; field?: "host" | "username" }> {
  const changed = { error: `${info.manifest?.name ?? info.id} changed since you allowed it. Review it in Settings › Plugins.`, changed: true };
  // the integrity the user consented to (spec §3, §7.2), never the list's latest: a plugin changed on
  // disk gets the server's 409
  if (!integrity) return changed;
  const r = await postJson("/api/plugins/secrets/set", { id: info.id, integrity, name, value, ...(extra.host !== undefined ? { host: extra.host } : {}), ...(extra.username !== undefined ? { username: extra.username } : {}) });
  if (r.status === 409) {
    void load();
    return changed;
  }
  if (r.status !== 200) {
    const m = typeof r.body.error === "string" ? r.body.error : `HTTP ${r.status}`;
    const noun = info.manifest?.secrets?.find((s) => s.id === name)?.scheme === "basic" ? "token" : "key";
    // a site or user name the server refused: its sentence goes under that field (design §1)
    if (r.status === 400 && (r.body.field === "host" || r.body.field === "username")) return { error: m, field: r.body.field };
    return { error: r.status === 500 || m.startsWith("Couldn't") ? m : `Couldn't save the ${noun}: ${m}` };
  }
  await loadSecrets(info.id);
  // the plugin refreshes on this, whoever saved it (its own Set, or Settings' Set… / Replace…)
  bridgeIo.sendSecrets(info.id, name);
  return {};
}

/** Forget: the server's error (a keychain delete that failed) comes back for the line to show. */
export async function forgetSecret(id: string, name: string): Promise<string | undefined> {
  const r = await postJson("/api/plugins/secrets/delete", { id, name });
  await loadSecrets(id);
  if (r.status === 200) {
    bridgeIo.sendSecrets(id, name);
    return undefined;
  }
  const m = typeof r.body.error === "string" ? r.body.error : `HTTP ${r.status}`;
  return m.startsWith("Couldn't") ? m : `Couldn't forget it: ${m}`;
}

/** Opens the secret dialog (Settings' Set… / Replace…, or a plugin's `secrets.request`). */
export async function askSecret(info: PluginInfo, decl: PluginSecretDecl): Promise<boolean> {
  const m = info.manifest!;
  if (usePluginUi.getState().secret) return false;
  // a slot / basic secret prefills from the server's state, so it waits for it once (A2)
  // (always the fresh state for those: the site may have changed in another window, code review N5)
  const known = usePluginUi.getState().secrets[info.id];
  const loading = loadSecrets(info.id);
  const st = decl.userHost || decl.scheme ? ((await loading) ?? known) : known;
  if (usePluginUi.getState().secret) return false;
  const saved = st?.set[decl.id] ? st.saved[decl.id] : undefined;
  return new Promise((resolve) => {
    const set = usePluginUi.getState().secrets[info.id]?.set[decl.id] ?? false;
    usePluginUi.setState({
      secret: {
        plugin: info.id,
        name: m.name,
        version: m.version,
        integrity: usePlugins.getState().consents[info.id]?.integrity,
        decl,
        links: linkHostsFor(info),
        replace: set,
        ...(slotOf(m, decl) ? { slot: slotOf(m, decl) } : {}),
        ...(saved?.host ? { site: saved.host } : {}),
        ...(saved?.username ? { username: saved.username } : {}),
        resolve: (saved) => {
          usePluginUi.setState({ secret: undefined });
          resolve(saved);
        },
      },
    });
  });
}

/** A git error answer in the Create branch? dialog's words (design §4). */
export const branchErrorText = (code: unknown, message: string) => (code === "exists" || code === "busy" || code === "thread" || code === "not_repo" || message.startsWith("Couldn't") ? message : `Couldn't create the branch: ${message}`);

/** POST /api/git/branch for the dialog: on success the app's notice, git refreshed, the plugin told. */
export async function createBranchNow(ask: BranchAsk): Promise<{ error?: string; retry?: boolean }> {
  const r = await postJson("/api/git/branch", { path: ask.dir, name: ask.name, ...(ask.issue ? { issue: ask.issue } : {}) });
  if (r.status !== 200) {
    const m = typeof r.body.error === "string" ? r.body.error : `HTTP ${r.status}`;
    return { error: branchErrorText(r.body.code, m), retry: r.body.code === "busy" };
  }
  useExplorer.getState().notify(`Switched to a new branch ${ask.name}`);
  usePluginUi.setState((s) => ({ gitTick: s.gitTick + 1, branch: undefined }));
  void refreshGitStatus();
  ask.resolve(ok({ created: true, branch: ask.name }));
  return {};
}

/**
 * Start work in a new worktree (Projects panel, board 3): POST /api/git/worktree with the ticket link,
 * then the new folder opens and the plugin hears `{ created, branch, dir }`.
 */
export async function createWorktreeNow(ask: BranchAsk): Promise<{ error?: string; retry?: boolean }> {
  const { createWorktree, refreshProjects } = await import("./projectsPanel.ts");
  const r = await createWorktree(ask.dir, ask.name, ask.issue ? { issue: ask.issue } : {});
  if (r.error || !r.dir) return { error: branchErrorText(r.code, r.error ?? "no folder"), retry: r.code === "busy" };
  useExplorer.getState().notify(`Created the worktree ${ask.name}${ask.issue ? ` for ${ask.issue.kicker}` : ""}`);
  usePluginUi.setState((s) => ({ gitTick: s.gitTick + 1, branch: undefined }));
  ask.resolve(ok({ created: true, branch: ask.name, dir: r.dir }));
  const { switchTo, useOpenProjects } = await import("./openProjects.ts");
  void refreshProjects(useOpenProjects.getState().order);
  await switchTo(r.dir);
  return {};
}

/** Attaches a ticket to a branch that exists, or removes its link (`issue` left out); why not, when git refused. */
export async function linkBranch(dir: string, branch: string, issue?: BranchIssue): Promise<{ error?: string }> {
  const r = await postJson("/api/git/branch-issue", { path: dir, branch, ...(issue ? { issue } : {}) });
  if (r.status !== 200) return { error: typeof r.body.error === "string" ? r.body.error : `HTTP ${r.status}` };
  usePluginUi.setState((s) => ({ gitTick: s.gitTick + 1 }));
  return {};
}

/** The link a new branch gets (design §17): filled from data the app already checked, never the plugin's free text. */
export function issueFor(plugin: string, view: string, row: string): BranchIssue | undefined {
  const key = viewKeyOf(plugin, view);
  const st = usePluginViews.getState();
  const doc = st.docs[docKey(key, row)]?.doc;
  if (doc && !doc.message) return { plugin, view, row, kicker: doc.kicker ?? row.slice(0, 40), title: doc.title, ...(doc.url ? { url: doc.url } : {}) };
  const tab = st.tabs[key]?.tabs.find((t) => t.row === row);
  if (tab) return { plugin, view, row, kicker: tab.kicker ?? row.slice(0, 40), title: tab.title, ...(tab.url ? { url: tab.url } : {}) };
  const r = findRow(st.states[key]?.rows ?? [], row);
  if (r) return { plugin, view, row, kicker: row.slice(0, 40), title: r.label, ...(r.url ? { url: r.url } : {}) };
  return undefined;
}

/** A branch's ticket link from `GET /api/git`: own keys only (a branch may be named `constructor`). */
export function branchIssue(overview: GitOverview | undefined, branch: string | null | undefined): BranchIssue | undefined {
  const issues = overview?.issues;
  return issues && branch && Object.hasOwn(issues, branch) ? issues[branch] : undefined;
}

/**
 * A ticket link's URL as the app may open it: read back from `git config`, which other tools can
 * write, so checked again against its plugin's `links` / `network.hosts` (A1). Undefined → no browser entries.
 */
export function issueUrl(issue: BranchIssue): string | undefined {
  return allowedUrl(issue.url, linkHostsFor(infoOf(issue.plugin)));
}

// ── The adapters a running plugin gets ───────────────────────────────────────────────────────────

const applied = new Map<string, number>();
const viewTimers = new Map<string, ReturnType<typeof setTimeout>>();
/** Open requests waiting for their document: `n` is random, and only the plugin asked may answer (code review B1). */
const pending = new Map<number, { plugin: string; key: string; row: string; timer: ReturnType<typeof setTimeout>; peek?: (doc: Detail | null) => void }>();
function requestId(): number {
  const a = new Uint32Array(2);
  for (;;) {
    crypto.getRandomValues(a);
    const n = (a[0]! & 0x1fffff) * 2 ** 32 + a[1]!;
    if (n && !pending.has(n)) return n;
  }
}
/** Views whose filter values were sent and not answered yet: their next settled state is the truth (code review S5). */
const awaiting = new Set<string>();
function sendFilterNow(key: string, values: Record<string, string>) {
  const { plugin, view } = splitKey(key);
  awaiting.add(key);
  bridgeIo.sendFilter(plugin, view, values);
}

function applyView(key: string, state: ViewState) {
  if (state.tickets) rememberTickets(key, { name: infoOf(splitKey(key).plugin)?.manifest?.name ?? splitKey(key).plugin, ...state.tickets });
  clearTimeout(viewTimers.get(key));
  const go = () => {
    applied.set(key, Date.now());
    viewTimers.delete(key);
    usePluginViews.setState((s) => {
      // the chips keep a pick the plugin hasn't answered yet; once it has (a settled state after the
      // send), its values are the truth, even when it changed or refused the pick
      const chosen = { ...s.chosen };
      if (state.filters && chosen[key] && !filterTimers.has(key)) {
        if (awaiting.has(key) && !state.busy) {
          awaiting.delete(key);
          delete chosen[key];
        } else if (state.filters.every((f) => f.value === chosen[key]![f.id] || chosen[key]![f.id] === undefined)) delete chosen[key];
      }
      return { states: { ...s.states, [key]: state }, chosen };
    });
  };
  const wait = viewDelay(applied.get(key) ?? 0, Date.now(), LIMITS.viewMs);
  if (wait) viewTimers.set(key, setTimeout(go, wait));
  else go();
}

/**
 * A user's git / thread action refused before any dialog could open: the app's notice says so (every
 * plugin gets it, whether or not it handles the rejection), and the plugin hears the code.
 */
function refuse(code: "busy", message: string, shown = message): CallResult {
  useExplorer.getState().notify(shown);
  return no(code, message);
}

/** The v2 part of a plugin's HostCtx (lib/plugins.ts start()). */
export function v2Ctx(info: PluginInfo): Pick<HostCtx, "declared" | "net" | "secrets" | "views" | "git" | "threads"> {
  const m = info.manifest as PluginManifest;
  const id = info.id;
  const views: readonly PluginViewDecl[] = m.contributes?.views ?? [];
  return {
    // read at each call (A4): the site saved after the plugin started joins its hosts and links at once
    declared: {
      views,
      secrets: m.secrets ?? [],
      get hosts() {
        return netHostsFor(info);
      },
      get links() {
        return linkHostsFor(info);
      },
    },
    net: async (url, init) => {
      const r = await postJson("/api/plugins/fetch", { id, integrity: info.integrity, url, ...init });
      if (r.status === 200 && typeof r.body.status === "number") return ok({ status: r.body.status, ok: r.body.status >= 200 && r.body.status < 300, headers: r.body.headers ?? {}, body: r.body.body ?? "" });
      if (r.status === 409) void load();
      const code = typeof r.body.code === "string" ? r.body.code : "network";
      return no(code as never, typeof r.body.error === "string" ? r.body.error : `HTTP ${r.status}`);
    },
    secrets: {
      has: async (name) => {
        const s = usePluginUi.getState().secrets[id] ?? (await loadSecrets(id));
        return !!s?.set[name];
      },
      host: async (name) => {
        const s = usePluginUi.getState().secrets[id] ?? (await loadSecrets(id));
        return (s?.set[name] && s.saved[name]?.host) || null;
      },
      request: async (name) => {
        const decl = m.secrets?.find((s) => s.id === name);
        if (!decl) return no("invalid", "That secret isn't declared in plugin.json");
        if (usePluginUi.getState().secret) return no("busy", "A dialog is already open");
        return ok(await askSecret(info, decl));
      },
    },
    views: {
      set: (view, state) => applyView(viewKeyOf(id, view), state),
      filters: (view) => savedFilters(viewKeyOf(id, view)),
      watchFilter: () => {},
      watchOpen: () => {},
      detail: (n, doc) => answerDoc(id, n, doc),
    },
    git: {
      current: async () => {
        const dir = root();
        if (!dir) return null;
        try {
          const g = (await (await fetch(`/api/git?path=${encodeURIComponent(dir)}`)).json()) as GitOverview;
          if (!g.repo) return null;
          return { branch: g.repo.branch ?? null, head: g.repo.head.slice(0, 7), dirty: !!g.repo.dirty, thread: false };
        } catch {
          return null;
        }
      },
      createBranch: async (name, issue) => {
        const dir = root();
        if (!dir) return refuse("busy", "No project is open");
        // the open dialog is on screen: the click is answered by it
        if (usePluginUi.getState().branch) return no("busy", "A dialog is already open");
        let g: GitOverview | undefined;
        try {
          g = (await (await fetch(`/api/git?path=${encodeURIComponent(dir)}`)).json()) as GitOverview;
        } catch {
          g = undefined;
        }
        const refusal: BranchAsk["refusal"] =
          g && !g.repo ? { code: "busy", text: "This project isn't in git." } : g?.branches.some((b) => !b.remote && b.name === name) ? { code: "exists", text: `A branch named ${name} already exists.` } : undefined;
        const link = issue ? issueFor(id, issue.view, issue.row) : undefined;
        return new Promise<CallResult>((resolve) => {
          usePluginUi.setState({
            branch: {
              plugin: id,
              pluginName: m.name,
              dir,
              name,
              from: g?.repo?.branch,
              head: g?.repo?.head.slice(0, 7),
              dirty: g?.repo?.dirty,
              issue: link,
              ...(refusal ? { refusal } : {}),
              resolve: (r) => {
                usePluginUi.setState({ branch: undefined });
                resolve(refusal && r.ok ? no(refusal.code, refusal.text) : r);
              },
            },
          });
        });
      },
    },
    threads: {
      start: async ({ title, prompt }) => {
        if (useThreads.getState().creating) return no("busy", "The New thread dialog is already open");
        if (!root()) return refuse("busy", "No project is open");
        // the dialog lives in the Claude panel's thread strip, drawn only when Claude Code is found
        if (!useAgent.getState().status) await useAgent.getState().checkStatus();
        const engine = currentEngine();
        if (!engine) return refuse("busy", "Every assistant is off", `Every assistant is off (Settings › Plugins), so ${m.name} can't start a thread.`);
        if (!toolStatus(useAgent.getState().status, engine)?.path) return refuse("busy", `${nameOf(engine)} isn't available`, `${TOOL_NAME[engine]} isn't available, so ${m.name} can't start a thread.`);
        if (useThreads.getState().creating) return no("busy", "The New thread dialog is already open");
        const a = useAgent.getState();
        if (!a.open) a.setOpen(true);
        return new Promise<CallResult>((resolve) => {
          draftDone.fn = (created) => resolve(ok({ created }));
          useThreads.setState({ creating: { title, first: prompt, from: m.name } });
        });
      },
    },
  };
}

/** A plugin stopped: its pending documents answer "didn't answer", its views' states go. */
export function forgetRuntime(id: string) {
  for (const [n, p] of pending) {
    if (!p.key.startsWith(`${id}/`)) continue;
    clearTimeout(p.timer);
    pending.delete(n);
    if (p.peek) p.peek(null);
    else failDoc(p.key, p.row);
  }
  for (const k of awaiting) if (k.startsWith(`${id}/`)) awaiting.delete(k);
  for (const [k, t] of searchTimers) {
    if (!k.startsWith(`${id}/`)) continue;
    clearTimeout(t);
    searchTimers.delete(k);
  }
  const others = <T,>(rec: Record<string, T>) => Object.fromEntries(Object.entries(rec).filter(([k]) => !k.startsWith(`${id}/`)));
  // a restarted plugin starts on its list, so its search box starts empty too
  usePluginViews.setState((s) => ({ states: others(s.states), search: others(s.search) }));
}

// ── Filters (design §14) ─────────────────────────────────────────────────────────────────────────

const savedKey = (key: string) => `${root() ?? ""}|${key}`;
/** The saved filter choices of a view for the project on screen (`{}` when none). */
export function savedFilters(key: string): Record<string, string> {
  const v = readSetting<Record<string, Record<string, string>>>(FILTERS_KEY, {})[savedKey(key)];
  return v && typeof v === "object" ? { ...v } : {};
}
function saveFilters(key: string, values: Record<string, string> | undefined) {
  const all = readSetting<Record<string, Record<string, string>>>(FILTERS_KEY, {});
  writeSetting(FILTERS_KEY, putCapped(all, savedKey(key), values && Object.keys(values).length ? values : undefined, VIEW_LIMITS.savedFilterViews));
}

const filterTimers = new Map<string, ReturnType<typeof setTimeout>>();
/** A pick in a filter's popover: the chip shows it at once; one event per 300 ms per view (last wins). */
export function pickFilter(key: string, filter: string, option: string) {
  const state = usePluginViews.getState().states[key];
  if (!state?.filters) return;
  const values = { ...filterValues(state.filters, usePluginViews.getState().chosen[key]), [filter]: option };
  usePluginViews.setState((s) => ({ chosen: { ...s.chosen, [key]: values } }));
  saveFilters(key, pickedValues(state.filters, values));
  clearTimeout(filterTimers.get(key));
  filterTimers.set(
    key,
    setTimeout(() => {
      filterTimers.delete(key);
      sendFilterNow(key, values);
    }, LIMITS.filterMs),
  );
}

const searchTimers = new Map<string, ReturnType<typeof setTimeout>>();
/**
 * The view's search box: shown at once, sent when the typing pauses (`now`: Enter, or cleared).
 * Not saved: a search is over when the app or the plugin restarts.
 */
export function setSearch(key: string, text: string, now = false) {
  const value = text.slice(0, LIMITS.searchChars);
  usePluginViews.setState((s) => {
    const search = { ...s.search };
    if (value) search[key] = value;
    else delete search[key];
    return { search };
  });
  clearTimeout(searchTimers.get(key));
  const send = () => {
    searchTimers.delete(key);
    const { plugin, view } = splitKey(key);
    bridgeIo.sendSearch(plugin, view, value.trim());
  };
  if (now || !value.trim()) send();
  else searchTimers.set(key, setTimeout(send, LIMITS.searchMs));
}

/** "Reset filters": every filter to its default, the saved entry deleted, one event. */
export function resetFilters(key: string) {
  const state = usePluginViews.getState().states[key];
  if (!state?.filters) return;
  const values = Object.fromEntries(state.filters.map((f) => [f.id, f.default]));
  clearTimeout(filterTimers.get(key));
  usePluginViews.setState((s) => ({ chosen: { ...s.chosen, [key]: values } }));
  saveFilters(key, undefined);
  sendFilterNow(key, values);
}

/** A row's or a message's button: a declared command with `{view, row}` (a user action), or the app's reset. */
export function runViewAction(key: string, command: string, row?: string) {
  if (command === RESET_FILTERS) return resetFilters(key);
  const { plugin, view } = splitKey(key);
  invokeCommand(plugin, command, true, row === undefined ? undefined : { view, row });
}

// ── Ticket tabs and documents (design §15–§16) ───────────────────────────────────────────────────

function linksOf(key: string) {
  return linkHostsFor(infoOf(splitKey(key).plugin));
}
function persistTabs() {
  const dir = root();
  if (!dir) return;
  const all = readSetting<Record<string, Record<string, ViewTabs>>>(TABS_KEY, {});
  const before = all[dir] ?? {};
  // a URL not yet allowed on this page (its slot site still loading) stays saved: readTabs checks it again
  const kept = (u: unknown) => (typeof u === "string" && u.length <= 2048 ? u : undefined);
  const mine = Object.fromEntries(
    Object.entries(usePluginViews.getState().tabs)
      .filter(([, t]) => t.tabs.length)
      .map(([k, t]) => [k, savedTabs(withSavedUrls(t, before[k], kept))]),
  );
  writeSetting(TABS_KEY, putCapped(all, dir, Object.keys(mine).length ? mine : undefined, VIEW_LIMITS.savedTabProjects));
}
function setTabs(key: string, f: (t: ViewTabs) => ViewTabs) {
  usePluginViews.setState((s) => ({ tabs: { ...s.tabs, [key]: f(s.tabs[key] ?? NO_TABS) } }));
  persistTabs();
}
function setDoc(dk: string, d: DocState | undefined) {
  usePluginViews.setState((s) => {
    const docs = { ...s.docs };
    if (d) docs[dk] = d;
    else delete docs[dk];
    return { docs };
  });
}

/** Closes every ticket tab of a plugin, drops its documents and forgets its answers still on the way. */
function dropPluginTabs(id: string) {
  for (const [n, p] of pending) {
    if (p.plugin !== id) continue;
    clearTimeout(p.timer);
    pending.delete(n);
    p.peek?.(null);
  }
  const { tabs, docs } = usePluginViews.getState();
  const keys = Object.keys(tabs).filter((k) => splitKey(k).plugin === id);
  const dks = Object.keys(docs).filter((dk) => keys.some((k) => dk.startsWith(`${k}|`)));
  if (!keys.length && !dks.length) return;
  usePluginViews.setState((s) => {
    const nextTabs = { ...s.tabs };
    for (const k of keys) delete nextTabs[k];
    const nextDocs = { ...s.docs };
    for (const dk of dks) delete nextDocs[dk];
    return { tabs: nextTabs, docs: nextDocs };
  });
  persistTabs();
}

/** A plugin's links changed (its saved site loaded): restored tabs that came back without their URL get it, if allowed now. */
function restoreTabUrls(id: string) {
  const dir = root();
  const saved = dir ? readSetting<Record<string, Record<string, unknown>>>(TABS_KEY, {})[dir] : undefined;
  if (!saved) return;
  const tabs = usePluginViews.getState().tabs;
  const next = { ...tabs };
  let changed = false;
  for (const [k, vt] of Object.entries(tabs)) {
    if (splitKey(k).plugin !== id) continue;
    const links = linksOf(k);
    const t = withSavedUrls(vt, saved[k], (u) => allowedUrl(u, links));
    if (t === vt) continue;
    next[k] = t;
    changed = true;
  }
  if (changed) usePluginViews.setState({ tabs: next });
}

/** The project on screen changed: its saved tabs come back (headers only; nothing fetches by itself). */
function loadTabs() {
  const dir = root();
  const all = dir ? readSetting<Record<string, Record<string, unknown>>>(TABS_KEY, {})[dir] : undefined;
  const tabs: Record<string, ViewTabs> = {};
  for (const [k, v] of Object.entries(all ?? {})) tabs[k] = readTabs(v, linksOf(k));
  usePluginViews.setState({ tabs, docs: {} });
}

/** Opens a row's ticket (or shows its tab): one fetch when it isn't loaded. */
export function openTicket(key: string, head: TabHead) {
  const s = useExplorer.getState();
  if (s.pluginSpace?.view !== treeViewOf(key)) s.enterPluginSpace(treeViewOf(key));
  setTabs(key, (t) => openTab(t, head));
  const d = usePluginViews.getState().docs[docKey(key, head.row)];
  if (!d || d.status === "idle" || (d.status === "failed" && !d.doc)) fetchDoc(key, head.row);
}

/** Shows a tab; a restored tab not loaded since the app started fetches on its first show. */
export function showTicket(key: string, row: string) {
  setTabs(key, (t) => ({ ...t, shown: row, recent: [...t.recent.filter((r) => r !== row), row] }));
  const d = usePluginViews.getState().docs[docKey(key, row)];
  if (!d && running(splitKey(key).plugin)) fetchDoc(key, row);
}

export function closeTickets(key: string, rows: readonly string[]) {
  setTabs(key, (t) => closeTabs(t, rows));
  for (const r of rows) setDoc(docKey(key, r), undefined);
}

/** Asks the plugin's open handler for a row's document (Refresh too); one request per tab at a time. */
export function fetchDoc(key: string, row: string) {
  const dk = docKey(key, row);
  const prev = usePluginViews.getState().docs[dk];
  if (prev?.status === "loading") return;
  const { plugin, view } = splitKey(key);
  const n = requestId();
  setDoc(dk, { ...(prev ?? {}), status: "loading" });
  if (!running(plugin) || !bridgeIo.sendOpen(plugin, view, row, n)) return setDoc(dk, prev?.doc ? { ...prev, status: "loaded" } : { status: "idle" });
  pending.set(n, { plugin, key, row, timer: setTimeout(() => (pending.delete(n), failDoc(key, row)), LIMITS.detailMs) });
}

/** A ticket's document for a place without a tab (the Welcome tab's text): kept by nobody here, null when it doesn't come. */
export function peekDoc(key: string, row: string): Promise<Detail | null> {
  const open = usePluginViews.getState().docs[docKey(key, row)]?.doc;
  if (open && !open.message) return Promise.resolve(open);
  const { plugin, view } = splitKey(key);
  const n = requestId();
  if (!running(plugin) || !bridgeIo.sendOpen(plugin, view, row, n)) return Promise.resolve(null);
  return new Promise((resolve) => pending.set(n, { plugin, key, row, peek: resolve, timer: setTimeout(() => (pending.delete(n), resolve(null)), LIMITS.detailMs) }));
}

const pluginNameOf = (key: string) => infoOf(splitKey(key).plugin)?.manifest?.name ?? splitKey(key).plugin;
const noAnswer = (key: string): ViewMessage => ({ title: `${pluginNameOf(key)} didn't answer`, description: "Try Refresh. If it keeps happening, check Settings › Plugins." });

function failDoc(key: string, row: string) {
  const dk = docKey(key, row);
  const prev = usePluginViews.getState().docs[dk];
  if (!prev) return;
  if (prev.doc && !prev.doc.message) setDoc(dk, { ...prev, status: "loaded", stale: noAnswer(key) });
  else setDoc(dk, { status: "failed", doc: { title: prev.doc?.title ?? row, crumbs: [], fields: [], sections: [], actions: [], message: noAnswer(key) } });
}

function answerDoc(from: string, n: number, doc: Detail | null) {
  const p = pending.get(n);
  // another plugin's request: dropped, and it stays pending for its own plugin (code review B1)
  if (!p || p.plugin !== from) return;
  clearTimeout(p.timer);
  pending.delete(n);
  if (p.peek) return p.peek(doc && !doc.message ? doc : null);
  const { key, row } = p;
  const tab = usePluginViews.getState().tabs[key]?.tabs.find((t) => t.row === row);
  // an answer for a closed tab is dropped
  if (!tab) return;
  if (!doc) return failDoc(key, row);
  const dk = docKey(key, row);
  const prev = usePluginViews.getState().docs[dk];
  if (doc.message && prev?.doc && !prev.doc.message) return setDoc(dk, { ...prev, status: "loaded", stale: doc.message });
  setDoc(dk, { status: "loaded", doc, at: Date.now() });
  if (!doc.message) setTabs(key, (t) => ({ ...t, tabs: t.tabs.map((x) => (x.row === row ? { row, title: doc.title, ...(doc.kicker ? { kicker: doc.kicker } : {}), ...((doc.icon ?? doc.state?.icon) ? { icon: doc.icon ?? doc.state?.icon } : {}), ...((doc.tone ?? doc.state?.tone) ? { tone: doc.tone ?? doc.state?.tone } : {}), ...(doc.url ? { url: doc.url } : {}) } : x)) }));
}

/** The ticket shown in the workspace, as a command's argument (palette commands of a `tabs` plugin). */
export function shownTicketArg(plugin: string): { view: string; row: string } | undefined {
  const ps = useExplorer.getState().pluginSpace;
  if (!ps || !isPluginTreeView(ps.view)) return undefined;
  const key = ps.view.slice("plugin:".length);
  const { plugin: p, view } = splitKey(key);
  const row = usePluginViews.getState().tabs[key]?.shown;
  return p === plugin && row ? { view, row } : undefined;
}

// ── Which plugin views show (activity bar, side panel, workspace) ────────────────────────────────

export interface SideViewItem {
  key: string;
  plugin: PluginInfo;
  decl: PluginViewDecl;
  /** Off by the master switch, failed, needs review, paused: the view says "<name> isn't running". */
  running: boolean;
  reason?: string;
}
/** The plugin views the activity bar shows: plugins turned on whose manifest declares views, at most 3. */
export function sideViewItems(): SideViewItem[] {
  const s = usePlugins.getState();
  const out: SideViewItem[] = [];
  for (const p of s.list?.plugins ?? []) {
    if (!p.manifest?.contributes?.views?.length || !s.consents[p.id]?.on) continue;
    const st = stateOf(p, s);
    if (st.state === "off" || st.state === "invalid" || st.state === "incompatible") continue;
    for (const v of p.manifest.contributes.views) out.push({ key: viewKeyOf(p.id, v.id), plugin: p, decl: v, running: st.state === "running" || st.state === "starting", reason: st.state === "failed" ? `It stopped: ${(st.reason ?? "").replace(/^Stopped: /, "")}.` : st.state === "needs-review" ? "It changed since you allowed it." : st.state === "paused" ? "Plugins with code are paused." : s.masterOff ? "Plugins are turned off." : undefined });
  }
  return out.slice(0, LIMITS.barViews);
}
export const sideViewItem = (key: string) => sideViewItems().find((i) => i.key === key);

// the view containers (R1 / R5): the plugins' views (not their workspaces), each in its manifest's container
viewSources.plugins = () =>
  sideViewItems()
    .filter((it) => !it.decl.tabs)
    .map((it) => ({ id: treeViewOf(it.key), title: it.decl.title, home: it.decl.container ?? "left", movable: true }));

// ── Wiring: project switches, plugins turned off, the workspace saved per project ────────────────

let started = false;
/** Called once (lib/plugins.ts startPlugins). */
export function startBridge() {
  if (started) return;
  started = true;
  let dir = root();
  // set while a project switch is handled: leaving the old project's workspace isn't a choice to save
  let switching = false;
  loadTabs();
  preloadSlotSecrets();
  useExplorer.subscribe((s, prev) => {
    // the workspace saved per project (design §18); a project switch keeps the old project's entry,
    // so going back to it enters its workspace again (code review S3)
    if (!switching && s.pluginSpace !== prev.pluginSpace && s.snapshot?.rootDir === dir && dir) {
      const all = readSetting<Record<string, unknown>>(SPACE_KEY, {});
      // only a plugin's workspace is saved here (the Tests workspace saves its own: lib/tests.ts)
      writeSetting(SPACE_KEY, putCapped(all, dir, s.pluginSpace && isPluginTreeView(s.pluginSpace.view) ? s.pluginSpace : undefined, VIEW_LIMITS.savedTabProjects));
    }
    const now = s.snapshot?.rootDir;
    if (now === dir) return;
    dir = now;
    switching = true;
    try {
      // another project: its tabs, its saved filters (sent only when they differ), its workspace
      if (useExplorer.getState().pluginSpace) useExplorer.getState().leavePluginSpace(false);
      loadTabs();
      for (const [key, st] of Object.entries(usePluginViews.getState().states)) {
        if (!st.filters) continue;
        const want = restoredFilters(st.filters, savedFilters(key));
        if (st.filters.some((f) => f.value !== want[f.id])) {
          usePluginViews.setState((x) => ({ chosen: { ...x.chosen, [key]: want } }));
          sendFilterNow(key, want);
        }
      }
    } finally {
      switching = false;
    }
    restoreSpace();
  });
  // the Claude panel closed (or Claude Code went away) with a plugin's New thread draft open: the
  // dialog can't be drawn, so it ends and the plugin hears "not created" (code review S6)
  useAgent.subscribe((s, prev) => {
    if (draftDone.fn && (s.open !== prev.open || s.status !== prev.status) && (!s.open || !toolStatus(s.status, currentEngine() ?? "claude")?.path)) cancelDraft();
  });
  usePlugins.subscribe((s, prev) => {
    if (s.list === prev.list && s.consents === prev.consents && s.runtime === prev.runtime && s.masterOff === prev.masterOff) return;
    // the toolbar's ticket chip needs a slot plugin's saved site before its workspace opens (A4)
    if (s.list !== prev.list || s.consents !== prev.consents) preloadSlotSecrets();
    const keys = new Set(sideViewItems().map((i) => i.key));
    const ex = useExplorer.getState();
    // a plugin turned off or removed: out of its workspace (its tabs are kept), its side view → Explorer
    if (ex.pluginSpace && isPluginTreeView(ex.pluginSpace.view) && s.list && !keys.has(ex.pluginSpace.view.slice(7))) ex.leavePluginSpace();
    const tv = useExplorer.getState().treeView;
    if (s.list && isPluginTreeView(tv) && !keys.has(tv.slice(7))) useExplorer.getState().setTreeView("project");
    for (const [id, r] of Object.entries(s.runtime)) {
      if (prev.runtime[id]?.status !== r.status && r.status === "running") showFirstTab(id);
    }
    if (!useExplorer.getState().pluginSpace) restoreSpace();
  });
}

/** Reads the secrets' state of every enabled plugin that has a host slot, once each. */
function preloadSlotSecrets() {
  const s = usePlugins.getState();
  for (const p of s.list?.plugins ?? []) if (p.manifest?.network?.userHosts?.length && s.consents[p.id]?.on && !usePluginUi.getState().secrets[p.id]) void loadSecrets(p.id);
}

/** Saved filter values for a view's filters: a value no longer among the options falls back to the default. */
export function restoredFilters(filters: readonly ViewFilter[], saved: Record<string, string>): Record<string, string> {
  return Object.fromEntries(filters.map((f) => [f.id, saved[f.id] !== undefined && f.options.some((o) => o.id === saved[f.id]) ? saved[f.id]! : f.default]));
}

let restoredFor: string | undefined;
/** The saved workspace of the project on screen, entered once its plugin is listed (reload, project switch). */
function restoreSpace() {
  const dir = root();
  if (!dir || restoredFor === dir || !usePlugins.getState().list) return;
  // decided once the list is in (consents are read at start): enter the saved workspace, or clear it
  restoredFor = dir;
  const all = readSetting<Record<string, { view?: unknown }>>(SPACE_KEY, {});
  const rec = all[dir];
  if (!rec) return;
  const view = typeof rec.view === "string" ? rec.view : undefined;
  const item = view?.startsWith("plugin:") ? sideViewItem(view.slice(7)) : undefined;
  // its plugin not enabled, or the view not declaring `tabs` any more: the record is cleared (D60)
  if (!item?.decl.tabs) return writeSetting(SPACE_KEY, putCapped(all, dir, undefined, VIEW_LIMITS.savedTabProjects));
  useExplorer.getState().enterPluginSpace(view as `plugin:${string}`);
  if (item.running) showFirstTab(item.plugin.id);
}

/** After a reload only the shown tab of the workspace on screen fetches, once its plugin runs (≤ 1 request). */
function showFirstTab(plugin: string) {
  const ps = useExplorer.getState().pluginSpace;
  if (!ps || !isPluginTreeView(ps.view)) return;
  const key = ps.view.slice(7);
  if (splitKey(key).plugin !== plugin || !running(plugin)) return;
  const shown = usePluginViews.getState().tabs[key]?.shown;
  if (shown && !usePluginViews.getState().docs[docKey(key, shown)]) fetchDoc(key, shown);
}

/** The toolbar's GitControls hands over what it read (the ticket chip, the tab's branch line). */
export const setGitOverview = (dir: string, overview: GitOverview) => usePluginUi.setState({ git: { dir, overview } });

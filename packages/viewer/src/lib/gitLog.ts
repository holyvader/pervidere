import type { GitBranchFlow, GitCommit, GitCommitDetails, GitLogPage, GitRefs, GitRequest, GitRequestList, GitResolve, GitTools, ProviderSetting } from "@pervidere/schema";
import { create } from "zustand";
import { fetchBranchFlow, fetchGitCommit, fetchGitCommitRequests, fetchGitLocate, fetchGitLog, fetchGitRefs, fetchGitRequests, fetchGitResolve, fetchGitTools, gitAction, ServerUnreachable, setGitProvider } from "./api.ts";
import { EMPTY_GRAPH, extendGraph, dotRows, type GraphRow, type GraphState } from "./gitGraph.ts";
import { CALM, filtersToParams, type GitLogFilters, hidesGraph, LOADED_MAX, NO_FILTERS, PAGE_SIZE, rangeBetween, throttleWait } from "./gitLogModel.ts";
import { readSetting, writeSetting } from "./settings.ts";
import { showGitLog } from "./gitSpace.ts";

/*
 * The Git panel's state (components/gitlog/): the project's repository — refs, the log's loaded
 * pages with their graph rows, filters, the selection, commit details, the host's tools and request
 * list. Refreshes follow the calm budget (gitLogModel.ts CALM): /refs first, the log only when the
 * refs' fingerprint changed (A8), at most one refresh per 2 s, nothing while the tab is hidden.
 * Everything keyed `pervidere.gitLog.*` (recovery.ts resets them).
 */

export type GitPhase = "idle" | "loading" | "ready" | "norepo" | "nogit" | "nocommit" | "error" | "unreachable";

export interface GoTo {
  state: "idle" | "resolving" | "none" | "ambiguous";
  text?: string;
  matches?: GitResolve["matches"];
}

interface GitLogState {
  /** The project folder whose repository is shown. */
  dir?: string;
  phase: GitPhase;
  error?: string;
  refs?: GitRefs;
  commits: GitCommit[];
  rows: GraphRow[];
  graph: GraphState;
  /** Commit index by sha (rebuilt per page). */
  index: Map<string, number>;
  more: boolean;
  fingerprint: string;
  pageLoading: boolean;
  /** The log was read under author / text / date / path filters: dots, no lanes. */
  filtered: boolean;
  filters: GitLogFilters;
  /** Filters before a file history took over (its chip's ✕ brings them back, F10.6). */
  before?: GitLogFilters;
  selected: string[];
  /** The row the keyboard is on (the last picked). */
  cursor?: string;
  anchor?: string;
  /** Commit details by `sha` or `sha:against` (LRU, immutable). */
  details: Record<string, GitCommitDetails | { error: string }>;
  /** The details pane's commit (after the settle) and the parent its files are against. */
  shown?: string;
  against?: string;
  /** "1a2b3c4 isn't in the list shown" (F5). */
  notice?: string;
  goto: GoTo;
  /** A row to scroll to (centred) and flash once (D15); the counter makes each jump new. */
  jump?: { sha: string; n: number };
  tools?: GitTools;
  requests?: GitRequestList;
  /** The header's quiet status text: "Updating…", "Fetching…", "Fetched", an error. */
  status?: { text: string; tone?: "error" | "ok"; retry?: "fetch" | "refresh" };
  /** The Branches pane's selected row (a full ref name) and its flow (A20). */
  branchRow?: string;
  flow: Record<string, GitBranchFlow>;
  /** The requests that brought a commit in, asked of the host for the commit shown (F9), per sha for the session. */
  hosted: Record<string, HostLookup>;
  /** Newer commits arrived on top while scrolled down. */
  newOnTop: number;
  /** The first page took more than 3 s (the large-repository hint). */
  slow?: boolean;
  /** Bumped when filters change other than by typing in them: the fields take the new values. */
  epoch: number;
}

const initial = (): Omit<GitLogState, "dir" | "filters"> => ({
  phase: "idle",
  commits: [],
  rows: [],
  graph: EMPTY_GRAPH,
  index: new Map(),
  more: false,
  fingerprint: "",
  pageLoading: false,
  filtered: false,
  selected: [],
  details: {},
  goto: { state: "idle" },
  flow: {},
  hosted: {},
  newOnTop: 0,
  epoch: 0,
});

const FILTERS_KEY = (dir: string) => `pervidere.gitLog.filters:${dir}`;
export const FAVORITES_KEY = (dir: string) => `pervidere.gitLog.favorites:${dir}`;

export const useGitLog = create<GitLogState>(() => ({ ...initial(), filters: NO_FILTERS }));
const set = useGitLog.setState;
const get = useGitLog.getState;

// ── loading ──────────────────────────────────────────────────────────────────────────────────────

let seq = 0;
/** Each Go to; bumped by a new project so an answer in flight never jumps there (code review S4). */
let gotoSeq = 0;
let logAbort: AbortController | undefined;
let lastRefresh = 0;
let pending: ReturnType<typeof setTimeout> | undefined;
let lastRequests = 0;
let lastInput = 0;

/** Input in the panel (pointer, keys): a background refresh waits to apply its result (D8). */
export const markUserInput = () => void (lastInput = Date.now());

/** Shows the repository of `dir` (the project folder); a new folder starts over. */
export function openGitLog(dir: string | undefined) {
  if (!dir) return;
  if (get().dir === dir && get().phase !== "idle") return void requestRefresh("visible");
  logAbort?.abort();
  seq++;
  gotoSeq++;
  const saved = readSetting<{ refs?: string[] } | undefined>(FILTERS_KEY(dir), undefined);
  set({ ...initial(), dir, filters: { ...NO_FILTERS, refs: Array.isArray(saved?.refs) ? saved.refs.filter((r) => typeof r === "string") : [] }, before: undefined });
  lastRequests = 0;
  void refresh("open");
}

/**
 * Asks for a refresh: now, or once after the throttle window (a burst of triggers runs once).
 * `focus` is debounced. Nothing runs while no repository is shown.
 */
export function requestRefresh(reason: "visible" | "focus" | "moved" | "fetch" | "button" | "write") {
  if (!get().dir) return;
  if (pending) clearTimeout(pending);
  const wait = reason === "button" || reason === "write" || reason === "fetch" ? 0 : Math.max(reason === "focus" ? CALM.focusDebounceMs : 0, throttleWait(Date.now(), lastRefresh));
  pending = setTimeout(() => {
    pending = undefined;
    void refresh(reason);
  }, wait);
}

/** Drops a throttled refresh still waiting (the Git tab hidden: nothing runs then, F3.11). */
export function cancelRefresh() {
  if (pending) clearTimeout(pending);
  pending = undefined;
}

const SHA_REF = /^[0-9a-f]{40,64}$/;
/**
 * The branch filter without the refs that are gone (deleted, merged and deleted, pruned by a fetch):
 * a saved filter naming one would fail every read (code review B3). HEAD and shas are kept, and so
 * is anything in a group the server truncated (it may be beyond the cap).
 */
export function liveRefs(wanted: string[], refs: GitRefs): string[] {
  const t = refs.truncated ?? {};
  const local = new Set(refs.local.map((b) => b.ref));
  const remote = new Set(refs.remote.map((b) => b.ref));
  const tags = new Set(refs.tags.map((x) => `refs/tags/${x.name}`));
  return wanted.filter((r) => {
    if (r === "HEAD" || SHA_REF.test(r)) return true;
    if (r.startsWith("refs/heads/")) return !!t.local || local.has(r);
    if (r.startsWith("refs/remotes/")) return !!t.remote || remote.has(r);
    if (r.startsWith("refs/tags/")) return !!t.tags || tags.has(r);
    return false;
  });
}
/** Takes refs out of the branch filter (and the saved one). */
function dropRefs(gone: string[]) {
  const dir = get().dir;
  const refs = get().filters.refs.filter((r) => !gone.includes(r));
  set({ filters: { ...get().filters, refs }, epoch: get().epoch + 1, ...(gone.includes(get().branchRow ?? "") ? { branchRow: undefined } : {}) });
  if (dir) writeSetting(FILTERS_KEY(dir), refs.length ? { refs } : undefined);
}

/** /refs first; the log again only when the fingerprint moved (or nothing is loaded yet). */
export async function refresh(reason: string = "button"): Promise<void> {
  const dir = get().dir;
  if (!dir) return;
  lastRefresh = Date.now();
  const mine = seq;
  const first = get().phase === "idle" || get().phase === "loading" || get().phase === "unreachable" || get().phase === "error";
  if (first) set({ phase: "loading" });
  else set({ status: { text: "Updating…" } });
  let refs: GitRefs;
  try {
    refs = await fetchGitRefs(dir);
  } catch (e) {
    if (mine !== seq) return;
    if (first) set({ phase: e instanceof ServerUnreachable ? "unreachable" : "error", error: (e as Error).message, status: undefined });
    else set({ status: { text: `Couldn't update: ${(e as Error).message}`, tone: "error", retry: "refresh" } });
    return;
  }
  if (get().dir !== dir) return;
  if (!refs.repo) return void set({ phase: refs.error ? (/git isn't installed/.test(refs.error) ? "nogit" : "error") : "norepo", error: refs.error, refs, status: undefined });
  if (refs.error && /no commit yet/.test(refs.error)) return void set({ phase: "nocommit", refs, status: undefined });
  const live = liveRefs(get().filters.refs, refs);
  const pruned = live.length !== get().filters.refs.length;
  if (pruned) dropRefs(get().filters.refs.filter((r) => !live.includes(r)));
  const moved = pruned || refs.fingerprint !== get().fingerprint || !get().commits.length;
  // a branch's flow holds while the refs don't move (a merge changes it, code review S3)
  const refsMoved = !!get().refs?.fingerprint && get().refs?.fingerprint !== refs.fingerprint;
  set({ refs, ...(refsMoved ? { flow: {} } : {}) });
  if (!get().tools || reason === "button") void loadTools(reason === "button");
  if (Date.now() - lastRequests > CALM.requestsEveryMs || reason === "button" || reason === "fetch" || reason === "open") void loadRequests();
  // as many rows as are loaded: scroll and selection deep in the history stay (code review S1)
  if (moved && mine === seq) await loadLog({ keep: true, background: !first, rows: get().commits.length });
  else if (moved && first) return; // a filter change's own read is under way: it sets the phase
  if (mine === seq) set({ ...(first ? { phase: get().phase === "loading" ? "ready" : get().phase } : {}), status: get().status?.text === "Updating…" ? undefined : get().status });
}

async function loadTools(refresh = false) {
  const dir = get().dir;
  if (!dir) return;
  try {
    const tools = await fetchGitTools(dir, refresh);
    if (get().dir !== dir) return;
    // another host, provider or CLI: what the host said about commits ("brought in by") is asked again
    const was = get().tools;
    const moved = !!was && (was.host !== tools.host || was.provider !== tools.provider || was.auto !== tools.auto || was.setting !== tools.setting);
    set({ tools, ...(moved ? { hosted: {} } : {}) });
  } catch {
    /* the chip just isn't shown */
  }
}
export const recheckTools = () => void loadTools(true).then(() => loadRequests());

/**
 * The remote's host kind as the panel uses it (request links, #N / !N in messages): the server's
 * answer from /tools (setting, URL, a CLI's login), else the repo's own (setting or URL) until /tools is in.
 */
export function panelProvider(refs: GitRefs | undefined, tools: GitTools | undefined): "github" | "gitlab" | undefined {
  if (tools) return tools.provider;
  return refs?.repo?.remote?.provider;
}

/**
 * The Provider setting of the remote (the host chip's menu and dropdown): saved in its git config,
 * then the CLIs, the requests and the "brought in by" lines asked again. Errors go to the status line.
 */
export async function setProvider(value: ProviderSetting | "auto") {
  const dir = get().dir;
  const remote = get().tools?.remote ?? get().refs?.repo?.remote?.name;
  if (!dir || !remote) return;
  try {
    await setGitProvider(dir, remote, value);
  } catch (e) {
    set({ status: { text: `Couldn't set the provider: ${(e as Error).message}`, tone: "error" } });
    return;
  }
  set({ hosted: {}, requests: undefined });
  await loadTools();
  if (get().dir === dir) await loadRequests();
}

const SOURCE_KEY = (root: string) => `pervidere.requestSource:${root}`;
/** The host's request list (a network call): on open, after Fetch, on Refresh, at most every 5 min (A8). */
export async function loadRequests() {
  const dir = get().dir;
  const root = get().refs?.repo?.root;
  if (!dir || !root || !get().refs?.repo?.remote) return;
  lastRequests = Date.now();
  try {
    const requests = await fetchGitRequests(dir, readSetting(SOURCE_KEY(root), "auto"));
    if (get().dir === dir) set({ requests });
  } catch {
    /* no chips */
  }
}

/** The server's cap on one page's `limit`. */
const SERVER_LIMIT_MAX = 1000;

/**
 * The log's first `want` rows (at least a page) under `params`, in as few requests as the server's
 * cap allows, all at one fingerprint (a stale page starts over, twice at most).
 */
async function readRows(dir: string, params: Record<string, string | string[] | undefined>, want: number, signal: AbortSignal, tries = 2): Promise<GitLogPage> {
  const first = await fetchGitLog(dir, { ...params, limit: String(Math.min(Math.max(want, PAGE_SIZE), SERVER_LIMIT_MAX)) }, signal);
  if (first.error || first.repo === null || !first.more || first.commits.length >= want) return first;
  const commits = [...first.commits];
  let more: boolean = first.more;
  while (more && commits.length < want) {
    const p = await fetchGitLog(dir, { ...params, limit: String(Math.min(want - commits.length, SERVER_LIMIT_MAX)), skip: String(commits.length), fp: first.fingerprint || undefined }, signal);
    if (p.stale) return tries > 0 ? readRows(dir, params, want, signal, tries - 1) : first;
    if (p.error) break; // what was read stands; the next scroll asks again
    const seen = new Set(commits.map((c) => c.sha));
    commits.push(...p.commits.filter((c) => !seen.has(c.sha)));
    more = p.more;
  }
  return { ...first, commits, more };
}

/**
 * Page 1 again (filters changed, refs moved, a stale page). `keep`: the selection stays by sha.
 * `background`: a refresh while the user may be looking — applied after their input settles (D8).
 * `rows`: read that many rows, not one page (a refresh or a stale page keeps what was loaded).
 */
export async function loadLog(opts: { keep?: boolean; background?: boolean; rows?: number } = {}, badRefs = 0): Promise<void> {
  const dir = get().dir;
  if (!dir) return;
  logAbort?.abort();
  const ctrl = (logAbort = new AbortController());
  const mine = ++seq;
  const filters = get().filters;
  set({ pageLoading: true });
  const t0 = Date.now();
  try {
    const page = await readRows(dir, filtersToParams(filters), Math.min(opts.rows ?? 0, LOADED_MAX), ctrl.signal);
    if (mine === seq && !opts.background && Date.now() - t0 > 3000 && !get().slow) set({ slow: true });
    if (mine !== seq) return;
    if (page.repo === null) return void set({ phase: "norepo", pageLoading: false });
    // a ref of the branch filter that's gone (the server names it): the filter drops it and reads again (B3)
    if (page.code === "bad_ref" && page.ref && filters.refs.includes(page.ref) && badRefs < 20) {
      dropRefs([page.ref]);
      return loadLog(opts, badRefs + 1);
    }
    if (page.error) {
      if (/git isn't installed/.test(page.error)) return void set({ phase: "nogit", error: page.error, pageLoading: false });
      return void set({ phase: get().commits.length ? get().phase : "error", error: page.error, pageLoading: false, ...(get().commits.length ? { status: { text: `Couldn't update: ${page.error}`, tone: "error", retry: "refresh" } } : {}) });
    }
    if (opts.background) {
      const busy = lastInput + CALM.userBusyMs - Date.now();
      if (busy > 0) await new Promise((ok) => setTimeout(ok, busy));
      if (mine !== seq) return;
    }
    const prevTop = get().commits[0]?.sha;
    const filtered = page.filtered;
    const g = filtered ? { rows: dotRows(page.commits), state: EMPTY_GRAPH } : extendGraph(EMPTY_GRAPH, page.commits);
    const index = new Map(page.commits.map((c, i) => [c.sha, i]));
    const keepSel = opts.keep ? get().selected.filter((s) => index.has(s)) : [];
    const above = prevTop && opts.background ? page.commits.findIndex((c) => c.sha === prevTop) : -1;
    set({
      commits: page.commits,
      rows: g.rows,
      graph: g.state,
      index,
      more: page.more,
      fingerprint: page.fingerprint,
      filtered,
      pageLoading: false,
      phase: "ready",
      error: undefined,
      selected: keepSel,
      cursor: keepSel.includes(get().cursor ?? "") ? get().cursor : keepSel[0],
      anchor: keepSel.includes(get().anchor ?? "") ? get().anchor : keepSel[0],
      newOnTop: above > 0 ? above : 0,
    });
    // a selected commit that's no longer loaded keeps its details (it may be deeper): reload pages
    // until it's there is the Go to's job, not a refresh's
  } catch (e) {
    if ((e as Error).name === "AbortError" || mine !== seq) return;
    set({ pageLoading: false, ...(get().commits.length ? { status: { text: `Couldn't update: ${(e as Error).message}`, tone: "error", retry: "refresh" } } : { phase: e instanceof ServerUnreachable ? "unreachable" : "error", error: (e as Error).message }) });
  }
}

/** Resolves once no page is being read (a load started elsewhere: the scroll's prefetch, a refresh). */
function whenIdle(ms = 30_000): Promise<void> {
  if (!get().pageLoading) return Promise.resolve();
  return new Promise((ok) => {
    const done = () => {
      clearTimeout(t);
      off();
      ok();
    };
    const off = useGitLog.subscribe((s) => !s.pageLoading && done());
    const t = setTimeout(done, ms);
  });
}

/**
 * The next page (the window came near the loaded end); a stale answer starts over (F1.4). While a
 * page is already being read it waits for that one instead of returning at once (End's loop and Go
 * to's `loadUntil` await real progress, never spin: test report M1). `limit`: rows to ask for.
 */
export async function loadMore(limit = PAGE_SIZE): Promise<void> {
  if (get().pageLoading) return whenIdle();
  const s = get();
  if (!s.dir || !s.more || s.commits.length >= LOADED_MAX) return;
  const mine = seq;
  set({ pageLoading: true });
  try {
    const page = await fetchGitLog(s.dir, { ...filtersToParams(s.filters), limit: String(Math.min(limit, LOADED_MAX - s.commits.length)), skip: String(s.commits.length), fp: s.fingerprint || undefined });
    if (mine !== seq) return;
    if (page.stale) {
      set({ pageLoading: false });
      return loadLog({ keep: true, rows: s.commits.length + PAGE_SIZE });
    }
    if (page.error) return void set({ pageLoading: false, status: { text: `Couldn't read more: ${page.error}`, tone: "error", retry: "refresh" } });
    const cur = get();
    const fresh = page.commits.filter((c) => !cur.index.has(c.sha));
    const g = cur.filtered ? { rows: dotRows(fresh), state: cur.graph } : extendGraph(cur.graph, fresh);
    const index = new Map(cur.index);
    fresh.forEach((c, i) => index.set(c.sha, cur.commits.length + i));
    set({ commits: [...cur.commits, ...fresh], rows: [...cur.rows, ...g.rows], graph: g.state, index, more: page.more, pageLoading: false });
  } catch (e) {
    if (mine === seq) set({ pageLoading: false, status: { text: `Couldn't read more: ${(e as Error).message}`, tone: "error", retry: "refresh" } });
  }
}

/**
 * End (F4.3): reads pages of the server's largest size until the history ends or the cap, one
 * request at a time. `onPage` runs after each one (End moves the cursor to the new last row) and
 * stops the loop by returning false (the user moved away). Stops on a project / filter change, or
 * when a page brings nothing (an error).
 */
export async function loadToEnd(onPage?: () => boolean | void): Promise<void> {
  const { dir, filters } = get();
  let told = get().commits.length;
  for (let guard = 0; guard < Math.ceil(LOADED_MAX / PAGE_SIZE) + 10; guard++) {
    await whenIdle();
    const s = get();
    if (s.dir !== dir || s.filters !== filters) return;
    if (!s.more || s.commits.length >= LOADED_MAX) {
      // the last rows may have come in through another load (the scroll's prefetch): told once more
      if (s.commits.length !== told) onPage?.();
      return;
    }
    const before = s.commits.length;
    await loadMore(SERVER_LIMIT_MAX);
    await whenIdle();
    if (get().dir !== dir || get().filters !== filters) return;
    told = get().commits.length;
    if (onPage?.() === false) return;
    if (get().commits.length === before) return;
  }
}

/** Loads pages until row `i` is loaded (Go to, parent jumps); false when it can't be. */
export async function loadUntil(i: number): Promise<boolean> {
  for (let guard = 0; get().commits.length <= i && guard < 400; guard++) {
    if (!get().more || get().commits.length >= LOADED_MAX) return get().commits.length > i;
    const before = get().commits.length;
    await loadMore();
    if (get().commits.length === before && !get().pageLoading) return false;
  }
  return get().commits.length > i;
}

// ── filters ──────────────────────────────────────────────────────────────────────────────────────

/** Changes the filters and reads page 1 again. The branch filter is kept for the repository. */
export function setFilters(patch: Partial<GitLogFilters>, opts: { typing?: boolean } = {}) {
  const dir = get().dir;
  const next = { ...get().filters, ...patch };
  if (next.file === undefined) delete next.follow;
  set({ filters: next, notice: undefined, ...(opts.typing ? {} : { epoch: get().epoch + 1 }) });
  if (dir) writeSetting(FILTERS_KEY(dir), next.refs.length ? { refs: next.refs } : undefined);
  void loadLog({ keep: true });
}
export const clearFilters = () => {
  set({ before: undefined, branchRow: undefined });
  setFilters({ refs: [], author: undefined, grep: undefined, datePreset: undefined, since: undefined, until: undefined, file: undefined, follow: undefined });
};
/** Removes one chip's filter (a history chip brings back the filters from before it, F10.6). */
export function clearFilter(key: string) {
  const f = get().filters;
  if (key.startsWith("ref:")) {
    const ref = key.slice(4);
    if (get().branchRow === ref) set({ branchRow: undefined });
    return setFilters({ refs: f.refs.filter((r) => r !== ref) });
  }
  if (key === "file" && get().before) {
    const b = get().before!;
    set({ before: undefined });
    return setFilters({ ...b });
  }
  if (key === "datePreset") return setFilters({ datePreset: undefined, since: undefined, until: undefined });
  setFilters({ [key]: undefined } as Partial<GitLogFilters>);
}
/**
 * "Show history" of a project file or folder (F10): the Git tab with the Path filter on it (a file
 * follows renames); the filters from before come back when its chip is cleared (F10.6).
 */
export function showHistory(path: string, opts: { folder?: boolean; dir?: string } = {}) {
  const dir = opts.dir ?? get().dir;
  if (dir && get().dir !== dir) openGitLog(dir);
  const f = get().filters;
  const before = get().before ?? (f.file ? undefined : f);
  set({ before, branchRow: undefined });
  setFilters({ refs: [], author: undefined, grep: undefined, datePreset: undefined, since: undefined, until: undefined, file: path.replace(/\/$/, ""), follow: !opts.folder });
  showGitLog();
}

/** A branch's history in the Git panel (the Compare list's branch rows, review Q5). */
export function showRefHistory(ref: string, dir?: string) {
  if (dir && get().dir !== dir) openGitLog(dir);
  set({ before: undefined, branchRow: undefined });
  setFilters({ refs: [ref], file: undefined, follow: false });
  showGitLog();
}

export const graphHidden = () => hidesGraph(get().filters) || get().filtered;

// ── selection and details ────────────────────────────────────────────────────────────────────────

let settle: ReturnType<typeof setTimeout> | undefined;
/** The details follow the selection after it settles (one /commit per settled row, F4.6). */
function scheduleDetails() {
  if (settle) clearTimeout(settle);
  settle = setTimeout(() => {
    settle = undefined;
    const s = get();
    if (s.selected.length !== 1) return void set({ shown: s.selected.length ? undefined : s.shown && !s.index.has(s.shown) ? s.shown : undefined, against: undefined });
    const sha = s.selected[0]!;
    if (s.shown !== sha) set({ shown: sha, against: undefined });
    void loadDetails(sha);
  }, CALM.detailsSettleMs);
}

const DETAILS_MAX = 200;
export async function loadDetails(sha: string, against?: string, force = false) {
  const dir = get().dir;
  if (!dir) return;
  const key = against ? `${sha}:${against}` : sha;
  if (!force && get().details[key] && !("error" in get().details[key]!)) return;
  // paths in the answer are relative to the project asked: never put into another one's cache (code review S4)
  try {
    const d = await fetchGitCommit(dir, sha, against);
    if (get().dir === dir) put(key, d.error ? { error: d.error } : d);
  } catch (e) {
    if (get().dir === dir) put(key, { error: (e as Error).message });
  }
}
function put(key: string, v: GitCommitDetails | { error: string }) {
  const details = { ...get().details, [key]: v };
  const keys = Object.keys(details);
  if (keys.length > DETAILS_MAX) for (const k of keys.slice(0, keys.length - DETAILS_MAX)) delete details[k];
  set({ details });
}
/** The details pane shows the files against another parent (merges). */
export function showAgainst(sha: string, against: string | undefined) {
  set({ shown: sha, against });
  void loadDetails(sha, against);
}

/** Picks rows: one (`single`), adds / removes one (`toggle`), or the range from the anchor (`range`). */
export function select(sha: string, mode: "single" | "toggle" | "range" = "single") {
  const s = get();
  markUserInput();
  if (mode === "toggle") {
    const has = s.selected.includes(sha);
    const selected = has ? s.selected.filter((x) => x !== sha) : [...s.selected, sha];
    set({ selected, cursor: sha, anchor: sha, notice: undefined });
  } else if (mode === "range" && s.anchor) {
    set({ selected: rangeBetween(s.commits.map((c) => c.sha), s.anchor, sha), cursor: sha, notice: undefined });
  } else set({ selected: [sha], cursor: sha, anchor: sha, notice: undefined });
  scheduleDetails();
}

/** Moves the cursor `delta` rows (⇧ extends); loads more near the end. */
export function moveCursor(delta: number, extend = false) {
  const s = get();
  if (!s.commits.length) return;
  const at = s.cursor !== undefined ? (s.index.get(s.cursor) ?? -1) : -1;
  const next = Math.max(0, Math.min(s.commits.length - 1, at < 0 ? 0 : at + delta));
  const sha = s.commits[next]!.sha;
  select(sha, extend ? "range" : "single");
  if (s.commits.length - next < 100) void loadMore();
}

/** Goes to a commit: selects it, loading pages until it's in the list, and scrolls it into the centre. */
export async function goToCommit(sha: string): Promise<boolean> {
  const dir = get().dir;
  if (!dir) return false;
  let i = get().index.get(sha);
  if (i === undefined) {
    try {
      const loc = await fetchGitLocate(dir, sha, filtersToParams(get().filters));
      if (get().dir !== dir) return false;
      if (loc.index >= 0 && (await loadUntil(loc.index))) i = get().index.get(sha);
    } catch {
      /* not found */
    }
  }
  if (get().dir !== dir) return false;
  if (i === undefined) {
    // not in the list shown: its details at once, and a notice with the ways to show it
    set({ selected: [], cursor: undefined, shown: sha, against: undefined, notice: sha });
    void loadDetails(sha);
    return false;
  }
  select(sha);
  set({ jump: { sha, n: (get().jump?.n ?? 0) + 1 } });
  return true;
}

/** "Show its history": the branch filter becomes that commit (the "from 1a2b3c4" chip). */
export function showHistoryOf(sha: string) {
  set({ notice: undefined });
  setFilters({ refs: [sha] });
  void (async () => {
    for (let t = 0; t < 50 && (get().pageLoading || !get().index.has(sha)); t++) await new Promise((ok) => setTimeout(ok, 100));
    if (get().index.has(sha)) {
      select(sha);
      set({ jump: { sha, n: (get().jump?.n ?? 0) + 1 } });
    }
  })();
}

// ── Go to hash / branch / tag (F5) ───────────────────────────────────────────────────────────────

export async function goTo(text: string): Promise<void> {
  const dir = get().dir;
  const q = text.trim();
  if (!dir || !q) return;
  const mine = ++gotoSeq;
  set({ goto: { state: "resolving", text: q } });
  let r: GitResolve;
  try {
    r = await fetchGitResolve(dir, q);
  } catch {
    r = { matches: [] };
  }
  if (mine !== gotoSeq || get().dir !== dir) return;
  // the same commit through a branch and a tag is still one place to go
  const commits = new Set(r.matches.map((m) => m.commit.sha));
  if (!r.matches.length) return void set({ goto: { state: "none", text: q } });
  if (commits.size > 1 || (r.matches.length > 1 && r.matches.some((m) => m.kind === "commit") && commits.size > 1)) return void set({ goto: { state: "ambiguous", text: q, matches: r.matches } });
  set({ goto: { state: "idle" } });
  await goToCommit(r.matches[0]!.commit.sha);
}
export const clearGoTo = () => set({ goto: { state: "idle" } });

// ── the Branches pane's flow (A20) ───────────────────────────────────────────────────────────────

export type HostLookup = { phase: "asking" } | { phase: "done"; requests: GitRequest[] } | { phase: "error"; error: string };

/** The host lookup of a commit's requests: only when Auto picks gh / glab; once per sha (F9.4). */
export const hostAsks = (tools: GitTools | undefined): "gh" | "glab" | undefined => (tools?.auto === "gh" || tools?.auto === "glab" ? tools.auto : undefined);
export async function loadCommitRequests(sha: string) {
  const dir = get().dir;
  if (!dir || !hostAsks(get().tools) || get().hosted[sha]) return;
  set({ hosted: { ...get().hosted, [sha]: { phase: "asking" } } });
  let next: HostLookup;
  try {
    const r = await fetchGitCommitRequests(dir, sha);
    next = r.error ? { phase: "error", error: r.error } : r.fallback && !r.requests.length ? { phase: "error", error: r.fallback } : { phase: "done", requests: r.requests };
  } catch (e) {
    next = { phase: "error", error: (e as Error).message };
  }
  if (get().dir === dir) set({ hosted: { ...get().hosted, [sha]: next } });
}

/** Ask again after an error (the line's Retry). */
export function retryCommitRequests(sha: string) {
  const { [sha]: _gone, ...rest } = get().hosted;
  set({ hosted: rest });
  void loadCommitRequests(sha);
}

/**
 * A branch's flow, kept while the refs don't move (refresh clears it); an error is shown but asked
 * again next time, and an answer for another project is dropped (code review S3).
 */
export async function loadFlow(ref: string) {
  const dir = get().dir;
  const had = get().flow[ref];
  if (!dir || (had && !had.error)) return;
  const fp = get().refs?.fingerprint;
  let f: GitBranchFlow;
  try {
    f = await fetchBranchFlow(dir, ref);
  } catch (e) {
    f = { error: (e as Error).message };
  }
  if (get().dir !== dir || get().refs?.fingerprint !== fp) return;
  set({ flow: { ...get().flow, [ref]: f } });
}

// ── Fetch ────────────────────────────────────────────────────────────────────────────────────────

let statusTimer: ReturnType<typeof setTimeout> | undefined;
export function flashStatus(text: string, tone?: "ok" | "error") {
  set({ status: { text, tone } });
  if (statusTimer) clearTimeout(statusTimer);
  statusTimer = setTimeout(() => get().status?.text === text && set({ status: undefined }), CALM.statusMs);
}

/** The panel's Fetch (the same route as the top bar's): then refs, log and the host's list again. */
export async function fetchRepo() {
  const dir = get().dir;
  if (!dir) return;
  set({ status: { text: "Fetching…" } });
  const before = new Set(get().refs?.remote.map((b) => b.name));
  try {
    const r = await gitAction("fetch", dir);
    if (r.error) return void set({ status: { text: r.error.startsWith("Couldn't fetch") ? r.error : `Couldn't fetch: ${r.error}`, tone: "error", retry: "fetch" } });
  } catch (e) {
    return void set({ status: { text: `Couldn't fetch: ${(e as Error).message}`, tone: "error", retry: "fetch" } });
  }
  await refresh("fetch");
  const added = (get().refs?.remote ?? []).filter((b) => !before.has(b.name)).length;
  flashStatus(added ? `Fetched · ${added} new ${added === 1 ? "branch" : "branches"}` : "Fetched", "ok");
}

/** Forgets the repository (a project closed, tests). */
export function resetGitLog() {
  logAbort?.abort();
  seq++;
  gotoSeq++;
  cancelRefresh();
  set({ ...initial(), dir: undefined, filters: NO_FILTERS, before: undefined });
}

/** Tests and the e2e (the store, as window.__pv is the explorer's). */
if (typeof window !== "undefined" && import.meta.env?.DEV) (window as unknown as { __pvGitLog?: typeof useGitLog }).__pvGitLog = useGitLog;

/** Focus in the log (⌘9, F3): the grid, once the panel has rendered. */
export function focusGitLog() {
  if (typeof document === "undefined") return;
  requestAnimationFrame(() => requestAnimationFrame(() => document.querySelector<HTMLElement>(".pv-gitlog__grid")?.focus()));
}

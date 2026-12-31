import { type ChangedRunAnswer, isE2eRunner, type TestFileResult, type TestPackage, type TestResult, type TestRunEvent, type TestRunMode, type TestRunSummary, type TestScope, type TestsInfo, type TestsState, type TestsWatchEvent } from "@pervidere/schema/tests";
import { useEffect, useMemo, useState } from "react";
import { create } from "zustand";
import { useExplorer, codeShown } from "../store.ts";
import { readSetting, readTestsWatch, writeSetting, writeTestsWatch } from "./settings.ts";
import { createWatch, WATCH_OFF, type WatchController, type WatchStart, type WatchView } from "./testsWatch.ts";
import { readNdjson } from "./api.ts";
import { debugCommand, followDebugger, sendBreakpoints, setBreakpoint, shortSite, useDebugger } from "./debugger.ts";
import { saveWatchers, useCodeEditor } from "./codeEditor.ts";
import { INSTALL_SCRIPT } from "@pervidere/schema";
import { showPanel } from "./panel.ts";
import { useScripts } from "./scripts.ts";
import { codeScope, type Filter, packageOfFile, type RunCtx } from "./testsView.ts";
import { calloutFromRun, exposeCoverage, noteProviderMissing, onCoverageSnapshot, onFilesChanged, takeCoverageState, useCoverage } from "./coverage.ts";
import { changeListeners } from "./watch.ts";

/*
 * The Tests workspace's state (F4): what the server detected and discovered (/api/tests), the stored
 * results, the run on screen and its output. Events are taken in batches of 250 ms (D9: at most 4
 * renders a second, the last one at the end). Persisted: the filter (pervidere.testsFilter), the open rows
 * and the pick per project (pervidere.testsOpen:<root>, pervidere.testsPicked:<root>), the detail tab (pervidere.testsTab).
 */

export type TestsTab = "result" | "output" | "coverage";
/** A row of the tree: a package (`pkg:<dir>`), a file (`file:<path>`) or a test / suite (its id). */
export type RowKey = string;
export const pkgKey = (dir: string) => `pkg:${dir}`;
/** A package entry's row: `pkg:<dir>` for the unit runner, `pkg:<dir>#playwright` for an e2e entry of the same folder (B1). */
export const pkgRowKey = (p: Pick<TestPackage, "dir" | "runner">) => (isE2eRunner(p.runner) ? `pkg:${p.dir}#${p.runner}` : pkgKey(p.dir));
export function parsePkgKey(key: string): { dir: string; e2e: boolean } {
  const m = /^pkg:(.*?)(#(?:playwright|cypress))?$/.exec(key);
  return { dir: m?.[1] ?? key.slice(4), e2e: !!m?.[2] };
}
export const fileKey = (file: string) => `file:${file}`;

interface TestsStore extends RunCtx {
  root?: string;
  info?: TestsInfo;
  loading: boolean;
  error?: string;
  runs: TestRunSummary[];
  output: string;
  picked?: RowKey;
  /** Rows folded (the tree starts open). */
  folded: Record<RowKey, true>;
  filter: Filter;
  tab: TestsTab;
  /** The run being started (the button's "Starting…" until the server answers). */
  starting?: TestRunMode;
  /** Bumped when the Playwright Browsers choice changes (menus re-read it). */
  projectsTick?: number;
  /** The package whose setup popover is open (its row key, `pkgRowKey`). */
  setupFor?: string;
  /** The last "Run tests for my changes" (F17): the other packages it touched, the changed files no test is linked to. */
  changedNote?: { more: string[]; unlinked: string[] };
  /** Watch mode of this project (spec test-watch F2; lib/testsWatch.ts). */
  watch: WatchView;
}

const OUTPUT_KEEP = 400_000;
const FILTER_KEY = "pervidere.testsFilter";
const TAB_KEY = "pervidere.testsTab";
const pickedKey = (root: string) => `pervidere.testsPicked:${root}`;
const foldedKey = (root: string) => `pervidere.testsOpen:${root}`;
// (unset settings are removed, not stored as null: an older build stored null, which reads as null
// for an object fallback, so the reads take null as unset too)
/** Tests was the space on screen in this project (spec F4: a reload enters it again once /api/tests answers). */
const spaceKey = (root: string) => `pervidere.testsSpace:${root}`;
let spaceRestoredFor: string | undefined;

/** The filter kept (tester m1's reload: a cleared filter stored as null crashed the side panel). */
export function storedFilter(): Filter {
  const f = readSetting<Partial<Filter> | null>(FILTER_KEY, null);
  return f && typeof f === "object" && typeof f.text === "string" ? { text: f.text, ...(f.status ? { status: f.status } : {}) } : { text: "" };
}

export const useTests = create<TestsStore>(() => ({
  loading: false,
  results: {},
  fileResults: {},
  done: {},
  runs: [],
  output: "",
  folded: {},
  watch: WATCH_OFF,
  filter: storedFilter(),
  tab: readSetting<TestsTab>(TAB_KEY, "result"),
}));

const rootNow = () => useExplorer.getState().snapshot?.rootDir;

export async function getJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const data = (await res.json().catch(() => ({ error: `HTTP ${res.status}` }))) as T | { error: string };
  if (!res.ok || (data && typeof data === "object" && "error" in (data as object))) {
    const err = new Error((data as { error?: string }).error ?? `HTTP ${res.status}`) as Error & { status?: number; body?: unknown };
    err.status = res.status;
    err.body = data;
    throw err;
  }
  return data as T;
}
const post = <T>(sub: string, body: Record<string, unknown>) => getJson<T>(`/api/tests${sub}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path: rootNow(), ...body }) });

/** Loads what the server knows of the open project's tests (detection, discovery, links). */
export async function loadTests(refresh = false) {
  const root = rootNow();
  if (!root) return;
  if (useTests.getState().root !== root) switchRoot(root);
  useTests.setState({ loading: true });
  try {
    const info = await getJson<TestsInfo>(`/api/tests?path=${encodeURIComponent(root)}${refresh ? "&refresh=1" : ""}`);
    if (rootNow() !== root) return;
    useTests.setState({ info, loading: false, error: undefined });
    restoreSpace(root, info);
  } catch (e) {
    if (rootNow() === root) useTests.setState({ loading: false, error: (e as Error).message });
  }
}

/** Once per project and session, after its first answer: Tests entered again when it was open (tester m1). */
function restoreSpace(root: string, info: TestsInfo) {
  if (spaceRestoredFor === root) return;
  spaceRestoredFor = root;
  const ex = useExplorer.getState();
  if (!readSetting<boolean>(spaceKey(root), false)) return;
  if (!info.packages.length) return writeSetting(spaceKey(root), undefined);
  if (!ex.pluginSpace) ex.enterPluginSpace("tests");
}

/** The stored results and runs (a reload, another tab of the app): the running run is followed again. */
export async function loadTestState() {
  const root = rootNow();
  if (!root) return;
  try {
    const st = await getJson<TestsState>(`/api/tests/state?path=${encodeURIComponent(root)}`);
    if (rootNow() !== root) return;
    const results: Record<string, TestResult> = {};
    for (const r of st.results) results[r.id] = r;
    const fileResults: Record<string, TestFileResult> = {};
    for (const f of st.fileResults) fileResults[f.file] = f;
    const run = st.runs[0];
    useTests.setState({ results, fileResults, runs: st.runs, run, done: {} });
    takeCoverageState(st.coverage);
    if (run?.status === "running") void follow(run, 0);
  } catch {
    /* the server may not have the route (an older sidecar) */
  }
}

function switchRoot(root: string) {
  stopFollowing();
  // watch mode: the old project's stream stops, this one's starts once its tests are read, if it's on (2.8)
  watch?.setRoot(root);
  takeCoverageState(undefined);
  useTests.setState({ root, info: undefined, results: {}, fileResults: {}, run: undefined, runs: [], output: "", done: {}, picked: readSetting<string | null>(pickedKey(root), null) ?? undefined, folded: readSetting<Record<string, true> | null>(foldedKey(root), null) ?? {}, error: undefined });
}

// ── following a run ───────────────────────────────────────────────────────────────────────────────

let abort: AbortController | undefined;
let queue: TestRunEvent[] = [];
let flushTimer: ReturnType<typeof setTimeout> | undefined;
const FRAME_MS = 250;

function stopFollowing() {
  abort?.abort();
  abort = undefined;
  queue = [];
  clearTimeout(flushTimer);
  flushTimer = undefined;
}

/** Applies a batch of events in one state change (D9). */
export function applyEvents(events: readonly TestRunEvent[]) {
  if (!events.length) return;
  const s = useTests.getState();
  let results = s.results;
  let fileResults = s.fileResults;
  let done = s.done;
  let output = s.output;
  let run = s.run;
  let runs = s.runs;
  for (const e of events) {
    if (e.type === "test") {
      if (results === s.results) results = { ...results };
      results[e.result.id] = e.result;
    } else if (e.type === "file" && e.state === "done") {
      if (done === s.done) done = { ...done };
      done[e.file] = true;
      if (e.result) {
        if (fileResults === s.fileResults) fileResults = { ...fileResults };
        fileResults[e.file] = e.result;
      }
    } else if (e.type === "out") output = (output + e.text).slice(-OUTPUT_KEEP);
    else if (e.type === "coverage") onCoverageSnapshot(e.snapshot);
    else if (e.type === "exit") {
      run = e.run;
      // results this run made stale (a file it ran whole no longer reports them)
      if (e.run.pruned?.length) {
        if (results === s.results) results = { ...results };
        for (const id of e.run.pruned) delete results[id];
      }
      runs = [e.run, ...runs.filter((r) => r.id !== e.run.id)];
      calloutFromRun(e.run, s.info?.packages.find((p) => p.dir === e.run.package && !isE2eRunner(p.runner)));
      // Playwright said a browser is missing (F2, AC2.7): the exact command, copied on request, never run
      const hint = e.run.installHint;
      if (hint) useExplorer.getState().notify(`${hint.why}. Run: ${hint.command}`, "warning", { label: "Copy command", run: () => void navigator.clipboard?.writeText(hint.command).catch(() => {}) });
    }
  }
  useTests.setState({ results, fileResults, done, output, run, runs });
}

async function follow(run: TestRunSummary, from: number) {
  stopFollowing();
  const mine = new AbortController();
  abort = mine;
  let ended = false;
  const take = (e: TestRunEvent | { type: "missing" }) => {
    if (e.type === "missing") return;
    queue.push(e);
    if (e.type === "exit") return (ended = true), flush();
    flushTimer ??= setTimeout(flush, FRAME_MS);
  };
  const flush = () => {
    clearTimeout(flushTimer);
    flushTimer = undefined;
    const batch = queue;
    queue = [];
    applyEvents(batch);
  };
  try {
    const res = await fetch(`/api/tests/events?id=${encodeURIComponent(run.id)}&from=${from}`, { signal: mine.signal });
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let rest = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      rest += decoder.decode(value, { stream: true });
      const lines = rest.split("\n");
      rest = lines.pop()!;
      for (const line of lines) if (line) take(JSON.parse(line));
    }
    flush();
  } catch {
    /* aborted, or the server went away */
  }
  // S5: the stream ended with no exit (the run was dropped: "missing", the server restarted, the
  // network broke): the server's view replaces the run on screen, so it doesn't stay Running… for good
  if (!ended && abort === mine && !mine.signal.aborted) {
    flush();
    abort = undefined;
    setTimeout(() => void loadTestState(), RESYNC_MS);
  }
}
const RESYNC_MS = 300;

// ── actions ───────────────────────────────────────────────────────────────────────────────────────

/** A run the server started: on screen, followed (its output from the start). */
function takeStarted(answer: ChangedRunAnswer, mode: TestRunMode, changed: boolean): TestRunSummary {
  const { more, unlinked, ...run } = answer;
  if (mode === "coverage") useCoverage.setState({ callout: undefined });
  useTests.setState({ run, runs: [run, ...useTests.getState().runs], output: "", done: {}, starting: undefined, changedNote: changed ? { more: more ?? [], unlinked: unlinked ?? [] } : undefined });
  void follow(run, 0);
  return run;
}
/** A run started elsewhere (the check after an AI's turn), on screen here too. */
export const showStartedRun = (run: TestRunSummary) => void takeStarted(run, "run", false);
type RunError = Error & { status?: number; body?: { running?: TestRunSummary; error?: string; provider?: string; package?: string; install?: string } };
/** Another run began first (409 with it): that one is shown and followed, from its start (N8). */
function followBusy(err: RunError): boolean {
  if (err.status !== 409 || !err.body?.running) return false;
  useTests.setState({ run: err.body.running, output: "", done: {} });
  void follow(err.body.running, 0);
  return true;
}
const providerMissing = (err: RunError, pkg: string) => err.status === 409 && err.body?.error === "coverage-provider" && (noteProviderMissing({ provider: err.body.provider ?? "", package: err.body.package ?? pkg, install: err.body.install ?? "" }), true);

/** Starts a run of `scope` (F3). Debug sends the breakpoints first (A4) and shows the run's output. */
export async function runTests(scope: TestScope, mode: TestRunMode = "run", changed?: readonly string[]): Promise<TestRunSummary | undefined> {
  const root = rootNow();
  if (!root || useTests.getState().starting) return undefined;
  useTests.setState({ starting: mode });
  try {
    if (mode === "debug") {
      // pauses come through the debugger's events (the Debug tab); breakpoints are sent first (A4)
      followDebugger();
      await sendBreakpoints();
    }
    // Run tests for my changes (F17): the server picks the linked tests and the package
    const answer = changed ? await post<ChangedRunAnswer>("/run-changed", { files: changed, mode }) : await post<TestRunSummary>("/run", { scope, mode });
    return takeStarted(answer, mode, !!changed);
  } catch (e) {
    useTests.setState({ starting: undefined });
    const err = e as RunError;
    // coverage can't run: the callout says why and what to type (F8), no toast
    if (providerMissing(err, scope.package)) return undefined;
    if (changed && err.status === 400 && err.message === NO_LINKED) return void useExplorer.getState().notify(NO_LINKED, "info", { label: "Run all", run: () => void runAll(mode) });
    followBusy(err);
    useExplorer.getState().notify(err.message, "failed");
    return undefined;
  }
}

/** Watch mode (spec test-watch F2): run-changed with `trigger: "watch"`, silent (never a toast); the controller (lib/testsWatch.ts) reads the outcome. */
export async function startWatchRun(files: readonly string[], mode: "run" | "coverage"): Promise<WatchStart> {
  if (!rootNow()) return { error: "No project" };
  if (useTests.getState().starting || useTests.getState().run?.status === "running") return { busy: true };
  useTests.setState({ starting: mode });
  try {
    const answer = await post<ChangedRunAnswer>("/run-changed", { files, mode, trigger: "watch" });
    return { run: takeStarted(answer, mode, true) };
  } catch (e) {
    useTests.setState({ starting: undefined });
    const err = e as RunError;
    if (providerMissing(err, "")) return { provider: true };
    if (err.status === 400 && err.message === NO_LINKED) return { noLinked: true };
    if (err.status === 409) return (followBusy(err), { busy: true });
    return { error: err.message };
  }
}

/** run-changed's answer when no test is linked to the changed files (F17 AC 7). */
export const NO_LINKED = "No tests are linked to the changed files";

/** Run tests for my changes (F17): one run of the linked tests (the package with the most of them). */
export const runChangedFiles = (files: readonly string[], mode: TestRunMode = "run") => runTests({ package: "" }, mode, files);

export async function stopTests(id?: string) {
  const run = useTests.getState().run;
  if (!id && (!run || run.status !== "running")) return;
  try {
    await post("/stop", { id: id ?? run!.id });
  } catch (e) {
    useExplorer.getState().notify((e as Error).message, "failed");
  }
}

/**
 * Not installed (F1): the folder's `(install)` script runs in the Scripts console, which comes up;
 * the tests are read again once it ends.
 */
export function installRunner() {
  const before = useScripts.getState().runs[INSTALL_SCRIPT]?.summary.id;
  showPanel("scripts");
  void useScripts.getState().run(INSTALL_SCRIPT);
  const off = useScripts.subscribe((s) => {
    const r = s.runs[INSTALL_SCRIPT]?.summary;
    if (!r || r.id === before || r.status === "running") return;
    off();
    void loadTests(true);
  });
  setTimeout(off, 15 * 60_000);
}

export async function clearTestResults() {
  try {
    await post("/clear", {});
    useTests.setState({ results: {}, fileResults: {}, runs: [], run: undefined, output: "", done: {} });
  } catch (e) {
    useExplorer.getState().notify((e as Error).message, "failed");
  }
}

export function pickRow(key: RowKey | undefined) {
  useTests.setState({ picked: key });
  const root = useTests.getState().root;
  if (root) writeSetting(pickedKey(root), key);
}
export function toggleRow(key: RowKey, open?: boolean) {
  const folded = { ...useTests.getState().folded };
  const willOpen = open ?? !!folded[key];
  if (willOpen) delete folded[key];
  else folded[key] = true;
  useTests.setState({ folded });
  const root = useTests.getState().root;
  if (root) writeSetting(foldedKey(root), Object.keys(folded).length ? folded : undefined);
}
export function setFolded(folded: Record<RowKey, true>) {
  useTests.setState({ folded });
  const root = useTests.getState().root;
  if (root) writeSetting(foldedKey(root), Object.keys(folded).length ? folded : undefined);
}
export function setTestsFilter(filter: Filter) {
  useTests.setState({ filter });
  writeSetting(FILTER_KEY, filter.text || filter.status ? filter : undefined);
}
export function setTestsTab(tab: TestsTab) {
  useTests.setState({ tab });
  writeSetting(TAB_KEY, tab);
}

/** Opens the Tests workspace (the rail item, "Show in Tests"), with a row picked. */
export function showTests(pick?: RowKey) {
  const ex = useExplorer.getState();
  if (ex.pluginSpace?.view !== "tests") ex.enterPluginSpace("tests");
  if (pick) {
    pickRow(pick);
    // its parents open
    const folded = { ...useTests.getState().folded };
    const file = pick.startsWith("file:") ? pick.slice(5) : pick.includes("::") ? pick.slice(0, pick.indexOf("::")) : undefined;
    const f = file ? useTests.getState().info?.files.find((x) => x.file === file) : undefined;
    if (f) {
      const owner = packageOfFile(useTests.getState().info, f);
      delete folded[owner ? pkgRowKey(owner) : pkgKey(f.package)];
      if (!pick.startsWith("file:")) delete folded[fileKey(f.file)];
      setFolded(folded);
    }
  }
}
export function leaveTests() {
  const ex = useExplorer.getState();
  if (ex.pluginSpace?.view === "tests") ex.leavePluginSpace();
}

/** Where the debugger is paused in a debug test run ("debug-me.mjs:2", D14), else undefined. */
export function pausedSite(): string | undefined {
  const run = useTests.getState().run;
  const p = useDebugger.getState().status?.paused;
  if (!p || run?.mode !== "debug" || run.status !== "running" || p.where !== "server") return undefined;
  const f = p.frames.find((x) => x.file && x.line) ?? p.frames[0];
  return shortSite(f?.file, f?.line) || "a breakpoint";
}
export const usePausedSite = () => {
  useDebugger((s) => s.status?.paused);
  useTests((s) => s.run);
  return pausedSite();
};

// ── watch mode (spec test-watch) ──────────────────────────────────────────────────────────────────

let watch: WatchController | undefined;
/** Files saved in the app's editor, and when (the loop guard never counts a user's save). */
const userSaves = new Map<string, number>();

/** GET /api/tests/watch as NDJSON; `ended` once when it closes or fails, never after the returned stop. */
function openWatchStream(root: string, onEvent: (e: TestsWatchEvent) => void, ended: () => void): () => void {
  const ctl = new AbortController();
  void (async () => {
    try {
      const res = await fetch(`/api/tests/watch?path=${encodeURIComponent(root)}`, { signal: ctl.signal });
      if (res.ok && res.body) await readNdjson<TestsWatchEvent>(res.body, onEvent);
    } catch {
      /* aborted, or the server went away */
    }
    if (!ctl.signal.aborted) ended();
  })();
  return () => ctl.abort();
}

function watchController(): WatchController {
  watch ??= createWatch({
    now: () => {
      const s = useTests.getState();
      return { ...(s.info ? { info: s.info } : {}), ...(s.run ? { run: s.run } : {}), starting: !!s.starting };
    },
    start: (files, mode): Promise<WatchStart> => startWatchRun(files, mode),
    stop: (id) => stopTests(id),
    open: openWatchStream,
    publish: (v) => useTests.setState({ watch: v }),
    load: readTestsWatch,
    save: writeTestsWatch,
    savedByUser: (f) => Date.now() - (userSaves.get(f) ?? 0) < 3000,
  });
  return watch;
}

/** Watch on / off for the open project (the toolbar, the test bar, the status item, the palette, menus). */
export const toggleWatch = (on = !useTests.getState().watch.on) => watchController().setOn(on);
/** Watch runs with coverage (the lens refreshes). */
export const toggleWatchCoverage = (on = !useTests.getState().watch.coverage) => watchController().setCoverage(on);
export const retryWatch = () => watchController().retry();
export const resumeWatch = () => watchController().resume();
// ── wiring ────────────────────────────────────────────────────────────────────────────────────────

let started = false;
let lastFocusRefresh = 0;
const FOCUS_REFRESH_MS = 5000;
/** Loads on the first project and on each switch; reads the tests again after files are written (D13). */
export function startTests() {
  if (started) return;
  started = true;
  // the e2e's handle (e2e/tests.ts), as `__pv` is the store's
  if (import.meta.env.DEV && typeof window !== "undefined") (window as unknown as { __pvTests: unknown }).__pvTests = { store: useTests, setBreakpoint, debugCommand, debugger: useDebugger };
  let root = rootNow();
  const w = watchController();
  // the controller follows the store: a run ended (the queue, a restart), the tests read again (the stream)
  useTests.subscribe((s, p) => {
    if (s.run === p.run && s.starting === p.starting && s.info === p.info) return;
    w.kick();
    if (s.info !== p.info && s.watch.ready !== w.view().ready) useTests.setState({ watch: w.view() });
  });
  if (root) {
    void loadTests();
    void loadTestState();
  }
  useExplorer.subscribe((s, p) => {
    const now = s.snapshot?.rootDir;
    // the space on screen, kept per project (not while switching projects: the old one keeps its flag)
    if (now && now === p.snapshot?.rootDir && now === root && s.pluginSpace !== p.pluginSpace) {
      const on = s.pluginSpace?.view === "tests";
      if (on !== (p.pluginSpace?.view === "tests")) writeSetting(spaceKey(now), on || undefined);
    }
    if (now === root) return;
    root = now;
    if (now) {
      void loadTests();
      void loadTestState();
    } else {
      stopFollowing();
      w.setRoot(undefined);
    }
  });
  let written = useCodeEditor.getState().written;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const refreshSoon = () => {
    clearTimeout(timer);
    timer = setTimeout(() => void loadTests(true), 400);
  };
  useCodeEditor.subscribe((s) => {
    if (s.written === written) return;
    written = s.written;
    refreshSoon();
  });
  // a save (⌘S) too: the file's new mtime makes its results stale (D13, tester m2), its tests may have moved
  saveWatchers.add(refreshSoon);
  saveWatchers.add((file) => userSaves.set(file, Date.now()));
  // coverage marks of a file saved or changed on disk are read again (A38)
  saveWatchers.add((file) => onFilesChanged([file]));
  changeListeners.add((dir, files) => {
    if (dir === rootNow()) onFilesChanged(files);
  });
  exposeCoverage();
  if (typeof window !== "undefined")
    window.addEventListener("focus", () => {
      if (!useTests.getState().info) return;
      // a full refresh (git ls-files, detection, a stat per test file) at most every 5 s (N7)
      if (Date.now() - lastFocusRefresh >= FOCUS_REFRESH_MS) {
        lastFocusRefresh = Date.now();
        void loadTests(true);
      }
      // a run that ended or was dropped while the window was away (S5)
      if (useTests.getState().run?.status === "running") void loadTestState();
    });
}

// ── scopes the UI runs ────────────────────────────────────────────────────────────────────────────

/** The package "Run all" means: the picked row's, else the one with the most test files that can run. */
export function defaultPackage(): string | undefined {
  const { info, picked } = useTests.getState();
  if (!info) return undefined;
  const ready = new Set(info.packages.filter((p) => p.state === "ready" && p.can.run).map((p) => p.dir));
  const pickedPkg = picked?.startsWith("pkg:") ? parsePkgKey(picked).dir : info.files.find((f) => picked === fileKey(f.file) || picked?.startsWith(`${f.file}::`))?.package;
  if (pickedPkg !== undefined && ready.has(pickedPkg)) return pickedPkg;
  const count = new Map<string, number>();
  for (const f of info.files) if (ready.has(f.package) && !f.e2e) count.set(f.package, (count.get(f.package) ?? 0) + 1);
  return [...count].sort((a, b) => b[1] - a[1])[0]?.[0];
}
export const canRunPackage = (dir: string) => !!useTests.getState().info?.packages.some((p) => p.dir === dir && p.state === "ready" && p.can.run);
export const canDebugPackage = (dir: string) => !!useTests.getState().info?.packages.some((p) => p.dir === dir && p.state === "ready" && p.can.debug);

/** Playwright's chosen projects for a package (the Browsers picker, F2 AC2.6), kept per project and package. */
const projectsKey = (dir: string) => `pervidere.pwProjects:${rootNow() ?? ""}:${dir}`;
export const chosenProjects = (dir: string): string[] | undefined => readSetting<string[] | undefined>(projectsKey(dir), undefined);
/** The projects a run sends: the choice, else every one whose browser is installed, else the first (spec F2). */
export function projectsFor(p: Pick<TestPackage, "dir" | "can">): string[] | undefined {
  const all = p.can.browsers ?? [];
  const chosen = chosenProjects(p.dir)?.filter((n) => all.some((b) => b.name === n));
  if (chosen?.length) return chosen;
  const installed = all.filter((b) => b.installed).map((b) => b.name);
  return installed.length ? installed : all[0] ? [all[0].name] : undefined;
}
/** Turns a project on or off in the Browsers picker (never all off). */
export function toggleProject(p: Pick<TestPackage, "dir" | "can">, name: string) {
  const now = projectsFor(p) ?? [];
  const next = now.includes(name) ? now.filter((n) => n !== name) : [...now, name];
  if (next.length) writeSetting(projectsKey(p.dir), next);
  useTests.setState({ projectsTick: (useTests.getState().projectsTick ?? 0) + 1 });
}
/** The e2e part of a scope: `e2e` and the chosen projects, for a Playwright entry's dir. */
function e2eScope(dir: string): Pick<TestScope, "e2e" | "projects"> {
  const p = useTests.getState().info?.packages.find((x) => x.dir === dir && x.runner === "playwright");
  const projects = p ? projectsFor(p) : undefined;
  return { e2e: true, ...(projects?.length ? { projects } : {}) };
}

export function runAll(mode: TestRunMode = "run", pkg = defaultPackage(), e2e = false) {
  if (pkg !== undefined) return runTests({ package: pkg, ...(e2e ? e2eScope(pkg) : {}) }, mode);
  useExplorer.getState().notify("No tests here can be run", "warning");
  return Promise.resolve(undefined);
}
export function runFailed(pkg = defaultPackage()) {
  return pkg !== undefined ? runTests({ package: pkg, failed: true }) : Promise.resolve(undefined);
}
/** Runs test files (one package: the first file's). */
export function runFiles(files: readonly string[], mode: TestRunMode = "run") {
  const info = useTests.getState().info;
  const pkg = info?.files.find((f) => f.file === files[0])?.package;
  if (pkg === undefined) return Promise.resolve(undefined);
  const mine = files.filter((f) => info!.files.some((x) => x.file === f && x.package === pkg));
  const e2e = !!info?.files.find((f) => f.file === files[0])?.e2e;
  return runTests({ package: pkg, files: mine, ...(e2e ? e2eScope(pkg) : {}) }, mode);
}
/** Runs tests / suites by id (one file's package). */
export function runNodes(ids: readonly string[], mode: TestRunMode = "run") {
  const file = ids[0]?.slice(0, ids[0].indexOf("::"));
  const f = useTests.getState().info?.files.find((x) => x.file === file);
  return f ? runTests({ package: f.package, tests: [...ids], ...(f.e2e ? e2eScope(f.package) : {}) }, mode) : Promise.resolve(undefined);
}

/**
 * ⌃⇧R / ⌃⇧D (testRun / testDebug): the picked row while the Tests workspace is shown, else in Code the
 * test around the caret of a test file (the file outside every test) or a source file's tests; elsewhere the shown
 * element's file's tests (F10). Nothing to run says so.
 */
export function runInContext(mode: "run" | "debug") {
  const ex = useExplorer.getState();
  const st = useTests.getState();
  if (st.run?.status === "running") return void ex.notify("A run is in progress: Stop it in Tests", "warning");
  if (ex.pluginSpace?.view === "tests" && st.picked) {
    const p = st.picked;
    if (p.startsWith("pkg:")) {
      const { dir, e2e } = parsePkgKey(p);
      const entry = st.info?.packages.find((x) => pkgRowKey(x) === p);
      if (e2e && (entry?.state !== "ready" || mode === "debug")) return void ex.notify((mode === "debug" ? entry?.debugNote?.why : entry?.why) ?? "End-to-end tests can't run from here", "warning");
      return void runAll(mode, dir, e2e);
    }
    if (p.startsWith("file:")) return void runFiles([p.slice(5)], mode);
    return void runNodes([p], mode);
  }
  // in Tests with nothing picked: not the Code file hidden under the workspace (N9)
  if (ex.pluginSpace?.view === "tests") return void ex.notify("Pick a test, a file or a package in Tests first", "warning");
  const { active: file, caret } = useCodeEditor.getState();
  const inCode = !!file && codeShown(ex);
  // a test file: the test around the caret (M1), else the file; a source file: its tests.
  // Elsewhere (diagram, render tree, call tree…): the shown element's file (F10, impl review R1)
  const shown = ex.inspectedId ?? ex.selectedId;
  const target = inCode ? file : shown ? ex.snapshot?.nodes[shown]?.filePath : undefined;
  const scope = target ? codeScope(st.info, target, inCode ? caret[target]?.line : undefined) : undefined;
  if (scope && "tests" in scope) return void runNodes(scope.tests, mode);
  if (scope?.files.length) return void runFiles(scope.files, mode);
  ex.notify(inCode ? "No tests for this file: open a test file or one with tests, or pick a test in Tests" : "No tests for the element shown: select one whose file has tests, or pick a test in Tests", "warning");
}

/** The store's run context, for the pure helpers (lib/testsView.ts). */
export function useRunCtx(): RunCtx {
  const results = useTests((s) => s.results);
  const fileResults = useTests((s) => s.fileResults);
  const run = useTests((s) => s.run);
  const done = useTests((s) => s.done);
  return useMemo(() => ({ results, fileResults, done, ...(run ? { run } : {}) }), [results, fileResults, run, done]);
}

/** The time, moved on every `ms` ("2 min ago"). */
export function useNow(ms = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

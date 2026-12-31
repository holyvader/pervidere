import type { CoverageMode, CoverageState, CoverageSnapshotInfo, CoverageSummary, CoverageSummaryRow, FileCoverage } from "@pervidere/schema/coverage";
import type { TestPackage, TestRunSummary, TestScope } from "@pervidere/schema/tests";
import { useEffect, useMemo } from "react";
import { create } from "zustand";
import { useExplorer } from "../store.ts";
import { readSetting, writeSetting } from "./settings.ts";
import { type ElementCov, elementCoverage } from "./coverageLens.ts";

/*
 * Coverage in the viewer (F8, F11, F12): the lens's mode (one writer, `setCoverageMode`), the shown run per package (the newest, or one picked for the
 * session), the per-file data fetched on demand and cached per run, and the "provider missing"
 * callout. Kept: `pervidere.coverageMode` and `pervidere.coverageLast`. Nothing about it redraws the graph.
 */

export type LensMode = Exclude<CoverageMode, "off">;
export interface ProviderCallout {
  provider: string;
  package: string;
  install: string;
}
interface CoverageStore {
  mode: CoverageMode;
  /** What the key and the chips turn on. */
  last: LensMode;
  /** Shown run per package (`""` = the project's root package). */
  summaries: Record<string, CoverageSummary>;
  /** A run picked for the session, per package (the run picker). */
  picked: Record<string, string>;
  /** The project's runs, newest first (the run picker). */
  snapshots: CoverageSnapshotInfo[];
  /** `${snapshot}|${file}` → data, `null` when that run has none for the file. */
  files: Record<string, FileCoverage | null>;
  callout?: ProviderCallout;
  /** The What's missing popover: for this file, at this point (the test bar's link, the strip's menu). */
  missingFor?: { file: string; x: number; y: number };
  /** Bumped when files change on disk (the watcher, a save): Changed lines reads its lines again. */
  diskGen: number;
  /** Follow between the panes (F16, `pervidere.coverageSync`): a pick in one pane marks the other. */
  sync: boolean;
  /** The one shared highlight of side by side (F16): written on a deliberate act, read by the other pane. */
  focus?: CovFocus;
  /** A site the Code pane flashes (a tree row picked with the lens on, F16). */
  flash?: CovFlash;
  /** The focus found nothing in the main view's shown part: the bar's "Show `fee` in the tree" chip. */
  away?: { id: string; name: string; view: "tree" | "calls" | "diagram"; seq: number };
}
/** A place in a file the panes share (F16): a line, or a range (an arm, a call). Columns 0-based. */
export interface CovFocus {
  file: string;
  line: number;
  col?: number;
  endLine?: number;
  endCol?: number | null;
  from: "code" | "tree" | "calls" | "diagram";
  seq: number;
}
export interface CovFlash {
  file: string;
  line: number;
  col: number;
  /** jsx / call: its extent on the line is read from the editor's text (siteExtent); range: up to endLine / endCol (null: the line's end). */
  kind: "jsx" | "call" | "range";
  endLine?: number;
  endCol?: number | null;
  state: CoverageState;
  seq: number;
  at: number;
}

const MODE_KEY = "pervidere.coverageMode";
const LAST_KEY = "pervidere.coverageLast";
const SYNC_KEY = "pervidere.coverageSync";
const MODES: CoverageMode[] = ["off", "all", "changed"];

export const useCoverage = create<CoverageStore>(() => ({
  mode: MODES.includes(readSetting<CoverageMode>(MODE_KEY, "off")) ? readSetting<CoverageMode>(MODE_KEY, "off") : "off",
  last: readSetting<LensMode>(LAST_KEY, "all") === "changed" ? "changed" : "all",
  summaries: {},
  picked: {},
  snapshots: [],
  files: {},
  sync: readSetting<boolean>(SYNC_KEY, true) !== false,
  diskGen: 0,
}));

/** Follow between the panes on / off (F16 AC 6; kept). */
export function setCoverageSync(on: boolean) {
  useCoverage.setState({ sync: on, ...(on ? {} : { focus: undefined, away: undefined }) });
  writeSetting(SYNC_KEY, on ? undefined : false);
}

const rootNow = () => useExplorer.getState().snapshot?.rootDir;

async function getJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const data = (await res.json().catch(() => ({ error: `HTTP ${res.status}` }))) as T | { error: string };
  if (!res.ok) {
    const err = new Error((data as { error?: string })?.error ?? `HTTP ${res.status}`) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }
  return data as T;
}
const postJson = <T>(sub: string, body: Record<string, unknown>) => getJson<T>(`/api/tests${sub}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path: rootNow(), ...body }) });

// ── the mode ─────────────────────────────────────────────────────────────────────────────────────

/** The one writer of the lens's mode (F12): the key, the bar's switch, the chips, the status item and the palette all call it. */
export function setCoverageMode(mode: CoverageMode) {
  const s = useCoverage.getState();
  if (s.mode === mode) return;
  useCoverage.setState({ mode, ...(mode !== "off" ? { last: mode } : { focus: undefined, away: undefined, flash: undefined }) });
  writeSetting(MODE_KEY, mode === "off" ? undefined : mode);
  if (mode !== "off") writeSetting(LAST_KEY, mode);
  if (mode !== "off") void refreshSnapshots();
}
/** The `coverageLens` key: off ⇄ the last mode used (All code at first). */
export const toggleCoverageLens = () => setCoverageMode(useCoverage.getState().mode === "off" ? useCoverage.getState().last : "off");
export const lensOn = () => useCoverage.getState().mode !== "off";
export const useLensOn = () => useCoverage((s) => s.mode !== "off");

// ── which run a file's marks come from ───────────────────────────────────────────────────────────

/** The package dir a project file belongs to among those measured (the longest that holds it). */
export function packageFor(summaries: Record<string, CoverageSummary>, file: string): string | undefined {
  let best: string | undefined;
  for (const dir of Object.keys(summaries)) if ((!dir || file.startsWith(`${dir}/`)) && (best === undefined || dir.length > best.length)) best = dir;
  return best;
}
/** The run shown for a file (its package's), or undefined: not measured. */
export function sourceFor(file: string, s: Pick<CoverageStore, "summaries"> = useCoverage.getState()): CoverageSummary | undefined {
  const dir = packageFor(s.summaries, file);
  return dir === undefined ? undefined : s.summaries[dir];
}
/** A file's summary row in the shown run (undefined: the run doesn't hold it: not measured). */
export function rowFor(file: string, s: Pick<CoverageStore, "summaries"> = useCoverage.getState()): CoverageSummaryRow | undefined {
  const src = sourceFor(file, s);
  return src ? rowsOf(src).get(file) : undefined;
}
/** A summary's rows by file (N4: the diagram and the Explorer ask for every element). Summaries are never changed in place. */
const rowIndex = new WeakMap<CoverageSummary, Map<string, CoverageSummaryRow>>();
function rowsOf(src: CoverageSummary): Map<string, CoverageSummaryRow> {
  let m = rowIndex.get(src);
  if (!m) rowIndex.set(src, (m = new Map(src.files.map((r) => [r.file, r]))));
  return m;
}

// ── loading ──────────────────────────────────────────────────────────────────────────────────────

/** The newest run of each package, as /api/tests/state answers (a reload, a project opened). */
export function takeCoverageState(list: CoverageSummary[] | undefined) {
  const summaries: Record<string, CoverageSummary> = {};
  for (const c of list ?? []) summaries[c.snapshot.package] = c;
  useCoverage.setState({ summaries, picked: {}, files: {}, callout: undefined });
  if (list?.length) void refreshSnapshots();
}

export async function refreshSnapshots() {
  const root = rootNow();
  if (!root) return;
  try {
    const snapshots = await getJson<CoverageSnapshotInfo[]>(`/api/tests/coverage/snapshots?path=${encodeURIComponent(root)}`);
    if (rootNow() === root) useCoverage.setState({ snapshots });
  } catch {
    /* an older server */
  }
}

/** The newest request per package (S8): an older answer that comes last is dropped. */
const showSeq = new Map<string, number>();
let seq = 0;

/**
 * Shows a run for its package (a new coverage run, or one picked in the run picker): the newest such
 * request of a package wins, whatever order the answers come in (S8). `quiet` is a re-read of the
 * shown run after a save: it never replaces another run shown meanwhile, and a picked run that
 * retention has dropped since gives way to the package's newest, with no toast (N11).
 */
export async function showSnapshot(id: string, pick = false, quiet = false, pkgHint?: string) {
  const root = rootNow();
  if (!root) return;
  const st0 = useCoverage.getState();
  const known = pkgHint ?? Object.values(st0.summaries).find((x) => x.snapshot.id === id)?.snapshot.package ?? st0.snapshots.find((x) => x.id === id)?.package;
  const mine = ++seq;
  if (!quiet && known !== undefined) showSeq.set(known, mine);
  const stillWanted = (pkg: string) => (showSeq.get(pkg) ?? 0) <= mine && (!quiet || (useCoverage.getState().summaries[pkg]?.snapshot.id ?? id) === id);
  try {
    const summary = await getJson<CoverageSummary>(`/api/tests/coverage/summary?path=${encodeURIComponent(root)}&snapshot=${encodeURIComponent(id)}`);
    if (rootNow() !== root) return;
    const pkg = summary.snapshot.package;
    if (!stillWanted(pkg)) return;
    if (!quiet) showSeq.set(pkg, mine);
    const s = useCoverage.getState();
    useCoverage.setState({ summaries: { ...s.summaries, [pkg]: summary }, picked: pick ? { ...s.picked, [pkg]: id } : Object.fromEntries(Object.entries(s.picked).filter(([k]) => k !== pkg)), callout: undefined });
    void refreshSnapshots();
  } catch (e) {
    if (quiet && known !== undefined && (e as { status?: number }).status === 400) {
      if (!stillWanted(known)) return;
      await refreshSnapshots();
      if (!stillWanted(known)) return;
      const newest = useCoverage.getState().snapshots.find((x) => x.package === known);
      if (newest && newest.id !== id) return showSnapshot(newest.id, false, false, known);
      const s = useCoverage.getState();
      const summaries = { ...s.summaries };
      delete summaries[known];
      useCoverage.setState({ summaries, picked: Object.fromEntries(Object.entries(s.picked).filter(([k]) => k !== known)) });
      return;
    }
    useExplorer.getState().notify((e as Error).message, "failed");
  }
}

/**
 * A coverage run ended with a snapshot: it becomes its package's shown run. A replayed event (the
 * run followed again after a reload) of the run already shown, or of an older one, changes nothing:
 * the run picked in the run picker stays (S8).
 */
export function onCoverageSnapshot(info: CoverageSnapshotInfo) {
  const shown = useCoverage.getState().summaries[info.package]?.snapshot;
  if (shown && (shown.id === info.id || shown.at > info.at)) return;
  void showSnapshot(info.id, false, false, info.package);
}

const inflight = new Set<string>();
const fileKey = (snapshot: string, file: string) => `${snapshot}|${file}`;
/** Bumped each time a file changes on disk (S1): an answer asked for before the change is dropped. */
const generation = new Map<string, number>();

/** Fetches what's missing of these files' data (batches of 200 per run). */
export async function ensureFiles(files: readonly string[]) {
  const s = useCoverage.getState();
  const root = rootNow();
  if (!root) return;
  const bySnap = new Map<string, string[]>();
  for (const f of files) {
    const src = sourceFor(f, s);
    if (!src || !rowsOf(src).has(f)) continue;
    const k = fileKey(src.snapshot.id, f);
    if (k in s.files || inflight.has(k)) continue;
    inflight.add(k);
    bySnap.set(src.snapshot.id, [...(bySnap.get(src.snapshot.id) ?? []), f]);
  }
  for (const [snap, list] of bySnap) {
    for (let i = 0; i < list.length; i += 200) {
      const part = list.slice(i, i + 200);
      const gens = part.map((f) => generation.get(f) ?? 0);
      try {
        const got = await postJson<FileCoverage[]>("/coverage/files", { files: part, snapshot: snap });
        if (rootNow() !== root) return;
        const next = { ...useCoverage.getState().files };
        // a file saved while its answer was on the way: that answer is about the old text (left unfetched: the next look asks again)
        part.forEach((f, k) => {
          if ((generation.get(f) ?? 0) === gens[k]) next[fileKey(snap, f)] = got.find((g) => g.data.file === f) ?? null;
        });
        useCoverage.setState({ files: next });
      } catch {
        /* left unfetched: a later look asks again */
      } finally {
        for (const f of part) inflight.delete(fileKey(snap, f));
      }
    }
  }
}

/** A run's summary (F18: the two runs compared, whichever is shown). */
export async function fetchRunSummary(id: string): Promise<CoverageSummary> {
  return getJson<CoverageSummary>(`/api/tests/coverage/summary?path=${encodeURIComponent(rootNow() ?? "")}&snapshot=${encodeURIComponent(id)}`);
}
/** Files of a run (≤ 200): `raw` on the run's own text (F18's Code tab), else placed on the file now. */
export async function fetchRunFiles(snapshot: string, files: string[], raw: boolean): Promise<FileCoverage[]> {
  const out: FileCoverage[] = [];
  for (let i = 0; i < files.length; i += 200) out.push(...(await postJson<FileCoverage[]>("/coverage/files", { files: files.slice(i, i + 200), snapshot, ...(raw ? { raw: true } : {}) })));
  return out;
}
/** Fetches what's missing of these files of a given run (placed on the file now) into the shared cache (F18's trees). */
export async function ensureRunFiles(snap: string, files: readonly string[]) {
  const root = rootNow();
  if (!root) return;
  const s = useCoverage.getState();
  const need = files.filter((f) => !(fileKey(snap, f) in s.files) && !inflight.has(fileKey(snap, f)));
  if (!need.length) return;
  for (const f of need) inflight.add(fileKey(snap, f));
  const gens = need.map((f) => generation.get(f) ?? 0);
  try {
    const got = await fetchRunFiles(snap, need, false);
    if (rootNow() !== root) return;
    const next = { ...useCoverage.getState().files };
    need.forEach((f, k) => {
      if ((generation.get(f) ?? 0) === gens[k]) next[fileKey(snap, f)] = got.find((g) => g.data.file === f) ?? null;
    });
    useCoverage.setState({ files: next });
  } catch {
    /* left unfetched: a later look asks again */
  } finally {
    for (const f of need) inflight.delete(fileKey(snap, f));
  }
}
/** A run's cached file data (undefined: not fetched yet). */
export const runFileOf = (snap: string, file: string, files: CoverageStore["files"] = useCoverage.getState().files) => files[fileKey(snap, file)];

/** A file's data in the shown run: `undefined` while unknown or not measured, `null` when that run has none. */
export function fileCoverageOf(file: string, s: Pick<CoverageStore, "summaries" | "files"> = useCoverage.getState()): FileCoverage | null | undefined {
  const src = sourceFor(file, s);
  if (!src) return undefined;
  if (!rowsOf(src).has(file)) return null;
  return s.files[fileKey(src.snapshot.id, file)];
}

/** A file's data (fetched when first asked), for components. */
export function useFileCoverage(file: string | undefined): FileCoverage | null | undefined {
  const summaries = useCoverage((s) => s.summaries);
  const files = useCoverage((s) => s.files);
  const fc = file ? fileCoverageOf(file, { summaries, files }) : undefined;
  useEffect(() => {
    if (file && fc === undefined && sourceFor(file, { summaries })) void ensureFiles([file]);
  }, [file, fc, summaries]);
  return fc;
}

/** Several files' data, for the trees and the diagram (one batch). */
export function useFilesCoverage(files: readonly string[], on = true): Map<string, FileCoverage | null> {
  const summaries = useCoverage((s) => s.summaries);
  const cache = useCoverage((s) => s.files);
  const key = files.join("\n");
  const out = useMemo(() => {
    const m = new Map<string, FileCoverage | null>();
    if (!on) return m;
    for (const f of files) {
      const fc = fileCoverageOf(f, { summaries, files: cache });
      if (fc !== undefined) m.set(f, fc);
    }
    return m;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, summaries, cache, on]);
  useEffect(() => {
    if (on && files.length) void ensureFiles(files);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, summaries, on]);
  return out;
}

/**
 * Files changed on disk (the watcher, a save: A38): their cached data goes at once, and the shown runs
 * are read again (debounced: a burst of saves reads them once, S11), so "from before your edits"
 * shows without a reload.
 */
const RESHOW_MS = 300;
let reshowTimer: ReturnType<typeof setTimeout> | undefined;
const reshowFiles = new Set<string>();
export function onFilesChanged(files: readonly string[]) {
  const s = useCoverage.getState();
  if (s.mode === "changed") useCoverage.setState({ diskGen: s.diskGen + 1 });
  if (!Object.keys(s.summaries).length) return;
  const set = new Set(files);
  for (const f of set) generation.set(f, (generation.get(f) ?? 0) + 1);
  const next = Object.fromEntries(Object.entries(s.files).filter(([k]) => !set.has(k.slice(k.indexOf("|") + 1))));
  if (Object.keys(next).length !== Object.keys(s.files).length) useCoverage.setState({ files: next });
  for (const f of set) reshowFiles.add(f);
  clearTimeout(reshowTimer);
  reshowTimer = setTimeout(() => {
    const touchedFiles = new Set(reshowFiles);
    reshowFiles.clear();
    const now = useCoverage.getState();
    const touched = Object.values(now.summaries).filter((sum) => sum.files.some((r) => touchedFiles.has(r.file)));
    for (const sum of touched) void showSnapshot(sum.snapshot.id, !!now.picked[sum.snapshot.package], true);
  }, RESHOW_MS);
}

/** An element's coverage from what's cached now (menus, tooltips): undefined when not measured or not fetched. */
export function elementCoverageNow(id: string, s: Pick<CoverageStore, "summaries" | "files"> = useCoverage.getState()): ElementCov | undefined {
  const n = useExplorer.getState().snapshot?.nodes[id];
  if (!n) return undefined;
  return elementCoverage(n, rowFor(n.filePath, s), fileCoverageOf(n.filePath, s));
}

// ── runs with coverage, the callout ──────────────────────────────────────────────────────────────

/** "bun add -D @vitest/coverage-v8" for the package's manager. */
export function installCommand(manager: TestPackage["manager"] | undefined, spec: string): string {
  return manager === "npm" || !manager ? `npm install -D ${spec}` : `${manager} add -D ${spec}`;
}

/** The run's answer said the provider is missing (409 before spawning, or the runner's own line after). */
export function noteProviderMissing(c: ProviderCallout) {
  useCoverage.setState({ callout: c });
}

/** A finished coverage run whose note names a missing provider (the runner printed vitest's line). */
export function calloutFromRun(run: TestRunSummary, pkg: TestPackage | undefined) {
  const m = run.mode === "coverage" ? /(@vitest\/coverage-[\w-]+) isn't installed/.exec(run.note ?? "") : null;
  if (!m) return;
  const version = pkg?.version ? `@${pkg.version}` : "";
  noteProviderMissing({ provider: m[1]!, package: run.package, install: pkg?.coverageProvider?.install ?? installCommand(pkg?.manager, `${m[1]}${version}`) });
}

export async function clearCoverage() {
  try {
    await postJson("/coverage/delete", { snapshot: "all" });
  } catch (e) {
    useExplorer.getState().notify((e as Error).message, "failed");
    return;
  }
  useCoverage.setState({ summaries: {}, picked: {}, snapshots: [], files: {} });
}
/** Clear user data (F11): every project's coverage on this machine, whether or not a project is open (S6). */
export async function clearAllCoverage() {
  await getJson("/api/tests/coverage/clear-all", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
  useCoverage.setState({ summaries: {}, picked: {}, snapshots: [], files: {} });
}
export async function deleteSnapshot(id: string) {
  try {
    await postJson("/coverage/delete", { snapshot: id });
  } catch (e) {
    return useExplorer.getState().notify((e as Error).message, "failed");
  }
  const s = useCoverage.getState();
  const shown = Object.values(s.summaries).find((x) => x.snapshot.id === id);
  await refreshSnapshots();
  if (shown) {
    const next = useCoverage.getState().snapshots.find((x) => x.package === shown.snapshot.package);
    if (next) await showSnapshot(next.id);
    else {
      const summaries = { ...useCoverage.getState().summaries };
      delete summaries[shown.snapshot.package];
      useCoverage.setState({ summaries });
    }
  }
}
export async function pinSnapshot(id: string, name: string | null) {
  try {
    const info = await postJson<CoverageSnapshotInfo>("/coverage/pin", { snapshot: id, name });
    const s = useCoverage.getState();
    useCoverage.setState({
      snapshots: s.snapshots.map((x) => (x.id === id ? info : x)),
      summaries: Object.fromEntries(Object.entries(s.summaries).map(([k, v]) => [k, v.snapshot.id === id ? { ...v, snapshot: info } : v])),
    });
  } catch (e) {
    useExplorer.getState().notify((e as Error).message, "failed");
  }
}

/** The scope "Run again" uses: the shown run's own (all of its package, or the test files and tests it ran: S7). */
export function againScope(summary: CoverageSummary | undefined): TestScope | undefined {
  if (!summary) return undefined;
  const sc = summary.snapshot.scope;
  if (sc.key === "all" || (!sc.files?.length && !sc.tests?.length)) return { package: summary.snapshot.package };
  return { package: summary.snapshot.package, ...(sc.files?.length ? { files: sc.files } : {}), ...(sc.tests?.length ? { tests: sc.tests } : {}) };
}

/** The coverage totals of everything shown (several packages: added up). */
export function shownSummaries(s: Pick<CoverageStore, "summaries"> = useCoverage.getState()): CoverageSummary[] {
  return Object.values(s.summaries).sort((a, b) => b.snapshot.at - a.snapshot.at);
}

/** "2 min ago". */
export function ago(at: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 45) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  return `${Math.round(h / 24)} d ago`;
}
/** `main @ 20aaed3` (+ " · uncommitted"). */
export function gitLabel(info: CoverageSnapshotInfo): string {
  const g = info.git;
  if (!g) return "";
  return [g.branch && g.sha ? `${g.branch} @ ${g.sha}` : (g.branch ?? g.sha ?? ""), g.dirty ? "uncommitted" : ""].filter(Boolean).join(" · ");
}

/** The e2e's handle. */
export function exposeCoverage() {
  if (import.meta.env.DEV && typeof window !== "undefined") (window as unknown as { __pvCoverage: unknown }).__pvCoverage = useCoverage;
}

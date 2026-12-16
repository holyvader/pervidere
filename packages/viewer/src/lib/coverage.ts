import type { CoverageMode, CoverageSnapshotInfo, CoverageSummary, CoverageSummaryRow, FileCoverage } from "@rae/schema/coverage";
import type { TestPackage, TestRunSummary, TestScope } from "@rae/schema/tests";
import { useEffect, useMemo } from "react";
import { create } from "zustand";
import { useExplorer } from "../store.ts";
import { readSetting, writeSetting } from "./settings.ts";
import { type ElementCov, elementCoverage } from "./coverageLens.ts";

/*
 * Coverage in the viewer (F8, F11, F12): the lens's mode (one writer, `setCoverageMode`, as
 * `setDiffMode` is the diff's), the shown run per package (the newest, or one picked for the
 * session), the per-file data fetched on demand and cached per run, and the "provider missing"
 * callout. Kept: `rae.coverageMode` and `rae.coverageLast`. Nothing about it redraws the graph.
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
}

const MODE_KEY = "rae.coverageMode";
const LAST_KEY = "rae.coverageLast";
const MODES: CoverageMode[] = ["off", "all", "changed"];

export const useCoverage = create<CoverageStore>(() => ({
  mode: MODES.includes(readSetting<CoverageMode>(MODE_KEY, "off")) ? readSetting<CoverageMode>(MODE_KEY, "off") : "off",
  last: readSetting<LensMode>(LAST_KEY, "all") === "changed" ? "changed" : "all",
  summaries: {},
  picked: {},
  snapshots: [],
  files: {},
}));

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
  useCoverage.setState({ mode, ...(mode !== "off" ? { last: mode } : {}) });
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
  return sourceFor(file, s)?.files.find((r) => r.file === file);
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

/** Shows a run for its package (a new coverage run, or one picked in the run picker). */
export async function showSnapshot(id: string, pick = false) {
  const root = rootNow();
  if (!root) return;
  try {
    const summary = await getJson<CoverageSummary>(`/api/tests/coverage/summary?path=${encodeURIComponent(root)}&snapshot=${encodeURIComponent(id)}`);
    if (rootNow() !== root) return;
    const s = useCoverage.getState();
    const pkg = summary.snapshot.package;
    useCoverage.setState({ summaries: { ...s.summaries, [pkg]: summary }, picked: pick ? { ...s.picked, [pkg]: id } : Object.fromEntries(Object.entries(s.picked).filter(([k]) => k !== pkg)), callout: undefined });
    void refreshSnapshots();
  } catch (e) {
    useExplorer.getState().notify((e as Error).message);
  }
}

/** A coverage run ended with a snapshot: it becomes its package's shown run. */
export function onCoverageSnapshot(info: CoverageSnapshotInfo) {
  void showSnapshot(info.id);
}

const inflight = new Set<string>();
const fileKey = (snapshot: string, file: string) => `${snapshot}|${file}`;

/** Fetches what's missing of these files' data (batches of 200 per run). */
export async function ensureFiles(files: readonly string[]) {
  const s = useCoverage.getState();
  const root = rootNow();
  if (!root) return;
  const bySnap = new Map<string, string[]>();
  for (const f of files) {
    const src = sourceFor(f, s);
    if (!src || !src.files.some((r) => r.file === f)) continue;
    const k = fileKey(src.snapshot.id, f);
    if (k in s.files || inflight.has(k)) continue;
    inflight.add(k);
    bySnap.set(src.snapshot.id, [...(bySnap.get(src.snapshot.id) ?? []), f]);
  }
  for (const [snap, list] of bySnap) {
    for (let i = 0; i < list.length; i += 200) {
      const part = list.slice(i, i + 200);
      try {
        const got = await postJson<FileCoverage[]>("/coverage/files", { files: part, snapshot: snap });
        if (rootNow() !== root) return;
        const next = { ...useCoverage.getState().files };
        for (const f of part) next[fileKey(snap, f)] = got.find((g) => g.data.file === f) ?? null;
        useCoverage.setState({ files: next });
      } catch {
        /* left unfetched: a later look asks again */
      } finally {
        for (const f of part) inflight.delete(fileKey(snap, f));
      }
    }
  }
}

/** A file's data in the shown run: `undefined` while unknown or not measured, `null` when that run has none. */
export function fileCoverageOf(file: string, s: Pick<CoverageStore, "summaries" | "files"> = useCoverage.getState()): FileCoverage | null | undefined {
  const src = sourceFor(file, s);
  if (!src) return undefined;
  if (!src.files.some((r) => r.file === file)) return null;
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
 * Files changed on disk (the watcher, a save: A38): their cached data goes, and the shown runs are read
 * again, so "from before your edits" shows without a reload.
 */
export function onFilesChanged(files: readonly string[]) {
  const s = useCoverage.getState();
  if (!Object.keys(s.summaries).length) return;
  const set = new Set(files);
  const next = Object.fromEntries(Object.entries(s.files).filter(([k]) => !set.has(k.slice(k.indexOf("|") + 1))));
  if (Object.keys(next).length !== Object.keys(s.files).length) useCoverage.setState({ files: next });
  const touched = Object.values(s.summaries).filter((sum) => sum.files.some((r) => set.has(r.file)));
  for (const sum of touched) void showSnapshot(sum.snapshot.id, !!s.picked[sum.snapshot.package]);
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
    useExplorer.getState().notify((e as Error).message);
    return;
  }
  useCoverage.setState({ summaries: {}, picked: {}, snapshots: [], files: {} });
}
export async function deleteSnapshot(id: string) {
  try {
    await postJson("/coverage/delete", { snapshot: id });
  } catch (e) {
    return useExplorer.getState().notify((e as Error).message);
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
    useExplorer.getState().notify((e as Error).message);
  }
}

/** The scope "Run again" uses: the shown run's (all of its package, or its test files). */
export function againScope(summary: CoverageSummary | undefined): TestScope | undefined {
  if (!summary) return undefined;
  return { package: summary.snapshot.package };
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
  if (import.meta.env.DEV) (window as unknown as { __raeCoverage: unknown }).__raeCoverage = useCoverage;
}

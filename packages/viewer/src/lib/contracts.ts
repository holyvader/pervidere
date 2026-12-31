import type { ContractsInfo, ProofResults } from "@pervidere/schema/contracts";
import { isE2eRunner, type TestRunSummary, type TestScope, type TestsInfo } from "@pervidere/schema/tests";
import { useMemo } from "react";
import { create } from "zustand";
import { useExplorer } from "../store.ts";
import { useAgent } from "./agent.ts";
import { saveWatchers, useCodeEditor } from "./codeEditor.ts";
import { type FolderView, folderOfContract, folderViews, type LineView, type TagGroup, tagGroups } from "./contractsView.ts";
import { readSetting, writeSetting } from "./settings.ts";
import { getJson, runTests, useTests, installRunner } from "./tests.ts";
import { packageOfFile } from "./testsView.ts";
import { changeListeners } from "./watch.ts";

/*
 * The Contracts view's state: what the server read and checked (/api/contracts), the folder and the
 * line shown. A line's state is worked out from that and the Tests workspace's results
 * (`useContractViews`), so a test run anywhere in the app shows here at once.
 */

interface ContractsStore {
  root?: string;
  info?: ContractsInfo;
  loading: boolean;
  error?: string;
  /** The folder shown ("" is the whole project). */
  folder?: string;
  /** The line shown at the side (LineView.key). */
  picked?: string;
  /** What is searched for in every contract; the results stand in for the folder. */
  query?: string;
  /** The tag shown instead of a folder (TagGroup.key; "" is what has none), and one contract of it. */
  tag?: string;
  tagFile?: string;
  /** The side panel's list: by folder or by tag. */
  list: "folders" | "tags";
  /** A folder's lines: by what they are (Requires, Always…) or by tag. */
  lines: "sections" | "tags";
  /** Whose tags are being changed. */
  tagging?: Tagging;
  /** Check all is on its way through the packages. */
  checking?: true;
}
/** A contract, or one line of it. */
export interface Tagging {
  file: string;
  title: string;
  tags: string[];
  id?: string;
  line?: number;
}
const LIST_KEY = "pervidere.contractsList";
const LINES_KEY = "pervidere.contractsLines";
export const useContracts = create<ContractsStore>(() => ({ loading: false, list: readSetting<string>(LIST_KEY, "folders") === "tags" ? "tags" : "folders", lines: readSetting<string>(LINES_KEY, "sections") === "tags" ? "tags" : "sections" }));
/** What goes with a project: gone when another opens. */
const NOTHING = { info: undefined, folder: undefined, picked: undefined, query: undefined, tag: undefined, tagFile: undefined, tagging: undefined, checking: undefined };

const rootNow = () => useExplorer.getState().snapshot?.rootDir;
const post = <T>(sub: string, body: Record<string, unknown>) => getJson<T>(`/api/contracts${sub}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path: rootNow(), ...body }) });

let asked = 0;
/** Reads and checks the contracts of the open project again. The newest answer wins. */
export async function loadContracts(): Promise<ContractsInfo | undefined> {
  const root = rootNow();
  if (!root) return undefined;
  const mine = ++asked;
  if (useContracts.getState().root !== root) useContracts.setState({ ...NOTHING, root, error: undefined });
  useContracts.setState({ loading: true });
  try {
    const info = await getJson<ContractsInfo>(`/api/contracts?path=${encodeURIComponent(root)}`);
    if (mine === asked && rootNow() === root) useContracts.setState({ info, loading: false, error: undefined });
    return info;
  } catch (e) {
    if (mine === asked && rootNow() === root) useContracts.setState({ loading: false, error: (e as Error).message });
    return undefined;
  }
}

type TestsNow = Pick<ReturnType<typeof useTests.getState>, "results" | "fileResults" | "run" | "done" | "runs" | "info">;

/** Test files that couldn't run, and why: their package isn't ready, or the last run of them ended before it got to them. */
export function cantRunNow({ info, runs, fileResults }: { info?: TestsInfo; runs: readonly TestRunSummary[]; fileResults: TestsNow["fileResults"] }): NonNullable<ProofResults["cantRun"]> {
  const out: NonNullable<ProofResults["cantRun"]> = {};
  for (const f of info?.files ?? []) {
    const p = packageOfFile(info, f);
    if (p && p.state !== "ready") out[f.file] = { message: p.why ?? "Its tests can't be run from here", at: 0 };
  }
  const seen = new Set<string>();
  // newest first: only a file's last run says how it is now
  for (const r of [...runs].sort((a, b) => b.startedAt - a.startedAt)) {
    if (r.status === "running" || r.status === "stopped") continue;
    const nothing = r.status === "crashed" || !!r.installHint || (!!r.note && !r.counts.total);
    const why = r.installHint ? `${r.installHint.why}. Run: ${r.installHint.command}` : (r.note ?? "The test runner stopped before it got to this file");
    for (const f of r.files) {
      if (seen.has(f)) continue;
      seen.add(f);
      if (nothing && fileResults[f]?.run !== r.id) out[f] = { message: why, at: r.endedAt ?? r.startedAt };
    }
  }
  return out;
}

function resultsNow(s: TestsNow): ProofResults {
  const running = s.run?.status === "running" ? new Set(s.run.files.filter((f) => !s.done[f])) : undefined;
  return { results: s.results, fileResults: s.fileResults, cantRun: cantRunNow(s), ...(running ? { running } : {}) };
}
/** The folders with their lines' states now. */
export function contractViews(): FolderView[] {
  const info = useContracts.getState().info;
  return info ? folderViews(info, resultsNow(useTests.getState())) : [];
}
export function useContractViews(): FolderView[] {
  const info = useContracts((s) => s.info);
  const results = useTests((s) => s.results);
  const fileResults = useTests((s) => s.fileResults);
  const run = useTests((s) => s.run);
  const done = useTests((s) => s.done);
  const runs = useTests((s) => s.runs);
  const tests = useTests((s) => s.info);
  return useMemo(() => (info ? folderViews(info, resultsNow({ results, fileResults, run, done, runs, info: tests })) : []), [info, results, fileResults, run, done, runs, tests]);
}

// ── the view ────────────────────────────────────────────────────────────────────────────────────

/** The folder on screen: the one picked, else the first. */
export const shownFolder = (views: readonly FolderView[], folder: string | undefined) => views.find((v) => v.folder.dir === folder) ?? views[0];
export const pickFolder = (dir: string) => useContracts.setState({ folder: dir, tag: undefined, tagFile: undefined, picked: undefined, query: undefined });
/** Shows a tag's lines, wherever they are written; `file`: only that contract's. */
export const pickTag = (key: string, file?: string) => useContracts.setState({ tag: key, tagFile: file, picked: undefined, query: undefined });
/** The tag on screen; undefined when a folder is, or nothing has that tag any more. */
export const shownTag = (groups: readonly TagGroup[], tag: string | undefined) => (tag === undefined ? undefined : groups.find((g) => g.key === tag));
export function listBy(list: ContractsStore["list"]) {
  if (list === useContracts.getState().list) return;
  writeSetting(LIST_KEY, list === "folders" ? undefined : list);
  useContracts.setState({ list });
  if (list === "folders") return useContracts.setState({ tag: undefined, tagFile: undefined });
  const first = tagGroups(contractViews())[0];
  if (first?.key) pickTag(first.key);
}
export function linesBy(lines: ContractsStore["lines"]) {
  writeSetting(LINES_KEY, lines === "sections" ? undefined : lines);
  useContracts.setState({ lines });
}
export const pickLine = (key: string | undefined) => useContracts.setState({ picked: key });

export const searchFor = (query: string) => useContracts.setState({ query: query || undefined, picked: undefined });
/** Whether a line names this ticket. */
export const hasTicket = (key: string) => !!useContracts.getState().info?.folders.some((f) => f.files.some((x) => x.lines.some((l) => l.tickets?.includes(key))));

/** Opens the Contracts view, at a folder (the nearest one above it that has a contract) or a line. */
export function showContracts(at?: { folder?: string; line?: string }) {
  const ex = useExplorer.getState();
  if (!ex.snapshot) return;
  if (ex.pluginSpace?.view !== "contracts") ex.enterPluginSpace("contracts");
  if (at?.folder !== undefined) pickFolder(at.folder);
  if (at?.line) pickLine(at.line);
}

/** Shows a line in the contract it is written in. */
export const showLine = (v: LineView) => {
  listBy("folders");
  showContracts({ folder: folderOfContract(v.file), line: `${v.file}#${v.line.id}` });
};

/** The broken lines first shown when the status bar's item is clicked. */
export function showBroken() {
  const v = contractViews().find((x) => x.counts.broken);
  const line = v?.files.flatMap((f) => f.lines).find((l) => l.state === "broken");
  showContracts(v ? { folder: v.folder.dir, ...(line ? { line: line.key } : {}) } : undefined);
}

// ── running the linked tests ────────────────────────────────────────────────────────────────────

/** Runs of a set of linked tests: one per package (a run belongs to one), end-to-end ones apart. */
export function scopesFor(lines: readonly { line: Pick<LineView["line"], "tests"> }[], whole: boolean, info = useTests.getState().info): TestScope[] {
  const out = new Map<string, TestScope>();
  for (const t of lines.flatMap((l) => l.line.tests)) {
    const file = info?.files.find((f) => f.file === t.file);
    // Check all leaves end-to-end tests to their own line: they start browsers
    if (!file || (whole && file.e2e)) continue;
    const ready = info!.packages.some((p) => p.dir === file.package && isE2eRunner(p.runner) === !!file.e2e && p.state === "ready" && p.can.run);
    if (!ready) continue;
    const key = `${file.package}\0${file.e2e ? 1 : 0}`;
    const s = out.get(key) ?? { package: file.package, ...(file.e2e ? { e2e: true as const } : {}) };
    // whole files for Check all; a line on its own runs only its tests
    if (whole) s.files = [...new Set([...(s.files ?? []), t.file])];
    else s.tests = [...new Set([...(s.tests ?? []), t.id])];
    out.set(key, s);
  }
  return [...out.values()];
}

/** The run's end (or its replacement by another). */
const ended = (id: string) =>
  new Promise<void>((ok) => {
    const over = (s = useTests.getState()) => s.run?.id !== id || s.run.status !== "running";
    if (over()) return ok();
    const off = useTests.subscribe((s) => {
      if (!over(s)) return;
      off();
      ok();
    });
  });

async function runScopes(scopes: readonly TestScope[]) {
  const root = rootNow();
  for (const s of scopes) {
    if (rootNow() !== root) return;
    const run = await runTests(s);
    if (!run) return;
    await ended(run.id);
    if (useTests.getState().runs.find((r) => r.id === run.id)?.status === "stopped") return;
  }
}

/** Runs the tests linked to some lines. */
export function runLines(lines: readonly LineView[]) {
  const scopes = scopesFor(lines, false);
  if (!scopes.length) {
    const { info } = useTests.getState();
    const file = info?.files.find((f) => lines.some((l) => l.line.tests.some((t) => t.file === f.file)));
    const p = file && packageOfFile(info, file);
    return void useExplorer.getState().notify(p?.why ?? "These tests can't be run from here: see Tests for the reason", "warning", p?.state === "notInstalled" ? { label: "Install packages", run: installRunner } : undefined);
  }
  return runScopes(scopes);
}

/** Every import check again, then every linked test. */
export async function checkAll() {
  if (useContracts.getState().checking) return;
  if (useTests.getState().run?.status === "running") return void useExplorer.getState().notify("A run is in progress: stop it in Tests first", "warning");
  useContracts.setState({ checking: true });
  try {
    if (!(await loadContracts())) return;
    await runScopes(scopesFor(contractViews().flatMap((v) => v.files.flatMap((f) => f.lines)), true));
  } finally {
    useContracts.setState({ checking: undefined });
  }
}

// ── writing ─────────────────────────────────────────────────────────────────────────────────────

/** Writes a rule's present violations into its contract as known. */
export async function recordKnown(v: LineView) {
  try {
    const info = await post<ContractsInfo>("/known", { file: v.file, id: v.line.id });
    if (rootNow() !== info.root) return;
    asked++;
    useContracts.setState({ info, loading: false });
  } catch (e) {
    useExplorer.getState().notify((e as Error).message, "failed");
  }
}

/** Moves the reasons and tickets between contracts' lines to files of their own. */
export async function moveReasons(files: readonly string[]) {
  try {
    for (const file of files) {
      const info = await post<ContractsInfo>("/reasons", { file });
      if (rootNow() !== info.root) return;
      asked++;
      useContracts.setState({ info, loading: false });
    }
  } catch (e) {
    useExplorer.getState().notify((e as Error).message, "failed");
  }
}

/** Writes the tags of a contract or a line; whether it worked (it says why when not). */
export async function saveTags(t: Tagging, tags: readonly string[]): Promise<boolean> {
  try {
    const info = await post<ContractsInfo>("/tags", { file: t.file, tags, ...(t.id ? { id: t.id, line: t.line } : {}) });
    if (rootNow() !== info.root) return true;
    asked++;
    useContracts.setState({ info, loading: false });
    return true;
  } catch (e) {
    useExplorer.getState().notify((e as Error).message, "failed");
    return false;
  }
}

/** Makes a folder's first contract from the starter; the file's path (undefined: it failed, and said why). */
export async function createContract(dir: string): Promise<string | undefined> {
  try {
    const { file } = await post<{ file: string }>("/create", { dir });
    useContracts.setState({ folder: dir, tag: undefined, tagFile: undefined, picked: undefined });
    void loadContracts();
    return file;
  } catch (e) {
    useExplorer.getState().notify((e as Error).message, "failed");
    return undefined;
  }
}

// ── keeping up ──────────────────────────────────────────────────────────────────────────────────

const REFRESH_MS = 400;
const FOCUS_REFRESH_MS = 5000;
let started = false;

/** Loads the contracts of each project opened, and again as its files change (App.tsx, once). */
export function startContracts() {
  if (started) return;
  started = true;
  if (import.meta.env.DEV) (window as unknown as { __pvContracts: unknown }).__pvContracts = { store: useContracts, views: contractViews };
  let root = rootNow();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let last = Date.now();
  const soon = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      last = Date.now();
      void loadContracts();
    }, REFRESH_MS);
  };
  if (root) void loadContracts();
  useExplorer.subscribe((s) => {
    const now = s.snapshot?.rootDir;
    if (now === root) return;
    root = now;
    if (now) void loadContracts();
    else useContracts.setState({ ...NOTHING, root: undefined });
  });
  let written = useCodeEditor.getState().written;
  useCodeEditor.subscribe((s) => {
    if (s.written === written) return;
    written = s.written;
    soon();
  });
  saveWatchers.add(soon);
  changeListeners.add((dir) => {
    if (dir === rootNow()) soon();
  });
  // an AI turn's end: it may have written files the watcher doesn't report (a contract is Markdown)
  useAgent.subscribe((s, p) => {
    if (p.running && !s.running) soon();
  });
  if (typeof window !== "undefined")
    window.addEventListener("focus", () => {
      if (Date.now() - last >= FOCUS_REFRESH_MS) soon();
    });
}

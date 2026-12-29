import { addOutput, INSTALL_SCRIPT, type PackageFolder, type PackagesInfo, type RunEvent, type RunSummary } from "@pervidere/schema";
import { create } from "zustand";
import { useExplorer } from "../store.ts";
import { useDiskFiles } from "./diskFiles.ts";
import { type Culprit, culpritsOf } from "./packagesFailure.ts";
import { isPackageFile, signature } from "./packagesText.ts";
import { type RunView, setBeforeRun, useScripts } from "./scripts.ts";
import { readSetting, writeSetting } from "./settings.ts";
import { isAway } from "./workspace.ts";

/*
 * Outdated packages (Bart, 2026-12-23): what package.json or the lockfile asks for against what is
 * installed, in the project and its subfolders (scanner/src/packages.ts). Read when a project opens,
 * when one of those files changes on disk, after an install, and now and then while something is
 * outdated (an install in a terminal changes only node_modules, which nobody watches). It shows in the
 * status bar's ⚠ list and as the Welcome tab's "Update packages" step. A script starts without a
 * question; when it failed because of these packages, the Scripts tab suggests the install (Bart,
 * 2026-12-29). Nothing is installed until asked, or with "Always install first" in Settings › Project.
 */

export type BeforeStart = "ask" | "install" | "nothing";
export interface PackagesSettings {
  on: boolean;
  subfolders: boolean;
  /** For a script whose folder's packages are outdated. "ask": suggested once it failed because of them. */
  start: BeforeStart;
}
export const PACKAGES_KEY = "pervidere.packages";
export const PACKAGES_DISMISSED_KEY = "pervidere.packagesDismissed";
export const PACKAGES_IGNORED_KEY = "pervidere.packagesIgnored";
export const BEFORE_START: { value: BeforeStart; label: string }[] = [
  { value: "ask", label: "Suggest after a failure" },
  { value: "install", label: "Always install first" },
  { value: "nothing", label: "Never" },
];
const DEFAULTS: PackagesSettings = { on: true, subfolders: true, start: "ask" };
const readSettings = (): PackagesSettings => {
  const v = readSetting<Partial<PackagesSettings> | null>(PACKAGES_KEY, null);
  return { on: v?.on !== false, subfolders: v?.subfolders !== false, start: BEFORE_START.some((b) => b.value === v?.start) ? v!.start! : "ask" };
};
const mapSetting = (key: string) => {
  const v = readSetting<Record<string, string> | null>(key, null);
  return v && typeof v === "object" ? v : {};
};

/** An install of one folder, from here or the Scripts tab. */
export interface Installing {
  state: "running" | "failed";
  /** The end of a failed one's output. */
  log?: string;
}
interface PackagesState extends PackagesSettings {
  /** Every folder that differs, per project (the ignored ones too). */
  info: Record<string, PackageFolder[]>;
  /** Per project: the list put away until it changes (its signature). */
  dismissed: Record<string, string>;
  /** Folders (absolute) left out. */
  ignored: string[];
  installs: Record<string, Installing>;
  /** Installs asked for and not begun yet, or running, per project. */
  busy: Record<string, boolean>;
  /** Projects whose packages were just brought up to date, and when. */
  done: Record<string, number>;
  /** Projects nothing was ever installed in, with what they ask for. */
  never: Record<string, PackageFolder>;
  /** Failed runs whose suggestion was put away. */
  notNow: string[];
}
export const usePackages = create<PackagesState>(() => ({
  ...readSettings(),
  info: {},
  dismissed: mapSetting(PACKAGES_DISMISSED_KEY),
  ignored: readSetting<string[]>(PACKAGES_IGNORED_KEY, []),
  installs: {},
  busy: {},
  done: {},
  never: {},
  notNow: [],
}));

export function setPackagesSetting<K extends keyof PackagesSettings>(key: K, value: PackagesSettings[K]) {
  usePackages.setState({ [key]: value } as Partial<PackagesState>);
  const { on, subfolders, start } = usePackages.getState();
  const now = { on, subfolders, start };
  writeSetting(PACKAGES_KEY, JSON.stringify(now) === JSON.stringify(DEFAULTS) ? undefined : now);
  if (key === "on" && !value) usePackages.setState({ info: {}, done: {}, never: {} });
  else if (key !== "start") void checkPackages();
}

const rootNow = () => {
  const s = useExplorer.getState().snapshot;
  return s && !isAway(s) ? s.rootDir : undefined;
};

// ── Reading what differs ─────────────────────────────────────────────────────────────────────────

const NONE: PackageFolder[] = [];
/** What a project still has to install, the ignored folders left out (a stable list: select `info` and `ignored`). */
export const outdatedOf = (info: PackageFolder[] | undefined, ignored: readonly string[]): PackageFolder[] => (!info?.length ? NONE : ignored.length ? info.filter((f) => !ignored.includes(f.dir)) : info);
export const outdatedNow = (root: string) => outdatedOf(usePackages.getState().info[root], usePackages.getState().ignored);
/** Put away until the list changes. */
export const isDismissed = (folders: readonly PackageFolder[], dismissed: string | undefined) => !!dismissed && dismissed === signature(folders);

const asked = new Map<string, number>();
/** Reads again what differs. An install going on would show half of it: it's read once that ends. */
export async function checkPackages(root = rootNow(), during = false): Promise<void> {
  const { on, subfolders, busy } = usePackages.getState();
  if (!root || !on || (busy[root] && !during)) return;
  const n = (asked.get(root) ?? 0) + 1;
  asked.set(root, n);
  let folders: PackageFolder[];
  let never: PackageFolder | undefined;
  try {
    const res = await fetch("/api/git/packages", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path: root, subfolders }) });
    if (!res.ok) return;
    const got = (await res.json()) as PackagesInfo;
    // the folder as the page names it (the server's has its links resolved)
    folders = got.folders.map((f) => ({ ...f, dir: f.path ? `${root}/${f.path}` : root }));
    never = got.never && { ...got.never, dir: root };
  } catch {
    return; // as last known
  }
  const now = usePackages.getState();
  if (asked.get(root) !== n || !now.on || (now.busy[root] && !during)) return;
  usePackages.setState((s) => {
    const same = signature(s.info[root] ?? NONE) === signature(folders) && !!s.info[root];
    // a folder that failed and is fine now
    const installs = Object.fromEntries(Object.entries(s.installs).filter(([dir, i]) => i.state === "running" || !(dir === root || dir.startsWith(`${root}/`)) || folders.some((f) => f.dir === dir)));
    const { [root]: _, ...others } = s.never;
    return { installs, never: never ? { ...others, [root]: never } : others, ...(same ? {} : { info: { ...s.info, [root]: folders } }) };
  });
}

export function dismissPackages(root: string) {
  const dismissed = { ...usePackages.getState().dismissed, [root]: signature(outdatedNow(root)) };
  usePackages.setState({ dismissed });
  writeSetting(PACKAGES_DISMISSED_KEY, dismissed);
}
export function setIgnored(ignored: string[]) {
  usePackages.setState({ ignored });
  writeSetting(PACKAGES_IGNORED_KEY, ignored.length ? ignored : undefined);
}
export const ignoreFolder = (dir: string) => setIgnored([...new Set([...usePackages.getState().ignored, dir])]);

// ── Installing ───────────────────────────────────────────────────────────────────────────────────

const setInstall = (dir: string, i: Installing | undefined) =>
  usePackages.setState((s) => {
    const { [dir]: _, ...rest } = s.installs;
    return { installs: i ? { ...rest, [dir]: i } : rest };
  });
const post = async <T>(path: string, body: unknown): Promise<T> => {
  const res = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = (await res.json()) as T & { error?: string };
  if (data.error) throw new Error(data.error);
  return data;
};
/** The end of a run's output. */
async function tailOf(id: string): Promise<string> {
  const text = await fetch(`/api/scripts/log?id=${encodeURIComponent(id)}&from=0`).then((r) => r.text()).catch(() => "");
  let out = "";
  for (const l of text.split("\n")) {
    try {
      const e = JSON.parse(l) as RunEvent;
      if (e.type === "out") out = addOutput(out, e);
    } catch {
      /* the last, unfinished line */
    }
  }
  return out.trim().split("\n").slice(-12).join("\n");
}

/** One folder's `<manager> install`, to its end. The project's own is the Scripts tab's "install" too. */
async function installOne(dir: string, reveal: boolean): Promise<boolean> {
  setInstall(dir, { state: "running" });
  try {
    let run: RunSummary | undefined;
    if (useScripts.getState().dir === dir) {
      await useScripts.getState().run(INSTALL_SCRIPT, { reveal });
      const view = useScripts.getState().dir === dir ? useScripts.getState().runs[INSTALL_SCRIPT] : undefined;
      // it couldn't start (no such package manager)
      if (view?.summary.id.startsWith("failed-")) throw new Error(view.log.trim());
      run = view?.summary;
    }
    run ??= await post<RunSummary>("/api/scripts/run", { path: dir, script: INSTALL_SCRIPT });
    const id = run.id;
    for (let missed = 0; run.status === "running"; ) {
      await new Promise((r) => setTimeout(r, 700));
      const got = await fetch(`/api/scripts?path=${encodeURIComponent(dir)}`).then((r) => r.json() as Promise<{ runs?: RunSummary[] }>).catch(() => undefined);
      const now = got?.runs?.find((r) => r.id === id);
      if (now) {
        run = now;
        missed = 0;
      } else if (++missed > 5) throw new Error("The install can't be followed any more");
    }
    if (run.status === "exited") {
      setInstall(dir, undefined);
      return true;
    }
    setInstall(dir, { state: "failed", log: run.status === "stopped" ? "Stopped" : await tailOf(id) });
  } catch (e) {
    setInstall(dir, { state: "failed", log: (e as Error).message });
  }
  return false;
}

/** Installs the project's outdated folders (or the ones named), one after another; true when all went well. */
export async function installPackages(root: string, dirs = outdatedNow(root).map((f) => f.dir), reveal = false): Promise<boolean> {
  if (usePackages.getState().busy[root] || !dirs.length) return false;
  const setBusy = (on: boolean) => usePackages.setState((s) => ({ busy: { ...s.busy, [root]: on } }));
  setBusy(true);
  let ok = true;
  try {
    // one that fails doesn't keep the others from theirs
    for (const dir of dirs) ok = (await installOne(dir, reveal)) && ok;
    await checkPackages(root, true);
  } finally {
    setBusy(false);
  }
  if (ok && !outdatedNow(root).length) usePackages.setState((s) => ({ done: { ...s.done, [root]: Date.now() } }));
  return ok;
}
export const clearDone = (root: string) =>
  usePackages.setState((s) => {
    if (!(root in s.done)) return s;
    const { [root]: _, ...done } = s.done;
    return { done };
  });

// ── A script and its packages ────────────────────────────────────────────────────────────────────

/** Before a script starts: with "Always install first" its folder's outdated packages are installed; false when that failed. Nothing is asked. */
export async function beforeScript(dir: string, script: string): Promise<boolean> {
  const { on, start } = usePackages.getState();
  if (!on || start !== "install" || script === INSTALL_SCRIPT || dir !== rootNow()) return true;
  // as it is now, not as last read; a slow disk doesn't hold the script up
  await Promise.race([checkPackages(dir), new Promise((r) => setTimeout(r, 2000))]);
  if (!outdatedNow(dir).some((f) => f.dir === dir) || usePackages.getState().busy[dir]) return true;
  // its output is on screen while it runs, and stays there if it fails
  return installPackages(dir, [dir], true);
}

/** A script that failed because of packages its folder still has to install. */
export interface PackagesFailure {
  root: string;
  script: string;
  /** The run, for Not now. */
  run: string;
  folder: PackageFolder;
  culprits: Culprit[];
  /** Nothing was ever installed there. */
  never?: boolean;
}
type FailureState = Pick<PackagesState, "on" | "start" | "info" | "ignored" | "never" | "notNow">;
/** What to suggest under a run: only after it failed, and only when its output blames a package that differs. */
export function failureOf(view: RunView | undefined, dir: string | undefined, s: FailureState): PackagesFailure | undefined {
  const run = view?.summary;
  if (!run || !dir || run.status !== "failed" || run.script === INSTALL_SCRIPT || !s.on || s.start === "nothing" || s.notNow.includes(run.id)) return undefined;
  const never = s.never[dir];
  const folder = never ?? outdatedOf(s.info[dir], s.ignored).find((f) => f.dir === dir);
  if (!folder) return undefined;
  const culprits = culpritsOf(view.log, folder);
  return culprits.length ? { root: dir, script: run.script, run: run.id, folder, culprits, ...(never ? { never: true } : {}) } : undefined;
}
export const notNow = (run: string) => usePackages.setState((s) => ({ notNow: [...s.notNow, run] }));
/** Installs, then runs the script again the way it ran; a failed install stays on screen instead. */
export async function installAndRunAgain(f: PackagesFailure): Promise<void> {
  if (!(await installPackages(f.root, [f.folder.dir], true)) || useScripts.getState().dir !== f.root) return;
  await useScripts.getState().restart(f.script, { noAsk: true });
}

// ── Following the project ────────────────────────────────────────────────────────────────────────

const QUIET_MS = 400;
const AGAIN_MS = 15_000;

/** Called once (App). Returns the cleanup. */
export function startPackages(): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const soon = () => {
    clearTimeout(timer);
    timer = setTimeout(() => void checkPackages(), QUIET_MS);
  };
  setBeforeRun(beforeScript);
  soon();
  const offs = [
    useExplorer.subscribe((s, p) => {
      if (s.snapshot === p.snapshot || (s.snapshot?.rootDir === p.snapshot?.rootDir && !!s.snapshot?.diff === !!p.snapshot?.diff)) return;
      soon();
    }),
    useDiskFiles.subscribe((s, p) => {
      const root = rootNow();
      if (!root) return;
      if (s.all !== p.all || Object.keys(s.versions).some((k) => s.versions[k] !== p.versions[k] && k.startsWith(`${root}|`) && isPackageFile(k.slice(root.length + 1)))) soon();
    }),
    // an install from the Scripts tab, the tests panel…, and a script that failed: is it the packages?
    useScripts.subscribe((s, p) => {
      if (!s.dir || s.dir !== p.dir || s.runs === p.runs) return;
      const failed = Object.values(s.runs).some((r) => r.summary.status === "failed" && p.runs[r.summary.script]?.summary.status !== "failed");
      if (failed || s.runs[INSTALL_SCRIPT]?.summary.status !== p.runs[INSTALL_SCRIPT]?.summary.status) soon();
    }),
  ];
  const again = setInterval(() => {
    const root = rootNow();
    if (root && !document.hidden && (outdatedNow(root).length || usePackages.getState().never[root])) void checkPackages(root);
  }, AGAIN_MS);
  return () => {
    clearTimeout(timer);
    clearInterval(again);
    setBeforeRun(undefined);
    for (const off of offs) off();
  };
}

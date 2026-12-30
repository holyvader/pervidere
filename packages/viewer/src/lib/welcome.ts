import type { SetupInfo } from "@pervidere/schema";
import { create } from "zustand";
import { useExplorer } from "../store.ts";
import { focusGroup, groupAt, openPlainFile, tabShown, useCodeEditor } from "./codeEditor.ts";
import { beforeSwitch } from "./keepView.ts";
import { useOpenProjects, workspaceLabels } from "./openProjects.ts";
import { checkPackages, installPackages, outdatedNow, usePackages } from "./packages.ts";
import { INSTALL, scriptRun, type StepId, type Step, stepsOf } from "./welcomeSteps.ts";
import { useScripts } from "./scripts.ts";
import { readSetting, writeSetting } from "./settings.ts";
import { setUpdatesSetting, useUpdatesSettings } from "./updatesSettings.ts";
import { readWhatsNew, useWhatsNew } from "./whatsNew.ts";
import { isAway } from "./workspace.ts";

/*
 * The Welcome tab (Bart, 2026-12-23): first in the editor's strip, open by itself only for a new
 * checkout, a clone, a worktree or a folder the app opens for the first time, and once after the app
 * updates, with What's new at its top (Settings › Welcome: each on its own, or every project). It says what the checkout needs before it runs (scanner/src/setup.ts) and
 * where to start; nothing runs until a button is pressed.
 *
 * It isn't a file, so it isn't one of `useCodeEditor`'s tabs: it's kept here per project, and gives
 * way as soon as the left group shows a file (a tab clicked, a jump, a file from the tree).
 */

export type WelcomeWhen = "new" | "every" | "never";
export const WELCOME_KEY = "pervidere.welcome";
export const KNOWN_KEY = "pervidere.knownCheckouts";
const TABS_KEY = "pervidere.welcomeTabs";
const KNOWN_MAX = 2000;
/** What opens the tab by itself, each on or off (`every` covers new checkouts too). */
export interface WelcomeOpens {
  new: boolean;
  update: boolean;
  every: boolean;
}
export const WELCOME_OPTIONS: { value: keyof WelcomeOpens; label: string; hint: string }[] = [
  { value: "new", label: "For new checkouts", hint: "A clone, a worktree or a folder you open here for the first time" },
  { value: "update", label: "After the app updates", hint: "Once per version, with what's new at the top" },
  { value: "every", label: "Every time a project opens", hint: "Also for projects you already know" },
];
export const welcomeOpensOf = (when: WelcomeWhen, update: boolean): WelcomeOpens => ({ new: when !== "never", update, every: when === "every" });
/** What the tab's footer says. */
export function opensLabel(o: WelcomeOpens): string {
  if (o.every) return o.update ? "Every time, after updates" : "Every time a project opens";
  if (o.new) return o.update ? "For new checkouts, after updates" : "For new checkouts";
  return o.update ? "After the app updates" : "Only when you ask";
}
const readWhen = (): WelcomeWhen => {
  const v = readSetting<string>(WELCOME_KEY, "new");
  return v === "every" || v === "never" ? v : "new";
};

/** What the server said, and when it was read (a run that ended later isn't in it yet). */
type Setup = SetupInfo & { readAt: number };

interface WelcomeState {
  when: WelcomeWhen;
  /** The projects with the tab open; whether it's the one shown. */
  tabs: Record<string, { shown: boolean }>;
  /** Projects opened for the first time since the app started ("New worktree of…"), and the ones cloned here. */
  fresh: Record<string, "new" | "cloned">;
  setup: Record<string, Setup | { error: string }>;
  skipped: Record<string, StepId[]>;
  /** The environment files being copied, or why they weren't. */
  env: Record<string, { copying?: boolean; error?: string; copied?: "main" | "example" }>;
  /** "Do all three" is running there. */
  all: Record<string, boolean>;
}
const savedTabs = (): WelcomeState["tabs"] => {
  const v = readSetting<unknown>(TABS_KEY, {});
  return Object.fromEntries(Object.entries(v && typeof v === "object" ? v : {}).map(([root, t]) => [root, { shown: !!(t as { shown?: unknown } | null)?.shown }]));
};
export const useWelcome = create<WelcomeState>(() => ({ when: readWhen(), tabs: savedTabs(), fresh: {}, setup: {}, skipped: {}, env: {}, all: {} }));

// a tab left open is there after a reload, as a file's is
useWelcome.subscribe((s, p) => s.tabs !== p.tabs && writeSetting(TABS_KEY, Object.keys(s.tabs).length ? s.tabs : undefined));

function setWelcomeWhen(when: WelcomeWhen) {
  writeSetting(WELCOME_KEY, when === "new" ? undefined : when);
  useWelcome.setState({ when });
}
export const useWelcomeOpens = (): WelcomeOpens => welcomeOpensOf(useWelcome((s) => s.when), useUpdatesSettings((s) => s.whatsNew));
export function setWelcomeOpens(key: keyof WelcomeOpens, on: boolean) {
  if (key === "update") setUpdatesSetting("whatsNew", on);
  else if (key === "every") setWelcomeWhen(on ? "every" : "new");
  else setWelcomeWhen(on ? "new" : "never");
}

// ── Which projects are new ────────────────────────────────────────────────────────────────────────

const known = () => {
  const v = readSetting<unknown>(KNOWN_KEY, null);
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : undefined;
};
/** The first start with this tab: every project the app has read already is known, none of them new. */
export function seedKnown(roots: readonly (string | undefined)[]) {
  if (known()) return;
  writeSetting(KNOWN_KEY, [...new Set([...roots, ...useOpenProjects.getState().order].filter((r): r is string => !!r))].slice(-KNOWN_MAX));
}

/** A worktree removed: one made again in its folder is a new checkout. */
export function forgetCheckout(root: string) {
  const list = known();
  if (list?.includes(root)) writeSetting(KNOWN_KEY, list.filter((r) => r !== root));
  seen.delete(root);
  closeWelcome(root);
}

/** Whether a project that opens gets the tab. */
export const opensWelcome = (when: WelcomeWhen, isNew: boolean, seenSinceStart: boolean): boolean => (when === "never" ? false : when === "every" ? !seenSinceStart || isNew : isNew);

/** Shown since the app started (coming back to one kept open isn't opening it). */
const seen = new Set<string>();
/** Folders cloned from the app just now (lib/cloneRepo.ts). */
export const markCloned = (root: string) => useWelcome.setState((s) => ({ fresh: { ...s.fresh, [root]: "cloned" } }));

function projectShown(root: string) {
  const list = known();
  const isNew = !!list && !list.includes(root);
  if (isNew) writeSetting(KNOWN_KEY, [...list, root].slice(-KNOWN_MAX));
  const first = !seen.has(root);
  seen.add(root);
  // a Claude thread's own copy isn't a checkout you made
  if (workspaceLabels.of(root)) return;
  if (isNew) useWelcome.setState((s) => ({ fresh: { ...s.fresh, [root]: s.fresh[root] ?? "new" } }));
  // after an update: the first project shown, once
  const { fresh, offered } = useWhatsNew.getState();
  const news = fresh && !offered;
  if (news) useWhatsNew.setState({ offered: true });
  if (news || opensWelcome(useWelcome.getState().when, isNew, !first)) openWelcome(root);
  else if (useWelcome.getState().tabs[root] && !useWelcome.getState().setup[root]) void checkSetup(root);
}

// ── The tab ──────────────────────────────────────────────────────────────────────────────────────

const rootNow = () => {
  const s = useExplorer.getState().snapshot;
  return s && !isAway(s) ? s.rootDir : undefined;
};
const setTab = (root: string, tab: { shown: boolean } | undefined) =>
  useWelcome.setState((s) => {
    const { [root]: _, ...rest } = s.tabs;
    return { tabs: tab ? { ...rest, [root]: tab } : rest };
  });

/** Opens the tab, or shows it as it was. */
export function openWelcome(root = rootNow()) {
  if (!root) return;
  setTab(root, { shown: true });
  void checkSetup(root);
  if (root !== rootNow()) return;
  const ex = useExplorer.getState();
  focusGroup("left");
  ex.leavePluginSpace();
  ex.setDockMax(false);
  ex.setArea("editor");
}
export const canWelcome = () => !!rootNow();
export function closeWelcome(root = rootNow()) {
  if (!root || !useWelcome.getState().tabs[root]) return;
  const news = useWhatsNew.getState();
  if (news.fresh || news.asked === root) readWhatsNew();
  setTab(root, undefined);
}
/** What's new is what the tab is about: asked for, or the app was updated and there's nothing to set up first. */
export const newsFirst = (news: { fresh: boolean; asked?: string }, root: string, newCheckout: boolean): boolean => news.asked === root || (news.fresh && !newCheckout);
/** Help › Welcome, the palette, Settings' Show now: the checkout's own page, not What's new. */
export function showWelcome(root = rootNow()) {
  if (!root) return;
  if (newsFirst(useWhatsNew.getState(), root, !!useWelcome.getState().fresh[root])) readWhatsNew();
  openWelcome(root);
}
/** Help › What's New: on the project's Welcome tab, or on the page with no project open. */
export function openWhatsNew() {
  const root = rootNow();
  if (!canWhatsNew()) return;
  useWhatsNew.setState({ asked: root ?? "" });
  openWelcome(root);
}
/** Not over a comparison or a commit: those show no Welcome. */
export const canWhatsNew = () => !useExplorer.getState().snapshot || canWelcome();
/** The left group shows a file now: the tab stays, behind it. */
export function leaveWelcome(root = rootNow()) {
  if (root && useWelcome.getState().tabs[root]?.shown) setTab(root, { shown: false });
}
/** The tab's state in a project: `shown` too when there's no file to show instead. */
export const welcomeIn = (tabs: WelcomeState["tabs"], root: string | undefined, leftFile: string | undefined): { open: boolean; shown: boolean } => {
  const t = root ? tabs[root] : undefined;
  return { open: !!t, shown: !!t && (t.shown || !leftFile) };
};
const leftFile = () => groupAt(useCodeEditor.getState(), "left")?.active;
/** The tab is what's in front in the focused group: ⌘W and "Close" mean it. */
export function welcomeInFront(): boolean {
  const root = rootNow();
  return !!root && useCodeEditor.getState().side === "left" && welcomeIn(useWelcome.getState().tabs, root, leftFile()).shown;
}

let started = false;
/** Called once (App): follows the project on screen and the left group's file. */
export function startWelcome() {
  if (started) return;
  started = true;
  const shown = () => {
    const root = rootNow();
    if (root) projectShown(root);
  };
  shown();
  // coming to a project left on its Welcome: its file shows (with none open the tab still does), unless a Welcome is what is shown now
  beforeSwitch.add((to) => !welcomeInFront() && leaveWelcome(to));
  useExplorer.subscribe((s, p) => {
    if (s.snapshot !== p.snapshot && s.snapshot?.rootDir !== p.snapshot?.rootDir) shown();
  });
  tabShown.add(() => useCodeEditor.getState().side === "left" && leaveWelcome());
  useCodeEditor.subscribe((s, p) => {
    if (s.root !== p.root) return;
    const now = groupAt(s, "left");
    const was = groupAt(p, "left");
    // a tab closed behind it isn't a file opened
    const closed = !!was?.active && !!now && !now.tabs.includes(was.active) && now.tabs.length < was.tabs.length;
    if ((now?.active !== was?.active && now?.active && !closed) || (s.reveal !== p.reveal && s.side === "left" && !closed)) leaveWelcome(s.root);
  });
  // closed in the Projects panel: opening it again is opening it
  useOpenProjects.subscribe((s, p) => {
    if (s.order === p.order) return;
    for (const r of p.order)
      if (!s.order.includes(r)) {
        seen.delete(r);
        closeWelcome(r);
      }
  });
  // a step's script ended (from here, the Scripts tab or anywhere): read again what's missing
  useScripts.subscribe((s, p) => {
    const root = s.dir;
    if (!root || root !== p.dir || !useWelcome.getState().tabs[root]) return;
    if (s.runs[INSTALL]?.summary.status !== p.runs[INSTALL]?.summary.status) void checkSetup(root);
  });
}

// ── What the checkout needs ──────────────────────────────────────────────────────────────────────

const post = async <T>(path: string, root: string): Promise<T> => {
  const res = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path: root }) });
  const data = (await res.json()) as T & { error?: string };
  if (!res.ok) throw new Error(data.error ?? `The server answered ${res.status}`);
  return data;
};

/** Reads again what's missing ("Check again"). */
export async function checkSetup(root: string) {
  void checkPackages(root);
  const readAt = Date.now();
  const answer = await post<SetupInfo>("/api/git/setup", root).then((s): Setup => ({ ...s, readAt })).catch((e: Error) => ({ error: e.message }));
  useWelcome.setState((s) => ({ setup: { ...s.setup, [root]: answer } }));
}

const packagesNow = (root: string) => {
  const folders = outdatedNow(root);
  const { busy, installs } = usePackages.getState();
  return { folders, busy: busy[root], failed: folders.some((f) => installs[f.dir]?.state === "failed") };
};
/** The project's steps as they stand now. */
export function stepsNow(root: string): Step[] {
  const w = useWelcome.getState();
  const setup = w.setup[root];
  const scripts = useScripts.getState();
  return setup && "dir" in setup ? stepsOf(setup, scripts.dir === root ? scripts.runs : {}, w.env[root], w.skipped[root], packagesNow(root)) : [];
}

export function skipStep(root: string, id: StepId, skip = true) {
  useWelcome.setState((s) => ({ skipped: { ...s.skipped, [root]: skip ? [...new Set([...(s.skipped[root] ?? []), id])] : (s.skipped[root] ?? []).filter((x) => x !== id) } }));
}

/** Runs one of the open project's scripts and waits: how it ended, or `up` once it prints its address. */
async function runAndWait(root: string, script: string, noAsk = false): Promise<"done" | "failed" | "up" | "gone"> {
  if (useScripts.getState().dir !== root) return "gone";
  if (useScripts.getState().runs[script]?.summary.status !== "running" && !(await useScripts.getState().run(script, { reveal: false, noAsk }))) return "gone";
  return new Promise((resolve) => {
    const look = (): boolean => {
      const s = useScripts.getState();
      const run = s.dir === root ? scriptRun(s.runs[script]) : "gone";
      if (run === "running" || run === "none") return false;
      resolve(run);
      return true;
    };
    if (look()) return;
    const stop = useScripts.subscribe(() => look() && stop());
  });
}

/** Does a step; true when it's done (the dev server: up). */
export async function doStep(root: string, id: StepId): Promise<boolean> {
  const setup = useWelcome.getState().setup[root];
  if (!setup || !("dir" in setup)) return false;
  skipStep(root, id, false);
  if (id === "env") {
    const setEnv = (env: WelcomeState["env"][string]) => useWelcome.setState((s) => ({ env: { ...s.env, [root]: env } }));
    const from = setup.env?.from === "main" ? "main" : "example";
    setEnv({ copying: true });
    try {
      const { copied } = await post<{ copied: string[] }>("/api/git/setup-env", root);
      setEnv(copied.length ? { copied: from } : { error: "Nothing was copied: a file or a link of that name is there already" });
      await checkSetup(root);
      // an example's copy has no values yet: opened to fill them in
      if (copied.length && from === "example" && rootNow() === root && !useWelcome.getState().all[root]) openPlainFile(copied[0]!);
      return copied.length > 0;
    } catch (e) {
      setEnv({ error: (e as Error).message });
      return false;
    }
  }
  if (id === "install") {
    if (setup.install?.done && outdatedNow(root).length) return installPackages(root);
    const end = await runAndWait(root, INSTALL);
    await Promise.all([checkSetup(root), checkPackages(root)]);
    return end === "done";
  }
  // "Do all" has just installed them, and a skipped step is an answer already
  const w = useWelcome.getState();
  const end = await runAndWait(root, setup.dev!.script, !!w.all[root] || !!w.skipped[root]?.includes("install"));
  if (end === "up" && rootNow() === root) useExplorer.getState().setPanel("preview", true);
  return end === "up";
}

/** "Do all three": each step left, one after another; stops at the first that fails. */
export async function doAll(root: string) {
  if (useWelcome.getState().all[root]) return;
  const setAll = (on: boolean) => useWelcome.setState((s) => ({ all: { ...s.all, [root]: on } }));
  setAll(true);
  try {
    for (const { id } of stepsNow(root).filter((s) => s.state !== "done" && s.state !== "skipped")) if (!(await doStep(root, id))) break;
    // the values an example's copy still needs: opened last, so it doesn't take the tab's place while the steps run
    const { env, setup } = useWelcome.getState();
    const now = setup[root];
    if (env[root]?.copied === "example" && now && "dir" in now && now.env?.files[0] && rootNow() === root) openPlainFile(now.env.files[0]);
  } finally {
    setAll(false);
  }
}

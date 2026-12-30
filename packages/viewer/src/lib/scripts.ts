import { addOutput, INSTALL_SCRIPT, type RunEvent, type RunSummary, type ScriptsInfo } from "@pervidere/schema";
import { create } from "zustand";
import { branchFollowing } from "./branchRun.ts";
import { LOCAL_URL } from "./localUrl.ts";

/*
 * package.json scripts of the open folder (the server's /api/scripts, scanner/src/scripts.ts): the
 * list, running and stopping them by name, and each run's output as it comes. The Scripts console
 * (components/scripts/ScriptsConsole.tsx) and the status bar's chips read this; ⌘K's `>` runs one.
 * Runs live in the server, so a reload finds them again (`load`) and follows them from the start.
 */

/** A run as the page knows it: the server's summary and its output so far. */
export interface RunView {
  summary: RunSummary;
  /** The output, newest last (what the page keeps of it: `LOG_KEEP`). */
  log: string;
  /** The next output piece to ask for. */
  next: number;
}

/** `debug`: the Node inspector on; `reveal` false: the Scripts tab isn't brought up (the Debug tab started it). */
export interface RunOptions {
  debug?: boolean;
  reveal?: boolean;
  /** Started by the app itself, or installed just now: no install first. */
  noAsk?: boolean;
}

/** What goes first when a script is started: false stops it (lib/packages.ts: "Always install first"). */
let beforeRun: ((dir: string, script: string) => Promise<boolean>) | undefined;
export const setBeforeRun = (f: typeof beforeRun) => void (beforeRun = f);

interface ScriptsState {
  /** The folder whose package.json is listed (the open snapshot's root). */
  dir?: string;
  info?: ScriptsInfo;
  error?: string;
  /** Each script's latest run, by script name. */
  runs: Record<string, RunView>;
  /** The console is open, on this script. */
  open: boolean;
  selected?: string;
  load: (dir: string | undefined) => Promise<void>;
  /** `debug`: with the Node inspector on (the Debug panel's breakpoints stop in its processes). False: not started (the install that goes first failed). */
  run: (script: string, opts?: RunOptions) => Promise<boolean>;
  stop: (script: string) => Promise<void>;
  /** Stops it and runs it again (`debug`: as asked, else as it ran). */
  restart: (script: string, opts?: RunOptions) => Promise<void>;
  /** Forgets a finished run (failed, done, stopped): its chip and output go, here and on the server. */
  dismiss: (script: string) => Promise<void>;
  /** Empties a run's output on screen (it keeps running): only what comes after shows, also after a reload. */
  clearLog: (script: string) => void;
  /** Runs whose screen was asked for (or put away) by hand: else it shows once the script asked something. */
  screens: Record<string, boolean>;
  showScreen: (id: string, on: boolean) => void;
  show: (script?: string) => void;
  close: () => void;
}

/** Output kept per run in the page: the last ~400 kB (a dev server's log grows for days). */
const LOG_KEEP = 400_000;
/** `:5173` from a local address, or "" (never throws on a bad one). */
export function portOf(url: string): string {
  try {
    const port = new URL(url).port;
    return port ? `:${port}` : "";
  } catch {
    return "";
  }
}
const following = new Map<string, AbortController>();

/** Where each cleared run's output starts again (run id → output piece), for the tab's life: a reload doesn't bring it back. */
const CLEARED_KEY = "pervidere.scripts.cleared";
function clearedFrom(id: string): number {
  try {
    return (JSON.parse(sessionStorage.getItem(CLEARED_KEY) ?? "{}") as Record<string, number>)[id] ?? 0;
  } catch {
    return 0;
  }
}
function rememberCleared(id: string, next: number) {
  try {
    const all = JSON.parse(sessionStorage.getItem(CLEARED_KEY) ?? "{}") as Record<string, number>;
    all[id] = next;
    // only the latest few runs matter (each script's latest run is the one shown)
    const keep = Object.entries(all).slice(-50);
    sessionStorage.setItem(CLEARED_KEY, JSON.stringify(Object.fromEntries(keep)));
  } catch {
    /* no storage: cleared until a reload */
  }
}
/** Each folder's console as it was left (another project on screen): its scripts, runs and selection. */
const cache = new Map<string, { info: ScriptsInfo; runs: Record<string, RunView>; selected?: string }>();

const post = async (path: string, body: unknown) => {
  const res = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = (await res.json()) as RunSummary | { error: string };
  if ("error" in data) throw new Error(data.error);
  return data;
};

export const useScripts = create<ScriptsState>((set, get) => {
  /** Puts a run in (or updates it), keeping its output. */
  const upsert = (summary: RunSummary) =>
    set((s) => {
      const was = s.runs[summary.script];
      const same = was?.summary.id === summary.id;
      return { runs: { ...s.runs, [summary.script]: { summary, log: same ? was.log : "", next: same ? was.next : 0 } } };
    });

  /** Follows a run's output (once per run): pieces as they come, then how it ended. */
  const follow = async (summary: RunSummary) => {
    if (following.has(summary.id)) return;
    const abort = new AbortController();
    following.set(summary.id, abort);
    const take = (e: RunEvent | { type: "missing" }) => {
      const view = get().runs[summary.script];
      if (!view || view.summary.id !== summary.id) return;
      if (e.type === "out") {
        if (e.seq < view.next) return;
        const log = addOutput(view.log, e).slice(-LOG_KEEP);
        // the address a dev server prints: the server finds it too, but the page sees it first
        const url = view.summary.url ?? LOCAL_URL.exec(e.text)?.[0] ?? null;
        set((s) => ({ runs: { ...s.runs, [summary.script]: { summary: { ...view.summary, url }, log, next: e.seq + 1 } } }));
      } else if (e.type === "exit" || e.type === "asks") set((s) => ({ runs: { ...s.runs, [summary.script]: { ...s.runs[summary.script]!, summary: e.run } } }));
    };
    try {
      const view = get().runs[summary.script];
      const res = await fetch(`/api/scripts/log?id=${encodeURIComponent(summary.id)}&from=${view?.next ?? 0}`, { signal: abort.signal });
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
    } catch {
      /* the page going away, or the server: the summary stays as last known */
    } finally {
      // only this follower's entry: a newer one for the same run (project switched away and back) stays
      if (following.get(summary.id) === abort) following.delete(summary.id);
    }
  };

  /**
   * One output stream at a time (A6: the page's connections are few): the selected script's run.
   * The others' state comes from polling the list while they run.
   */
  const followSelected = () => {
    const { runs, selected, info } = get();
    // Run this branch's follower holds the one log stream (A28): the console polls meanwhile
    const pick = branchFollowing() ? undefined : runs[selected ?? ""] ?? runs[firstScript(info?.scripts) ?? ""] ?? Object.values(runs).find((r) => r.summary.status === "running");
    for (const [id, a] of following) {
      if (id === pick?.summary.id) continue;
      a.abort();
      following.delete(id);
    }
    if (pick) void follow(pick.summary);
    schedulePoll();
  };
  let pollTimer: ReturnType<typeof setTimeout> | undefined;
  const schedulePoll = () => {
    clearTimeout(pollTimer);
    const { runs } = get();
    if (!Object.values(runs).some((r) => r.summary.status === "running" && !following.has(r.summary.id))) return;
    pollTimer = setTimeout(async () => {
      const dir = get().dir;
      if (!dir) return;
      const data = (await fetch(`/api/scripts?path=${encodeURIComponent(dir)}`).then((r) => r.json()).catch(() => undefined)) as { runs?: RunSummary[] } | undefined;
      if (get().dir !== dir || !data?.runs) return schedulePoll();
      for (const r of data.runs) {
        const v = get().runs[r.script];
        if (v?.summary.id === r.id && !following.has(r.id) && (v.summary.status !== r.status || v.summary.url !== r.url || v.summary.asks !== r.asks)) set((s) => ({ runs: { ...s.runs, [r.script]: { ...v, summary: r } } }));
      }
      schedulePoll();
    }, 3000);
  };

  return {
    runs: {},
    open: false,
    screens: {},

    load: async (dir) => {
      if (dir === get().dir && (get().info || get().error)) return;
      // the folder left: kept as it was (A31), so its console is the same on return
      const was = get();
      if (was.dir && was.info) cache.set(was.dir, { info: was.info, runs: was.runs, selected: was.selected });
      for (const a of following.values()) a.abort();
      following.clear();
      const kept = dir ? cache.get(dir) : undefined;
      set({ dir, info: kept?.info, error: undefined, runs: kept?.runs ?? {}, selected: kept?.selected });
      if (!dir) return;
      try {
        const res = await fetch(`/api/scripts?path=${encodeURIComponent(dir)}`);
        const data = (await res.json()) as (ScriptsInfo & { runs: RunSummary[] }) | { error: string };
        if (get().dir !== dir) return;
        if ("error" in data) return set({ error: data.error });
        const { runs, ...info } = data;
        // the newest run of each script (the list comes newest first), with the output already read of a kept one
        const latest = new Map<string, RunSummary>();
        for (const r of runs) if (!latest.has(r.script)) latest.set(r.script, r);
        const before = get().runs;
        set({ info, runs: Object.fromEntries([...latest].map(([script, summary]) => [script, before[script]?.summary.id === summary.id ? { ...before[script]!, summary } : { summary, log: "", next: clearedFrom(summary.id) }])) });
        followSelected();
      } catch (e) {
        if (get().dir === dir) set({ error: (e as Error).message });
      }
    },

    run: async (script, opts) => {
      const { dir } = get();
      if (!dir) return false;
      if (script !== INSTALL_SCRIPT && !opts?.noAsk && beforeRun && get().runs[script]?.summary.status !== "running" && (!(await beforeRun(dir, script)) || get().dir !== dir)) return false;
      set(opts?.reveal === false ? { selected: script } : { open: true, selected: script });
      try {
        const summary = await post("/api/scripts/run", { path: dir, script, ...(opts?.debug ? { debug: true } : {}) });
        // another project opened meanwhile: its scripts aren't this one's (the run is the server's, found again on return)
        if (get().dir !== dir) return true;
        upsert(summary);
        followSelected();
      } catch (e) {
        if (get().dir !== dir) return true;
        const now = Date.now();
        // a run that couldn't start (no package manager, the script gone): shown as failed, with why
        set((s) => ({
          runs: {
            ...s.runs,
            [script]: { summary: { id: `failed-${now}`, dir, script, command: s.info?.scripts[script] ?? "", status: "failed", exitCode: null, startedAt: now, endedAt: now, url: null }, log: `${(e as Error).message}\n`, next: 0 },
          },
        }));
      }
      return true;
    },

    stop: async (script) => {
      const run = get().runs[script];
      if (!run || run.summary.status !== "running") return;
      try {
        // its end comes with its output (often before this answers, which still says "running")
        await post("/api/scripts/stop", { id: run.summary.id });
      } catch {
        /* already gone */
      }
    },

    restart: async (script, opts) => {
      const run = get().runs[script];
      const debug = opts?.debug ?? !!run?.summary.debug;
      // installed before it's stopped: if that fails, it keeps running
      const dir = get().dir;
      if (dir && script !== INSTALL_SCRIPT && !opts?.noAsk && beforeRun && (!(await beforeRun(dir, script)) || get().dir !== dir)) return;
      if (run?.summary.status === "running") {
        await get().stop(script);
        // wait for it to end (its output stream says so), at most 4 s
        for (let i = 0; i < 40 && get().runs[script]?.summary.status === "running"; i++) await new Promise((r) => setTimeout(r, 100));
      }
      await get().run(script, { ...opts, debug, noAsk: true });
    },

    dismiss: async (script) => {
      const run = get().runs[script];
      if (!run || run.summary.status === "running") return;
      following.get(run.summary.id)?.abort();
      set((s) => {
        const { [script]: _gone, ...rest } = s.runs;
        return { runs: rest };
      });
      // a run that never started (`failed-…`) exists only here
      if (!run.summary.id.startsWith("failed-")) await fetch("/api/scripts/dismiss", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: run.summary.id }) }).catch(() => {});
    },

    clearLog: (script) => {
      const run = get().runs[script];
      if (!run || !run.log) return;
      rememberCleared(run.summary.id, run.next);
      set((s) => ({ runs: { ...s.runs, [script]: { ...s.runs[script]!, log: "" } } }));
    },

    showScreen: (id, on) => set((s) => ({ screens: { ...s.screens, [id]: on } })),

    show: (script) => {
      set((s) => ({ open: true, selected: script ?? s.selected ?? firstScript(s.info?.scripts) }));
      followSelected();
    },
    close: () => set({ open: false }),
  };
});

/** A script's name as shown: the built-in install is "install" (its real name can't clash with a package.json script). */
export const scriptLabel = (name: string) => (name === INSTALL_SCRIPT ? "install" : name);
export const isInstall = (name: string | undefined) => name === INSTALL_SCRIPT;
/** The script a console opens on by default: the folder's first own script, else install. */
export const firstScript = (scripts: Record<string, string> | undefined) => {
  const names = Object.keys(scripts ?? {});
  return names.find((n) => n !== INSTALL_SCRIPT) ?? names[0];
};

/** A run's own screen is shown instead of its log: it asked something, or it was picked. */
export const onScreen = (run: RunView | undefined, screens: Record<string, boolean>): boolean => !!run?.summary.terminal && (screens[run.summary.id] ?? !!run.summary.asked);

/** How a run is going, in a few words. */
export function runWords(s: RunSummary): string {
  const took = (ms: number) => (ms < 60_000 ? `${Math.max(1, Math.round(ms / 1000))}s` : `${Math.round(ms / 60_000)}m`);
  if (s.asks) return "waiting for your answer";
  if (s.status === "running") return `running ${took(Date.now() - s.startedAt)}`;
  const end = s.endedAt ?? Date.now();
  if (s.status === "stopped") return `stopped · ${took(end - s.startedAt)}`;
  if (s.status === "exited") return `done · ${took(end - s.startedAt)}`;
  const why = s.signal ? ` · ${s.signal}` : s.exitCode !== null ? ` · exit ${s.exitCode}` : "";
  return `failed${why} · ${took(end - s.startedAt)}`;
}

/** How long it has run, for its bar: "12 min". What ended, waits or failed says so in `runWords`. */
export function runFor(s: RunSummary, now = Date.now()): string {
  const secs = Math.max(1, Math.round((now - s.startedAt) / 1000));
  return secs < 60 ? `${secs} s` : secs < 3600 ? `${Math.floor(secs / 60)} min` : `${Math.floor(secs / 3600)} h ${Math.floor((secs % 3600) / 60)} min`;
}

/** The port a run couldn't have, because something else listens on it: its output says so. */
export function portTaken(log: string): number | undefined {
  const m = /\bport (\d{2,5}) is (?:already )?in use/i.exec(log) ?? /EADDRINUSE[^\n]*?:(\d{2,5})\b/.exec(log) ?? /address already in use[^\n]*?:(\d{2,5})\b/i.exec(log);
  const n = Number(m?.[1]);
  return Number.isInteger(n) && n > 0 && n < 65536 ? n : undefined;
}

/**
 * The port a script serves on, best guess first: the address its run printed, a "port in use" error
 * in its output (Vite's `Port 5173 is in use`, Node's `EADDRINUSE … :3000`, Next's `Port 3000 is
 * already in use`), then its command (`--port 5173`, `-p 3000`, `PORT=3000`). Undefined if none.
 */
export function scriptPort(command: string | undefined, view?: RunView): number | undefined {
  const ok = (n: number) => (Number.isInteger(n) && n > 0 && n < 65536 ? n : undefined);
  if (view?.summary.url) {
    const p = ok(Number(portOf(view.summary.url).slice(1)));
    if (p) return p;
  }
  const log = view?.log ?? "";
  const taken = portTaken(log);
  if (taken) return taken;
  const flag = /(?:--port[= ]|(?:^|\s)-p\s+|\bPORT=)(\d{2,5})\b/.exec(command ?? "");
  return flag ? ok(Number(flag[1])) : undefined;
}

/**
 * A `path:line` link in a script's output, as a project file for Code (or undefined: outside the
 * project). A script runs in its package's folder (`dir`), so a relative path is from there (Next's
 * `[browser]` frames: `src/app/page.tsx:31`); an absolute one must be inside the project (`root`).
 */
export function scriptLinkFile(file: string, dir: string | undefined, root: string | undefined): string | undefined {
  const r = root?.replace(/\/$/, "");
  const clean = file.replace(/^file:\/\//, "");
  if (clean.startsWith("/")) return r && clean.startsWith(`${r}/`) ? clean.slice(r.length + 1) : undefined;
  if (clean.startsWith("../")) return undefined;
  const d = dir?.replace(/\/$/, "");
  const rel = r && d && d.startsWith(`${r}/`) ? `${d.slice(r.length + 1)}/` : "";
  return `${rel}${clean.replace(/^\.\//, "")}`;
}

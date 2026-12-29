import { isWorkspaceTrusted } from "./formatter.ts";
import type { DebugBreakpoint, DebugConsoleEntry, DebugEvent, DebugPaused, DebugStatus, LiveValue } from "@pervidere/schema";
import { create } from "zustand";
import { showCode, useExplorer } from "../store.ts";
import { elementAtLine, openCode } from "./codeEditor.ts";
import { showPanel, usePanel } from "./panel.ts";
import { useScripts } from "./scripts.ts";
import { readSetting, writeSetting } from "./settings.ts";
import { frameFor, type HoverAnswer, HoverValueCache } from "./debugHover.ts";

/*
 * The live preview's debugger (Debug on, desktop app): breakpoints and logpoints set in the Code
 * view's gutter, pausing, stepping, scopes, watches and the page's console. The server holds the
 * browser session (scanner/src/debugger, POST /api/debug, GET /api/debug/events); this keeps the
 * breakpoints (per project, in localStorage) and mirrors what the server says.
 */

export type ConsoleFilter = "all" | "page" | "server" | "logpoints";

interface DebuggerState {
  status?: DebugStatus;
  /** This project's breakpoints (what the gutter shows), sent to the server on every change. */
  breakpoints: DebugBreakpoint[];
  console: DebugConsoleEntry[];
  /** The frame of the pause the Scope, Watch and console evaluate in. */
  frame: number;
  watches: string[];
  watchValues: Record<string, { value?: LiveValue; error?: string }>;
  filter: ConsoleFilter;
  /** console.debug shown too. */
  verbose: boolean;
  /** The gutter's right-click menu, or its condition / log message field. */
  menu?: { file: string; line: number; x: number; y: number };
  edit?: { file: string; line: number; kind: "condition" | "log"; x: number; y: number };
  /** The live preview's proxy origin while it's shown with Debug on: what to attach to. */
  preview?: string;
  /** The last command's error (shown in the panel). */
  error?: string;
  /** Pause asked of a server that runs nothing now: it stops when it next runs code. */
  pausing?: boolean;
}

const CONSOLE_MAX = 1000;
const BP_KEY = "pervidere.breakpoints";
const WATCH_KEY = "pervidere.debugWatches";

const rootNow = () => useExplorer.getState().snapshot?.rootDir;
const storedAll = () => readSetting<Record<string, DebugBreakpoint[]>>(BP_KEY, {});
const storedFor = (root: string | undefined) => (root ? (storedAll()[root] ?? []) : []);

export const useDebugger = create<DebuggerState>(() => ({
  breakpoints: storedFor(rootNow()),
  console: [],
  frame: 0,
  watches: readSetting<string[]>(WATCH_KEY, []),
  watchValues: {},
  filter: "all",
  verbose: false,
}));

/* ——— server calls ——— */

async function post<T = unknown>(op: string, body: Record<string, unknown> = {}): Promise<T> {
  const r = await fetch("/api/debug", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ root: rootNow(), op, ...body }) });
  const json = (await r.json().catch(() => ({ error: `HTTP ${r.status}` }))) as T & { error?: string };
  if (!r.ok) throw new Error(json.error ?? `HTTP ${r.status}`);
  return json;
}

const fail = (e: unknown) => useDebugger.setState({ error: (e as Error).message });

/* ——— events ——— */

let following = false;
let retry = 500;

/** Starts mirroring the server's debugger (once; it reconnects by itself). */
export function followDebugger() {
  if (following || typeof window === "undefined") return;
  following = true;
  void (async function loop() {
    for (;;) {
      try {
        const r = await fetch("/api/debug/events");
        if (!r.ok || !r.body) throw new Error(`HTTP ${r.status}`);
        retry = 500;
        // the server forgot our breakpoints when it restarted: send them again
        void sendBreakpoints();
        const reader = r.body.getReader();
        const dec = new TextDecoder();
        let buf = "";
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          for (let nl = buf.indexOf("\n"); nl >= 0; nl = buf.indexOf("\n")) {
            const line = buf.slice(0, nl);
            buf = buf.slice(nl + 1);
            if (line.trim()) onEvent(JSON.parse(line) as DebugEvent | { type: "ping" });
          }
        }
      } catch {
        /* the server went away: try again */
      }
      await new Promise((r) => setTimeout(r, retry));
      retry = Math.min(retry * 2, 10_000);
    }
  })();
}

function onEvent(e: DebugEvent | { type: "ping" }) {
  const s = useDebugger.getState();
  switch (e.type) {
    case "status": {
      const was = s.status?.paused;
      useDebugger.setState({ status: e.status, ...(e.status.paused && !was ? { frame: firstOwnFrame(e.status.paused) } : {}) });
      if (e.status.paused && !was) onPaused(e.status.paused);
      // attached (again) after a reload: the server binds the breakpoints it has
      if (e.status.attached && !s.status?.attached) void sendBreakpoints();
      return;
    }
    case "paused":
      useDebugger.setState({ status: s.status ? { ...s.status, paused: e.paused } : s.status, frame: firstOwnFrame(e.paused) });
      return onPaused(e.paused);
    case "resumed": {
      if (!s.status) return;
      const { paused: _gone, ...rest } = s.status;
      hoverCache.clear();
      useDebugger.setState({ status: rest, watchValues: {} });
      return;
    }
    case "bindings":
      if (s.status) useDebugger.setState({ status: { ...s.status, bindings: e.bindings } });
      return;
    case "console":
      // a page that logs a lot: entries are taken in every 100 ms, not one render each
      pending.push(e.entry);
      flushTimer ??= setTimeout(flushConsole, 100);
      return;
  }
}

let pending: DebugConsoleEntry[] = [];
let flushTimer: ReturnType<typeof setTimeout> | undefined;
function flushConsole() {
  flushTimer = undefined;
  if (!pending.length) return;
  const all = [...useDebugger.getState().console, ...pending];
  pending = [];
  useDebugger.setState({ console: all.length > CONSOLE_MAX ? all.slice(-CONSOLE_MAX) : all });
}

/** The topmost frame in the project's own code (a pause inside React shows where your code called it). */
export function firstOwnFrame(p: DebugPaused): number {
  const i = p.frames.findIndex((f) => !f.library && f.file && f.line);
  return i < 0 ? 0 : i;
}

function onPaused(p: DebugPaused) {
  useDebugger.setState({ pausing: false });
  // the Debug tab comes up on a pause (its call stack and scope), as in any IDE
  const panel = usePanel.getState();
  if (!panel.open || panel.tab !== "debug") showPanel("debug");
  const f = p.frames[firstOwnFrame(p)];
  if (f?.file && f.line) {
    revealFrame(f.file, f.line);
    selectPaused(f.file, f.line);
  }
  void refreshWatches();
}

/**
 * The component (or function) paused in is selected: the details show its live values, the
 * diagram, Render and Calls views mark it.
 */
function selectPaused(file: string, line: number) {
  const ex = useExplorer.getState();
  const snap = ex.snapshot;
  if (!snap) return;
  const id = elementAtLine(snap, file, line);
  if (id && snap.nodes[id]?.kind !== "module" && ex.selectedId !== id) ex.select(id);
}

/**
 * Shows the paused line in the editor, in Code. The live preview stays where it is (its panel holds
 * the page that paused).
 */
export function revealFrame(file: string, line: number) {
  showCode();
  openCode({ file, line }, false);
}

/* ——— attach ——— */

/** The live preview tells which page it shows (Debug on), or that it's gone. */
export function setDebugPreview(origin: string | undefined) {
  if (useDebugger.getState().preview === origin) return;
  useDebugger.setState({ preview: origin, error: undefined });
  followDebugger();
  if (origin) void attachWhenReady(origin);
  else if (useDebugger.getState().status?.attached) void post("detach").catch(() => {});
}

async function attachWhenReady(origin: string) {
  // the frame takes a moment to load: a few tries, then the error stands
  for (let i = 0; i < 5; i++) {
    if (useDebugger.getState().preview !== origin) return;
    try {
      const st = await post<DebugStatus>("status");
      if (!st.available) return useDebugger.setState({ status: st });
      if (st.attached) return;
      await post("attach", { preview: origin });
      await sendBreakpoints();
      return useDebugger.setState({ error: undefined });
    } catch (e) {
      if (i === 4) fail(e);
      await new Promise((r) => setTimeout(r, 400 * (i + 1)));
    }
  }
}

/* ——— breakpoints ——— */

let sendTimer: ReturnType<typeof setTimeout> | undefined;
/** Sends the breakpoints now (a debug test run awaits it before it starts, A4). */
export async function sendBreakpoints() {
  if (!isWorkspaceTrusted(rootNow())) return;
  try {
    // the project's folder: the dev server's processes find their files from it
    await post("breakpoints", { list: useDebugger.getState().breakpoints, ...(rootNow() ? { root: rootNow() } : {}) });
  } catch (e) {
    fail(e);
  }
}

function saveBreakpoints(list: DebugBreakpoint[]) {
  useDebugger.setState({ breakpoints: list });
  const root = rootNow();
  if (root) {
    const all = storedAll();
    if (list.length) all[root] = list;
    else delete all[root];
    writeSetting(BP_KEY, Object.keys(all).length ? all : undefined);
  }
  clearTimeout(sendTimer);
  sendTimer = setTimeout(() => void sendBreakpoints(), 60);
}

const newId = () => `bp${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

export const breakpointAt = (file: string, line: number) => useDebugger.getState().breakpoints.find((b) => b.file === file && b.line === line);

/** The gutter's click: a breakpoint on the line, or none any more. */
export function toggleBreakpoint(file: string, line: number) {
  const list = useDebugger.getState().breakpoints;
  const at = list.find((b) => b.file === file && b.line === line);
  saveBreakpoints(at ? list.filter((b) => b !== at) : [...list, { id: newId(), file, line, enabled: true }]);
  followDebugger();
}

/** Adds or changes the breakpoint on a line (a condition, a log message; empty text clears it). */
export function setBreakpoint(file: string, line: number, patch: Partial<Pick<DebugBreakpoint, "condition" | "log" | "enabled">>) {
  const list = useDebugger.getState().breakpoints;
  const at = list.find((b) => b.file === file && b.line === line);
  const base: DebugBreakpoint = at ?? { id: newId(), file, line, enabled: true };
  const next: DebugBreakpoint = { ...base, ...patch };
  if (!next.condition?.trim()) delete next.condition;
  if (!next.log?.trim()) delete next.log;
  saveBreakpoints(at ? list.map((b) => (b === at ? next : b)) : [...list, next]);
  followDebugger();
}

export function removeBreakpoint(id: string) {
  saveBreakpoints(useDebugger.getState().breakpoints.filter((b) => b.id !== id));
}

export function removeAllBreakpoints() {
  saveBreakpoints([]);
}

export function setAllEnabled(enabled: boolean) {
  saveBreakpoints(useDebugger.getState().breakpoints.map((b) => ({ ...b, enabled })));
}

/** The Code view's edits move breakpoints with their lines (a line removed takes its breakpoint). */
export function moveBreakpoints(file: string, map: (line: number) => number | undefined) {
  const list = useDebugger.getState().breakpoints;
  let changed = false;
  const next: DebugBreakpoint[] = [];
  for (const b of list) {
    if (b.file !== file) {
      next.push(b);
      continue;
    }
    const line = map(b.line);
    if (line !== b.line) changed = true;
    if (line !== undefined && !next.some((o) => o.file === file && o.line === line)) next.push(line === b.line ? b : { ...b, line });
  }
  if (changed) saveBreakpoints(next);
}

// another project: its own breakpoints
useExplorer.subscribe((s, prev) => {
  if (s.snapshot?.rootDir !== prev.snapshot?.rootDir) {
    useDebugger.setState({ breakpoints: storedFor(s.snapshot?.rootDir) });
    void sendBreakpoints();
  }
});

/* ——— running ——— */

export type StepCommand = "resume" | "pause" | "stepOver" | "stepInto" | "stepOut";

export function debugCommand(cmd: StepCommand) {
  // a server stops only when it next runs code: say so meanwhile (the page stops at once)
  const s = useDebugger.getState().status;
  if (cmd === "pause" && !s?.paused && !s?.attached) useDebugger.setState({ pausing: true });
  else if (cmd === "resume") useDebugger.setState({ pausing: false });
  void post(cmd).catch((e) => {
    useDebugger.setState({ pausing: false });
    fail(e);
  });
}

export function setPauseOnExceptions(state: DebugStatus["pauseOnExceptions"]) {
  void post("exceptions", { state }).catch(fail);
}

export function selectFrame(i: number) {
  useDebugger.setState({ frame: i });
  const f = useDebugger.getState().status?.paused?.frames[i];
  if (f?.file && f.line) {
    revealFrame(f.file, f.line);
    selectPaused(f.file, f.line);
  }
  void refreshWatches();
}

const frameId = () => {
  const s = useDebugger.getState();
  return s.status?.paused?.frames[s.frame]?.id || undefined;
};

/** The console's input: in the paused frame, else in the page; shown in the console. */
export async function evaluateInConsole(expression: string) {
  try {
    await post("evaluate", { expression, frame: frameId(), echo: true });
  } catch (e) {
    fail(e);
  }
}

export function clearConsole() {
  pending = [];
  useDebugger.setState({ console: [] });
  void post("clearConsole").catch(() => {});
}

/** An object's own properties (a value the page holds: `ref`), as an object value to show. */
export async function loadRef(value: LiveValue): Promise<LiveValue | null> {
  if (value.t !== "more" || !value.ref) return null;
  try {
    const { entries } = await post<{ entries: [string, LiveValue][] }>("properties", { ref: value.ref });
    return { t: "object", name: value.hint, entries };
  } catch {
    return null;
  }
}

/* ——— values on hover (D1) ——— */

const hoverCache = new HoverValueCache();

/**
 * A name's value in the paused frame in `file` (lib/debugHover.ts), asked once per pause; undefined
 * (nothing asked) when not paused or the file has no frame in the paused stack.
 */
export function hoverValue(file: string, expr: string): Promise<HoverAnswer> | undefined {
  const s = useDebugger.getState();
  const paused = s.status?.paused;
  const frame = frameFor(paused, s.frame, file);
  if (!paused || !frame?.id) return undefined;
  return hoverCache.get(paused, frame.id, expr, () => post<HoverAnswer>("evaluate", { expression: expr, frame: frame.id, silent: true, pure: true }));
}

/* ——— watches ——— */

export function addWatch(expr: string) {
  const e = expr.trim();
  const s = useDebugger.getState();
  if (!e || s.watches.includes(e)) return;
  const watches = [...s.watches, e];
  useDebugger.setState({ watches });
  writeSetting(WATCH_KEY, watches);
  void refreshWatches();
}

export function removeWatch(expr: string) {
  const watches = useDebugger.getState().watches.filter((w) => w !== expr);
  useDebugger.setState({ watches });
  writeSetting(WATCH_KEY, watches.length ? watches : undefined);
}

/** Watches are evaluated in the paused frame (silently: an exception doesn't pause or log). */
export async function refreshWatches() {
  const s = useDebugger.getState();
  if (!s.status?.paused || !s.watches.length) return;
  const frame = frameId();
  const out: DebuggerState["watchValues"] = {};
  await Promise.all(
    s.watches.map(async (w) => {
      try {
        const r = await post<{ value?: LiveValue; error?: string }>("evaluate", { expression: w, frame, silent: true });
        out[w] = r;
      } catch (e) {
        out[w] = { error: (e as Error).message };
      }
    }),
  );
  useDebugger.setState({ watchValues: out });
}

/* ——— keys (DevTools' and VS Code's) ——— */

if (typeof window !== "undefined") {
  window.addEventListener(
    "keydown",
    (e) => {
      const s = useDebugger.getState();
      // the page attached, or a server process (paused, or one to pause)
      if (!s.status || !(s.status.attached || s.status.paused || s.status.servers?.length) || e.metaKey || e.ctrlKey || e.altKey) return;
      const paused = !!s.status.paused;
      const cmd: StepCommand | undefined =
        e.key === "F8" ? (paused ? "resume" : "pause") : !paused ? undefined : e.key === "F10" ? "stepOver" : e.key === "F11" ? (e.shiftKey ? "stepOut" : "stepInto") : undefined;
      if (!cmd) return;
      e.preventDefault();
      debugCommand(cmd);
    },
    true,
  );
}

/* ——— display ——— */

/** `UserCard.tsx:7` */
export const shortSite = (file?: string, line?: number) => (file ? `${file.split("/").pop()}${line ? `:${line}` : ""}` : "");

/** What paused it, in words. */
export function pausedReason(p: DebugPaused, list = useDebugger.getState().breakpoints): string {
  if (p.reason === "breakpoint") {
    const b = list.find((x) => x.id === p.breakpoint);
    return b?.condition ? `Paused on a conditional breakpoint (${b.condition})` : "Paused on a breakpoint";
  }
  if (p.reason === "step") return "Paused after a step";
  if (p.reason === "exception" || p.reason === "promiseRejection") return "Paused on an exception";
  if (p.reason === "debugCommand" || p.reason === "other") return "Paused";
  return `Paused (${p.reason})`;
}

/** What paused it, and where: the page (no word) or the dev server. */
export function pausedWhere(p: DebugPaused, list?: DebugBreakpoint[]): string {
  return p.where === "server" ? `${pausedReason(p, list).replace(/^Paused/, "Server paused")}` : pausedReason(p, list);
}

/* ——— the dev server (option C) ——— */

/**
 * The script serving the project (its dev server): the running one that printed an address (`dev`
 * first), else a script named `dev`, else one whose name starts with it.
 */
export function serverScript(): { script: string; running: boolean; debug: boolean } | undefined {
  const { runs, info } = useScripts.getState();
  const names = Object.keys(info?.scripts ?? {});
  const live = Object.values(runs).filter((r) => r.summary.status === "running" && r.summary.url);
  const run = live.find((r) => r.summary.script === "dev") ?? live[0];
  if (run) return { script: run.summary.script, running: true, debug: !!run.summary.debug };
  const script = names.find((n) => n === "dev") ?? names.find((n) => /^dev\b/.test(n)) ?? names.find((n) => n === "start");
  if (!script) return undefined;
  const r = runs[script];
  return { script, running: r?.summary.status === "running", debug: r?.summary.status === "running" && !!r.summary.debug };
}

/** (Re)starts the dev server with the Node inspector on (`on` false: without it). */
export async function debugServer(on = true) {
  const s = serverScript();
  if (!s) return fail(new Error("No dev server script (dev / start) in this package.json"));
  followDebugger();
  await useScripts.getState().restart(s.script, { debug: on, reveal: false });
}

// A dev server running with the debugger (started here, or by another window): its pauses show in
// this window too, Debug tab opened or not (a request hanging on a breakpoint must say why)
useScripts.subscribe((s) => {
  if (!following && Object.values(s.runs).some((r) => r.summary.debug && r.summary.status === "running")) followDebugger();
});

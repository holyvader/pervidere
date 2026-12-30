import { NOT_JSON, appSent } from "@pervidere/schema/say";
import { spawn, execFile, type ChildProcess } from "node:child_process";
import { statSync } from "node:fs";
import { basename, isAbsolute, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import type { TerminalEvent, TerminalInfo } from "@pervidere/schema";
import type { Pty, PtyEvents, PtyOptions } from "./pty.ts";
import { userPath, which } from "./userPath.ts";
import type { HostCommand, HostEvent } from "./terminalHost.ts";

/*
 * The Terminal tab's shells: the user's own login shell in a pseudo-terminal, in the project's folder.
 * Shared by the Vite plugin and the desktop app's server (the same /api/terminal routes).
 *
 * A shell runs whatever is typed, so who may type matters: the servers answer only the app's own page
 * (loopback Host, same-origin Origin and Sec-Fetch-Site), and every change here is a POST with a JSON
 * body, which another site's page can't send without asking first (and is refused).
 *
 * A package.json script runs in one too (scripts.ts, `openSession`): its screen is the Scripts tab's.
 *
 * The shells live in this process: they outlive a page reload, and every window follows them on one
 * stream (a browser allows six connections to a server). They end with the app.
 */

/** Output kept per terminal, given to a page that (re)connects. */
const KEEP = 200_000;
/** Output is told in pieces this often: a program that floods the terminal sends a few big ones. */
const FLUSH_MS = 12;
/** …and at most this much of it at once: what scrolled past faster than anyone reads is dropped. */
const BURST = 400_000;
const MAX_TERMINALS = 20;
const MAX_INPUT = 2_000_000;

interface Session {
  info: TerminalInfo;
  pty: Pty;
  output: string;
  pending: string;
  timer?: ReturnType<typeof setTimeout>;
}
interface Shared {
  sessions: Map<string, Session>;
  listeners: Set<(e: TerminalEvent) => void>;
  nextId: number;
  host?: Host;
  cleanup?: boolean;
}
/* On globalThis, as the script runs: Vite loading this module again finds the shells it started. */
const shared: Shared = ((globalThis as { __pvTerminals?: Shared }).__pvTerminals ??= { sessions: new Map(), listeners: new Set(), nextId: 0 });
const { sessions, listeners } = shared;

const emit = (e: TerminalEvent) => {
  for (const l of listeners) l(e);
};

/** The end of `text`, `max` long at most, from a line's start (never from inside an escape sequence). */
export function tail(text: string, max: number): string {
  if (text.length <= max) return text;
  const from = text.indexOf("\n", text.length - max);
  return from < 0 ? text.slice(-max) : text.slice(from + 1);
}

/** The shell to run and how: the user's, as a login shell on macOS (what Terminal.app does: the PATH comes from its profile). */
export function shellOf(env: NodeJS.ProcessEnv = process.env, platform = process.platform): string[] {
  if (platform === "win32") return ["powershell.exe", "-NoLogo"];
  const shell = env.SHELL || (platform === "darwin" ? "/bin/zsh" : "/bin/sh");
  return platform === "darwin" ? [shell, "-l"] : [shell];
}

/** The app's environment without what only concerns the app, and a terminal's own. */
export function shellEnv(env: NodeJS.ProcessEnv, path: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) if (v !== undefined && !/^(PERVIDERE_|ELECTRON_|VITE_|NO_COLOR$|FORCE_COLOR$|NODE_ENV$|npm_|BUN_INSPECT)/.test(k)) out[k] = v;
  return { ...out, PATH: path, TERM: "xterm-256color", COLORTERM: "truecolor", TERM_PROGRAM: "Pervidere", LANG: env.LANG || "en_US.UTF-8" };
}

const size = (v: unknown, fallback: number) => (Number.isInteger(v) && (v as number) >= 2 && (v as number) <= 1000 ? (v as number) : fallback);

export async function openTerminal(o: { project: string; cwd?: string; cols?: unknown; rows?: unknown }): Promise<TerminalInfo | { error: string }> {
  const cwd = resolve(o.cwd ?? o.project);
  try {
    if (!statSync(cwd).isDirectory()) return { error: `${cwd} isn't a folder` };
  } catch {
    return { error: `There's no folder ${cwd}` };
  }
  if ([...sessions.values()].filter((s) => !s.info.script && s.info.exitCode === undefined).length >= MAX_TERMINALS) return { error: `${MAX_TERMINALS} terminals are open already: close one first` };
  const command = shellOf();
  const info: TerminalInfo = { id: `term-${++shared.nextId}`, project: resolve(o.project), cwd, shell: basename(command[0]!).replace(/\.exe$/i, ""), startedAt: Date.now() };
  const options: PtyOptions = { command, cwd, env: shellEnv(process.env, await userPath()), cols: size(o.cols, 100), rows: size(o.rows, 24) };
  try {
    await openSession(info, options);
  } catch (e) {
    return { error: `The shell didn't start: ${(e as Error).message}` };
  }
  return info;
}

/** A program in a terminal, followed on the terminals' stream and, for a script, by `on`. Fails when there's no terminal to give. */
export async function openSession(info: TerminalInfo, options: PtyOptions, on?: PtyEvents): Promise<Pty> {
  // (a shell can speak, or end, before it's known here)
  let session: Session | undefined;
  let early = "";
  let ended: { code: number | null } | undefined;
  const flush = (s: Session) => {
    clearTimeout(s.timer);
    s.timer = undefined;
    if (!s.pending) return;
    const text = tail(s.pending, BURST);
    s.pending = "";
    s.output = tail(s.output + text, KEEP);
    emit({ type: "out", id: info.id, text });
  };
  const onData = (text: string) => {
    if (!session) return void (early += text);
    session.pending += text;
    if (session.pending.length > 2 * BURST) session.pending = tail(session.pending, BURST);
    const s = session;
    s.timer ??= setTimeout(() => flush(s), FLUSH_MS);
    on?.data(text);
  };
  const onExit = (code: number | null) => {
    if (!session) return void (ended = { code });
    flush(session);
    info.exitCode = code;
    if (sessions.has(info.id)) emit({ type: "exit", terminal: info });
    on?.exit(code);
  };
  stopOnExit();
  const events: PtyEvents = { data: onData, exit: onExit, ...(on?.quiet ? { quiet: on.quiet } : {}) };
  const pty = typeof Bun === "undefined" ? await host().open(info.id, options, events) : (await import("./pty.ts")).openPty(options, events);
  session = { info, pty, output: "", pending: "" };
  sessions.set(info.id, session);
  emit({ type: "open", terminal: info });
  if (early) onData(early);
  if (ended) onExit(ended.code);
  return pty;
}

/** A session gone from the list (a script's run dismissed or started again). */
export function forgetSession(id: string) {
  if (sessions.delete(id)) emit({ type: "gone", id });
}

/** What's typed (or pasted) goes to the shell. */
export function writeTerminal(id: string, data: string): { ok: true } | { error: string } {
  const s = sessions.get(id);
  if (!s || s.info.exitCode !== undefined) return { error: "This terminal has ended" };
  s.pty.write(data);
  return { ok: true };
}

export function resizeTerminal(id: string, cols: unknown, rows: unknown): { ok: true } | { error: string } {
  const s = sessions.get(id);
  if (!s) return { error: "No such terminal" };
  if (s.info.exitCode === undefined) s.pty.resize(size(cols, 100), size(rows, 24));
  return { ok: true };
}

/** The kept output forgotten (Clear), so a page that reconnects doesn't bring it back. */
export function clearTerminal(id: string): { ok: true } {
  const s = sessions.get(id);
  if (s) s.output = "";
  return { ok: true };
}

/** What runs in the shell now (`node`, `vim`), from `ps`; nothing at its prompt. */
function runningIn(pid: number): Promise<string | undefined> {
  if (process.platform === "win32") return Promise.resolve(undefined);
  return new Promise((done) =>
    execFile("ps", ["-axo", "ppid=,comm="], { timeout: 2000 }, (err, out) => {
      if (err) return done(undefined);
      const line = String(out)
        .split("\n")
        .map((l) => /^\s*(\d+)\s+(.+?)\s*$/.exec(l))
        .find((m) => m && Number(m[1]) === pid);
      done(line ? basename(line[2]!) : undefined);
    }),
  );
}

/** Ends a terminal and forgets it. A program running in it: said instead (`busy`), unless `force`. */
export async function closeTerminal(id: string, force = false): Promise<{ ok: true } | { busy: string }> {
  const s = sessions.get(id);
  // (a script's run is stopped and dismissed as a run: scripts.ts)
  if (!s || s.info.script) return { ok: true };
  if (s.info.exitCode === undefined) {
    const busy = force ? undefined : await runningIn(s.pty.pid);
    if (busy) return { busy };
    hangUp(s.pty.pid);
  }
  sessions.delete(id);
  emit({ type: "gone", id });
  return { ok: true };
}

/** What closing a terminal window does: the shell and its programs are told to end, then made to. */
function hangUp(pid: number, graceMs = 1500) {
  if (process.platform === "win32") return void spawn("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
  const signal = (s: NodeJS.Signals) => {
    try {
      process.kill(-pid, s);
    } catch {
      /* gone */
    }
  };
  signal("SIGHUP");
  setTimeout(() => signal("SIGKILL"), graceMs).unref?.();
}

/** Every shell ended (the app quits). */
export function stopAllTerminals() {
  for (const s of sessions.values()) if (!s.info.script && s.info.exitCode === undefined) hangUp(s.pty.pid, 100);
  sessions.clear();
}
function stopOnExit() {
  if (shared.cleanup) return;
  shared.cleanup = true;
  process.on("exit", () => {
    for (const s of sessions.values()) if (s.info.exitCode === undefined) hangUp(s.pty.pid);
  });
}

/** What's there now, then every change; returns how to stop following. */
export function followTerminals(listener: (e: TerminalEvent) => void): () => void {
  listener({ type: "hello", terminals: [...sessions.values()].map((s) => ({ ...s.info, output: s.output })) });
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** `/api/terminal/<op>`: the same answers from both servers. */
export async function terminalRequest(op: string, method: string | undefined, contentType: string, readBody: () => Promise<unknown>): Promise<{ status: number; body: object }> {
  if (!["open", "input", "resize", "clear", "close"].includes(op)) return { status: 404, body: { error: "Not found" } };
  if (method !== "POST") return { status: 405, body: { error: "POST only" } };
  if (!contentType.startsWith("application/json")) return { status: 415, body: { error: NOT_JSON } };
  const b = ((await readBody().catch(() => undefined)) ?? {}) as Record<string, unknown>;
  const answer = (r: object) => ({ status: "error" in r ? 400 : 200, body: r });
  if (op === "open") {
    if (typeof b.project !== "string" || !isAbsolute(b.project)) return answer({ error: "project is required" });
    if (b.cwd !== undefined && (typeof b.cwd !== "string" || !isAbsolute(b.cwd))) return answer({ error: appSent("cwd", "a full path") });
    return answer(await openTerminal({ project: b.project, cwd: b.cwd as string | undefined, cols: b.cols, rows: b.rows }));
  }
  if (typeof b.id !== "string") return answer({ error: "id is required" });
  if (op === "input") return answer(typeof b.data === "string" && b.data.length <= MAX_INPUT ? writeTerminal(b.id, b.data) : { error: "data is required" });
  if (op === "resize") return answer(resizeTerminal(b.id, b.cols, b.rows));
  if (op === "clear") return answer(clearTerminal(b.id));
  return answer(await closeTerminal(b.id, b.force === true));
}

// ---- on Node: the shells live in a Bun process of their own (terminalHost.ts) ------------------------

interface Host {
  open: (id: string, options: PtyOptions, on: PtyEvents) => Promise<Pty>;
}

function host(): Host {
  return (shared.host ??= startHost());
}

function startHost(): Host {
  const open = new Map<string, { on: PtyEvents; started?: (pid: number) => void; failed: (e: Error) => void }>();
  let child: Promise<ChildProcess> | undefined;
  const start = async () => {
    const bun = which("bun", await userPath());
    if (!bun) throw new Error("bun isn't on your PATH");
    const c = spawn(bun, [join(import.meta.dirname, "terminalHost.ts")], { stdio: ["pipe", "pipe", "inherit"] });
    createInterface({ input: c.stdout! }).on("line", (line) => {
      const e = JSON.parse(line) as HostEvent;
      const t = open.get(e.id);
      if (!t) return;
      if (e.type === "data") t.on.data(e.text);
      else if (e.type === "quiet") t.on.quiet?.(e.keys);
      else if (e.type === "started") t.started?.(e.pid);
      else {
        open.delete(e.id);
        if (e.type === "exit") t.on.exit(e.code);
        else t.failed(new Error(e.error));
      }
    });
    const gone = () => {
      shared.host = undefined;
      for (const t of open.values()) {
        t.failed(new Error("its process ended"));
        t.on.exit(null);
      }
      open.clear();
    };
    c.on("error", gone);
    c.on("exit", gone);
    c.stdin!.on("error", () => {});
    return c;
  };
  const send = async (c: HostCommand) => void (await (child ??= start())).stdin!.write(`${JSON.stringify(c)}\n`);
  return {
    open: (id, options, on) =>
      new Promise((done, failed) => {
        open.set(id, {
          on,
          failed,
          started: (pid) => done({ pid, write: (data) => void send({ op: "write", id, data }), resize: (cols, rows) => void send({ op: "resize", id, cols, rows }) }),
        });
        send({ op: "open", id, options }).catch((e: Error) => {
          shared.host = undefined;
          open.delete(id);
          failed(e);
        });
      }),
  };
}

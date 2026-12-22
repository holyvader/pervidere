import { execFile, execFileSync, spawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { INSTALL_SCRIPT, type PackageManager, type RunEvent, type RunSummary, type ScriptsInfo } from "@pervidere/schema";

export type { PackageManager, RunEvent, RunSummary, ScriptsInfo };

/*
 * package.json scripts: listing them and running them, for the viewer's Scripts console. Shared by
 * the Vite plugin and the desktop app's server (both expose the same /api/scripts routes).
 *
 * Only a script the package.json names can be run, by name, through the folder's package manager
 * (found from its lockfile) — never a command line from the page, never through a shell of ours.
 * One more is always listed first: `INSTALL_SCRIPT`, the folder's dependencies installed (`<pm> install`).
 * The child gets the user's login-shell PATH: an app started from the Finder has a bare one, and
 * scripts call `bun`, `node`, `vite`… Runs live in this process, so their output survives a page
 * reload; when the process exits, they are stopped.
 */

const LOCKFILES: [string, PackageManager][] = [
  ["bun.lock", "bun"],
  ["bun.lockb", "bun"],
  ["pnpm-lock.yaml", "pnpm"],
  ["yarn.lock", "yarn"],
  ["package-lock.json", "npm"],
];
/** Output kept per run: past it, the oldest pieces go (a dev server can run for days). */
const LOG_LIMIT = 1_000_000;

/** The package manager a folder uses: its lockfile, or a parent's (a workspace), else `packageManager`, else npm. */
export function managerOf(dir: string, pkg: { packageManager?: string }): PackageManager {
  for (let at = dir; ; at = dirname(at)) {
    for (const [file, pm] of LOCKFILES) if (existsSync(join(at, file))) return pm;
    if (dirname(at) === at) break;
  }
  const declared = pkg.packageManager?.split("@")[0];
  return declared === "bun" || declared === "pnpm" || declared === "yarn" ? declared : "npm";
}

/** The scripts of the package.json in `dir`; an error when there is none. */
export function listScripts(dir: string): ScriptsInfo | { error: string } {
  const at = resolve(dir);
  const file = join(at, "package.json");
  try {
    if (!statSync(at).isDirectory() || !existsSync(file)) return { error: `No package.json in ${at}` };
    const pkg = JSON.parse(readFileSync(file, "utf8")) as { name?: unknown; version?: unknown; scripts?: Record<string, unknown>; packageManager?: string };
    const manager = managerOf(at, pkg as { packageManager?: string });
    const own = Object.entries(pkg.scripts ?? {}).filter((e): e is [string, string] => typeof e[1] === "string" && e[0] !== INSTALL_SCRIPT);
    const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
    const [name, version] = [text(pkg.name), text(pkg.version)];
    return { dir: at, ...(name ? { name } : {}), ...(version ? { version } : {}), manager, scripts: Object.fromEntries([[INSTALL_SCRIPT, `${manager} install`], ...own]) };
  } catch (e) {
    return { error: `Couldn't read ${file}: ${(e as Error).message}` };
  }
}

// ---- the user's PATH -----------------------------------------------------------------------------

let shellPath: Promise<string> | undefined;

/** The login shell's PATH (macOS / Linux; once, 5 s at most), with the usual tool folders after it. */
export function userPath(): Promise<string> {
  shellPath ??= new Promise((done) => {
    const home = homedir();
    const usual = [join(home, ".bun/bin"), join(home, ".volta/bin"), join(home, ".local/bin"), "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"];
    const withUsual = (path: string) => [...new Set([...path.split(delimiter).filter(Boolean), ...(process.platform === "win32" ? [] : usual)])].join(delimiter);
    if (process.platform === "win32") return done(withUsual(process.env.PATH ?? ""));
    const shell = process.env.SHELL || (process.platform === "darwin" ? "/bin/zsh" : "/bin/sh");
    const mark = "__PERVIDERE_PATH__";
    execFile(shell, ["-ilc", `printf '${mark}%s${mark}' "$PATH"`], { timeout: 5000, env: process.env }, (err, stdout) => {
      const found = !err ? String(stdout).split(mark)[1] : undefined;
      done(withUsual(found || process.env.PATH || ""));
    });
  });
  return shellPath;
}

/** Where `exe` is on `path`, or null. */
export function which(exe: string, path: string): string | null {
  const names = process.platform === "win32" ? [`${exe}.cmd`, `${exe}.exe`, exe] : [exe];
  for (const dir of path.split(delimiter)) for (const name of names) if (dir && existsSync(join(dir, name))) return join(dir, name);
  return null;
}

// ---- runs --------------------------------------------------------------------------------------

interface Run {
  summary: RunSummary;
  child: ChildProcess;
  /** Stop asked for it: its end is "stopped", not "failed". */
  stopping?: boolean;
  /** Output pieces, the first one being number `first`. */
  pieces: { text: string; stream: "stdout" | "stderr" }[];
  first: number;
  size: number;
  listeners: Set<(e: RunEvent) => void>;
}

/*
 * The runs live on globalThis, not in this module: a host that loads this module again (Vite
 * restarting its dev server when its config or a file it imports changes) finds the runs it started
 * still there, instead of forgetting processes that keep running.
 */
interface Shared {
  runs: Map<string, Run>;
  /** Runs being started, by folder + script: a second request at the same time gets the same run. */
  starting: Map<string, Promise<RunSummary | { error: string }>>;
  nextId: number;
  /** Stopping everything on exit is set up (once per process). */
  cleanup: boolean;
}
const shared: Shared = ((globalThis as { __pvScriptRuns?: Shared }).__pvScriptRuns ??= { runs: new Map(), starting: new Map(), nextId: 0, cleanup: false });
const runs = shared.runs;
const starting = shared.starting;

// eslint-disable-next-line no-control-regex -- terminal colour codes
export const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007]*\u0007/g;
/** A local address in output: `http://localhost:5173/…`, without trailing punctuation (`…:3000.`, `…:3000,`). */
export const LOCAL_URL = /https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)(?::\d+)?(?:\/[^\s'"<>)]*[^\s'"<>).,;:!?])?\/?/;

/** What Debug adds to NODE_OPTIONS (port 0: each process picks a free one, and prints it). */
const INSPECT = "--inspect=127.0.0.1:0";
/** Node's line for each process started with the inspector on. */
export const INSPECTOR = /Debugger listening on (ws:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\d+\/[\w-]+)/;
/** Node's other lines about the inspector (whole lines). */
const INSPECTOR_NOISE = /^(?:Debugger listening on ws:\/\/\S+|Debugger attached\.|Debugger ending on ws:\/\/\S+|For help, see: https:\/\/nodejs\.org\/\S*|Waiting for the debugger to disconnect\.\.\.)\r?\n/gm;

/** The debugger's hooks (debugger/index.ts): told of each inspector a Debug run's processes open. */
export interface InspectorOptions {
  /** Test debug runs (A2): breakpoints bound before the process's code runs. */
  holdOnLoad?: boolean;
  /** bun's inspector (F3, experimental): WebKit's dialect, through debugger/webkitAdapter.ts. */
  webkit?: boolean;
}
type InspectorHooks = { add: (url: string, dir: string, opts?: InspectorOptions) => void; remove: (url: string) => void };
export function onInspector(add: InspectorHooks["add"], remove: InspectorHooks["remove"]) {
  (globalThis as { __pvInspectorHooks?: InspectorHooks }).__pvInspectorHooks = { add, remove };
}
export const inspectorHooks = () => (globalThis as { __pvInspectorHooks?: InspectorHooks }).__pvInspectorHooks;

/** Node's line once the program is done while a debugger is attached: it holds until we detach (A1). */
export const INSPECTOR_ENDING = /^Waiting for the debugger to disconnect\.\.\.\r?$/m;

/**
 * Reads a Debug run's output for Node's inspector lines (scripts and test runs alike): each new
 * `Debugger listening on ws://…` address goes to `onUrl` (at most 64), "Waiting for the debugger to
 * disconnect..." calls `onEnding` (A1: the process is done, the debugger must let go or it hangs).
 * Returns a filter for each chunk: the text with Node's inspector notes taken out (a line can come in
 * two chunks: the partial one is kept for the next).
 */
/** bun's inspector banner (F3): its `ws://` line under `Listening:`, and the banner's other lines. */
export const BUN_INSPECTOR = /^\s+(ws:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\d+\/[\w-]+)\s*$/;
const BUN_NOISE = /^(?:-{5,} Bun Inspector -{5,}|Listening:|\s+ws:\/\/\S+|Inspect in browser:|\s+https:\/\/debug\.bun\.sh\/\S*)\r?\n/gm;
export function inspectorScan(onUrl: (url: string) => void, onEnding: () => void, opts: { bun?: boolean } = {}): (text: string) => string {
  let partial = "";
  const seen = new Set<string>();
  let ended = false;
  return (text) => {
    const lines = (partial + text).split(/\r?\n/);
    partial = lines.pop()!.slice(-500);
    for (const line of lines) {
      if (!ended && INSPECTOR_ENDING.test(line)) {
        ended = true;
        onEnding();
        continue;
      }
      const ws = INSPECTOR.exec(line)?.[1] ?? (opts.bun ? BUN_INSPECTOR.exec(line)?.[1] : undefined);
      if (!ws || seen.has(ws) || seen.size >= 64) continue;
      seen.add(ws);
      onUrl(ws);
    }
    const t = text.replace(INSPECTOR_NOISE, "");
    return opts.bun ? t.replace(BUN_NOISE, "") : t;
  };
}

/** All runs, newest first (those of `dir` only, when given). */
export function listRuns(dir?: string): RunSummary[] {
  const at = dir === undefined ? undefined : resolve(dir);
  return [...runs.values()]
    .map((r) => r.summary)
    .filter((s) => at === undefined || s.dir === at)
    .sort((a, b) => b.startedAt - a.startedAt);
}

/**
 * Runs `script` of the package.json in `dir` with its package manager. Already running: that run.
 * A finished run of the same script is replaced.
 */
export function runScript(dir: string, script: string, opts: { debug?: boolean } = {}): Promise<RunSummary | { error: string }> {
  const key = `${resolve(dir)}\n${script}`;
  const pending = starting.get(key);
  if (pending) return pending;
  const started = startRun(dir, script, !!opts.debug).finally(() => starting.delete(key));
  starting.set(key, started);
  return started;
}

async function startRun(dir: string, script: string, debug: boolean): Promise<RunSummary | { error: string }> {
  const info = listScripts(dir);
  if ("error" in info) return info;
  if (!Object.hasOwn(info.scripts, script)) return { error: `No script "${script}" in ${join(info.dir, "package.json")}` };
  const same = [...runs.values()].find((r) => r.summary.dir === info.dir && r.summary.script === script);
  if (same?.summary.status === "running") return same.summary;
  if (same) runs.delete(same.summary.id);

  stopAllOnExit();
  const path = await userPath();
  const bin = which(info.manager, path);
  if (!bin) return { error: `${info.manager} isn't installed (or not on your PATH): it runs this folder's scripts` };
  // Windows: npm / pnpm / yarn are .cmd files, which only start through cmd.exe (Node refuses them
  // otherwise); the script's name then mustn't carry anything cmd.exe would read as syntax
  const viaCmd = process.platform === "win32" && /\.(cmd|bat)$/i.test(bin);
  if (viaCmd && /["%^&|<>!\r\n]/.test(script)) return { error: `"${script}" can't be run on Windows from here (its name has characters cmd.exe treats as commands)` };
  // the built-in install: `<pm> install`; a package.json script: `<pm> run <name>`
  const pmArgs = script === INSTALL_SCRIPT ? ["install"] : ["run", script];
  const [cmd, args] = viaCmd ? ["cmd.exe", ["/d", "/s", "/c", script === INSTALL_SCRIPT ? `""${bin}" install"` : `""${bin}" run "${script}""`]] : [bin, pmArgs];
  // as in a terminal: many tools look at it (isTTY: a server's UI only for a person, prompts, watch modes)
  const tty = viaCmd ? null : inTerminal(cmd, args, path);
  const child = spawn(tty?.[0] ?? cmd, tty?.[1] ?? args, {
    windowsVerbatimArguments: viaCmd,
    cwd: info.dir,
    // its own process group (not on Windows): stopping it stops what it started (vite, tsc…)
    detached: process.platform !== "win32",
    windowsHide: true,
    // stdin open (never written, never ended) as in a terminal: a closed one reads as end of input,
    // and servers on stdio (MCP) take that as "the client left" and quit at once. In a terminal,
    // the pipe feeding `script` does that (see inTerminal).
    stdio: [tty ? "ignore" : "pipe", "pipe", "pipe"],
    env: {
      ...process.env,
      PATH: path,
      NO_COLOR: "1",
      FORCE_COLOR: "0",
      CI: process.env.CI ?? "",
      ...(tty ? { TERM: "dumb", COLUMNS: String(COLS), LINES: String(ROWS) } : {}),
      // Debug: every Node process it starts listens for a debugger, each on a free loopback port
      ...(debug ? { NODE_OPTIONS: `${(process.env.NODE_OPTIONS ?? "").replace(/--inspect(?:-brk|-wait)?(?:=\S*)?/g, "").trim()} ${INSPECT}`.trim() } : {}),
    },
  });
  const summary: RunSummary = {
    id: `run-${++shared.nextId}`,
    dir: info.dir,
    script,
    command: info.scripts[script]!,
    status: "running",
    exitCode: null,
    startedAt: Date.now(),
    endedAt: null,
    url: null,
    ...(debug ? { debug: true as const } : {}),
  };
  const run: Run = { summary, child, pieces: [], first: 0, size: 0, listeners: new Set() };
  runs.set(summary.id, run);

  const emit = (e: RunEvent) => {
    for (const l of run.listeners) l(e);
  };
  let reported: string | undefined;
  let carriage = false;
  // Debug: each inspector the run's processes open is attached; at a process's end it's let go (A1)
  const scan = debug
    ? inspectorScan(
        (ws) => {
          (summary.inspectors ??= []).push(ws);
          inspectorHooks()?.add(ws, summary.dir);
        },
        () => {
          for (const ws of summary.inspectors ?? []) inspectorHooks()?.remove(ws);
        },
      )
    : undefined;
  const add = (stream: "stdout" | "stderr") => (data: Buffer) => {
    let text = data.toString("utf8").replace(ANSI, "");
    // Node's notes about the inspector are the debugger's business, not the script's output
    if (scan) text = scan(text);
    if (tty) {
      // a terminal's line ends (\r\n), and a line redrawn in place (\r: spinners, progress) kept as its last state
      if (carriage && text && !text.startsWith("\n")) text = `\n${text}`;
      carriage = text.endsWith("\r");
      // eslint-disable-next-line no-control-regex -- a terminal's BEL / backspace, on purpose
      text = text.replace(/\r+$/, "").replace(/\r\n/g, "\n").replace(/[^\n]*\r(?=[^\n])/g, "").replace(/\^D\x08\x08|[\x07\x08]/g, "");
    }
    if (!text) return;
    for (const m of text.matchAll(new RegExp(LOCAL_URL.source, "g"))) {
      const u = m[0].replace("0.0.0.0", "localhost");
      summary.url ??= u;
      const origin = (() => {
        try {
          return new URL(u).origin;
        } catch {
          return u;
        }
      })();
      const urls = (summary.urls ??= []);
      if (urls.length < 8 && !urls.some((x) => x.startsWith(origin))) urls.push(u);
    }
    reported ??= KILLED_BY.exec(text)?.[1]?.toUpperCase();
    run.pieces.push({ text, stream });
    run.size += text.length;
    while (run.size > LOG_LIMIT && run.pieces.length > 1) {
      run.size -= run.pieces.shift()!.text.length;
      run.first++;
    }
    emit({ type: "out", seq: run.first + run.pieces.length - 1, text, stream });
  };
  child.stdout?.on("data", add("stdout"));
  child.stderr?.on("data", add("stderr"));
  const end = (code: number | null, error?: string, signal?: string) => {
    if (summary.status !== "running") return;
    if (error) add("stderr")(Buffer.from(`${error}\n`));
    // killed (its own signal, or one its wrapper reported while exiting 0): not "done"
    const killed = signal ?? reported;
    summary.status = run.stopping ? "stopped" : code === 0 && !killed ? "exited" : "failed";
    summary.exitCode = code;
    if (killed) summary.signal = killed;
    summary.endedAt = Date.now();
    for (const ws of summary.inspectors ?? []) inspectorHooks()?.remove(ws);
    emit({ type: "exit", run: summary });
  };
  child.on("error", (e) => end(null, e.message));
  // what the terminal wrapper leaves (the pipe's writer) goes as soon as the shell ends
  if (tty)
    child.on("exit", () => {
      try {
        if (child.pid) process.kill(-child.pid, "SIGKILL");
      } catch {
        /* none left */
      }
    });
  child.on("close", (code, signal) => end(code, undefined, signal ?? undefined));
  return summary;
}

/** The terminal scripts run in: wide enough for a dev server's banner and tables. */
const COLS = 120;
const ROWS = 40;

/**
 * A command run in a pseudo-terminal (macOS / Linux, through the system's `script`), so it sees a
 * terminal as it would in the user's: `process.stdin.isTTY` true (some servers start their UI only
 * then: with a pipe they take the caller for an MCP client), prompts, colours off by env, watch modes.
 * `script` needs a stdin it can read that never ends: a pipe from a `sleep` (macOS refuses sockets
 * and FIFOs; `/dev/null` would hand the program an end of input). The pipeline runs in the
 * background and the shell waits for `script` alone, whose status is the program's (once the program
 * ends, its shell ends the sleep: `script` would otherwise wait for that end of input). Null (plain
 * pipes then) on Windows or without `script`.
 */
function inTerminal(bin: string, args: string[], path: string): [string, string[]] | null {
  if (process.platform === "win32" || process.env.PERVIDERE_SCRIPTS_NO_TTY) return null;
  const script = which("script", path) ?? (existsSync("/usr/bin/script") ? "/usr/bin/script" : null);
  if (!script) return null;
  const q = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;
  // the program, then (macOS' `script` waits for its stdin to end, not for the program) the sleep
  // feeding it ended, so `script` ends too; the program's status is the run's
  const inner = `stty cols ${COLS} rows ${ROWS} 2>/dev/null; ${[bin, ...args].map(q).join(" ")}; s=$?; pkill -g "$PERVIDERE_PGID" -x sleep 2>/dev/null; exit $s`;
  const run = process.platform === "darwin" ? `${q(script)} -q /dev/null /bin/sh -c ${q(inner)}` : `${q(script)} -qfec ${q(inner)} /dev/null`;
  // the sleep keeps nothing of ours open (its stderr away): the run's output ends with the program.
  // `$$` is the run's process group (it starts detached): the program, in the terminal's own session, is told it
  return ["/bin/sh", ["-c", `PERVIDERE_PGID=$$; export PERVIDERE_PGID; sleep 2147483647 2>/dev/null | ${run} & wait $!`]];
}

/**
 * A script killed by a signal, as runners print it: bun's `script "dev" was terminated by signal
 * SIGTERM`, npm's `… failed … signal SIGTERM`, pnpm / execa's `Command was killed with SIGTERM`.
 */
export const KILLED_BY = /(?:terminated by signal|killed with|signal:?)\s+(SIG[A-Z]+)/i;

/** Forgets a finished run (its chip and output go): a running one is refused (stop it first). */
export function dismissRun(id: string): { ok: true } | { error: string } {
  const run = runs.get(id);
  if (!run) return { ok: true }; // already gone: nothing to do
  if (run.summary.status === "running") return { error: "It's still running: stop it first" };
  for (const l of run.listeners) l({ type: "exit", run: run.summary });
  run.listeners.clear();
  runs.delete(id);
  return { ok: true };
}

/** Stops a run: its whole process group, gently, then for good after 3 s. */
export function stopRun(id: string): RunSummary | { error: string } {
  const run = runs.get(id);
  if (!run) return { error: "No such run" };
  if (run.summary.status === "running") {
    run.stopping = true;
    kill(run.child);
  }
  return run.summary;
}

export function kill(child: ChildProcess, graceMs = 3000) {
  const pid = child.pid;
  if (!pid) return;
  if (process.platform === "win32") {
    spawn("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
    return;
  }
  // the whole tree, not only the group: a terminal (`script`) puts the program in a session of its own
  const tree = descendants(pid);
  const signal = (s: NodeJS.Signals) => {
    try {
      process.kill(-pid, s);
    } catch {
      try {
        child.kill(s);
      } catch {
        /* gone already */
      }
    }
    for (const p of tree) {
      try {
        process.kill(p, s);
      } catch {
        /* gone */
      }
    }
  };
  signal("SIGTERM");
  // the whole group, for good, after the grace: a wrapper (bun / npm) gone first can leave a child behind
  const hard = () => signal("SIGKILL");
  if (graceMs <= 0) hard();
  else setTimeout(hard, graceMs).unref?.();
}

/** Every process under `pid` (children, theirs…), from `ps`. */
function descendants(pid: number): number[] {
  let out = "";
  try {
    out = execFileSync("ps", ["-axo", "pid=,ppid="], { encoding: "utf8", timeout: 3000 });
  } catch {
    return [];
  }
  const kids = new Map<number, number[]>();
  for (const line of out.split("\n")) {
    const [p, pp] = line.trim().split(/\s+/).map(Number);
    if (!p || !pp) continue;
    const list = kids.get(pp);
    if (list) list.push(p);
    else kids.set(pp, [p]);
  }
  const all: number[] = [];
  const walk = (p: number) => {
    for (const k of kids.get(p) ?? []) {
      all.push(k);
      walk(k);
    }
  };
  walk(pid);
  return all;
}

/**
 * A run's output from piece `from` on (what's still kept), then each new piece and its end, to
 * `listener`; returns how to stop listening. A finished run: its output and end, at once.
 */
export function followRun(id: string, from: number, listener: (e: RunEvent) => void): (() => void) | null {
  const run = runs.get(id);
  if (!run) return null;
  run.pieces.forEach((p, i) => {
    const seq = run.first + i;
    if (seq >= from) listener({ type: "out", seq, ...p });
  });
  if (run.summary.status !== "running") {
    listener({ type: "exit", run: run.summary });
    return () => {};
  }
  run.listeners.add(listener);
  return () => run.listeners.delete(listener);
}

/**
 * Stops every run (the app quitting): asks each to stop, waits up to `graceMs` for them to end, then
 * kills what's left. Resolves once done (the caller exits right after).
 */
export async function stopAllRuns(graceMs = 150): Promise<void> {
  const live = [...runs.values()].filter((r) => r.summary.status === "running");
  for (const r of live) {
    r.stopping = true;
    kill(r.child, graceMs);
  }
  const deadline = Date.now() + graceMs;
  while (Date.now() < deadline && live.some((r) => r.summary.status === "running")) await new Promise((ok) => setTimeout(ok, 20));
  for (const r of live) if (r.child.pid) kill(r.child, 0);
}

/** Other runs that stop with this process (test runs, A13): each called with the grace, at once on exit. */
const stoppers = ((globalThis as { __pvStopAll?: Set<(graceMs: number) => Promise<void>> }).__pvStopAll ??= new Set());
export function onStopAll(fn: (graceMs: number) => Promise<void>) {
  stoppers.add(fn);
}

// What runs here stops with this process (the dev server stopping, the app quitting): set up with
// the first run, so a host that never runs a script keeps its own signal handling untouched.
export function stopAllOnExit() {
  if (shared.cleanup) return;
  shared.cleanup = true;
  // exiting: no time to wait, everything goes now
  process.on("exit", () => {
    for (const r of runs.values()) if (r.summary.status === "running") kill(r.child, 0);
    for (const f of stoppers) void f(0);
  });
  for (const [s, code] of [["SIGINT", 130], ["SIGTERM", 143], ["SIGHUP", 129]] as const)
    process.once(s, () => void Promise.all([stopAllRuns(), ...[...stoppers].map((f) => f(150))]).then(() => process.exit(code)));
}

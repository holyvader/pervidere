import { isE2eRunner, type TestRunSummary, type TestsInfo, type TestsWatchEvent } from "@pervidere/schema/tests";
import type { TestsWatchSetting } from "./settings.ts";

/*
 * Watch mode (spec test-watch F2): per project, a save of a test file or of a source file with linked
 * tests re-runs those tests through POST /api/tests/run-changed (`trigger: "watch"`). The server's
 * GET /api/tests/watch stream batches the changes (quiet 400 ms, at most 3 s); this controller decides:
 *   - a watch run in progress → stopped, then one run of its files and the new ones (cancel-and-restart);
 *   - the user's run in progress (or one starting) → a queue of one (a set of files, merged), run after it;
 *   - a debug run → watch is paused: changes are dropped and counted, nothing queued;
 *   - nothing linked → no request (no 4xx), a note; over MAX_SCOPE files → a note;
 *   - a loop guard: a 4th run in a row triggered only by files changed during / right after a watch run
 *     (and not saved in the app) pauses watch ("tests are changing files").
 * `createWatch` is pure over its deps (test/testsWatch.test.ts); `startTestsWatch` wires it to the app.
 */

export type WatchState = "idle" | "queued" | "running" | "paused" | "error";
/** What the UI shows (useTests.watch). */
export interface WatchView {
  on: boolean;
  coverage: boolean;
  state: WatchState;
  /** Why it's paused: a debug run, or tests writing files (the loop guard). */
  paused?: "debug" | "loop";
  /** The last batch of changed files that counted. */
  last?: string[];
  /** Changes dropped during a debug run (shown until the next watch run). */
  skipped?: number;
  /** "No linked tests for utils.ts", "Too many changes: Run all", "Watch paused: tests are changing files". */
  note?: string;
  /** The project has a package that can run (the toggle is off otherwise: "Install the runner first"). */
  ready: boolean;
}
export const WATCH_OFF: WatchView = { on: false, coverage: false, state: "idle", ready: false };

/** What a start came to (lib/tests.ts startWatchRun). */
export type WatchStart = { run: TestRunSummary } | { noLinked: true } | { busy: true } | { provider: true } | { error: string };

export interface WatchDeps {
  /** The store now. */
  now(): { info?: TestsInfo; run?: TestRunSummary; starting: boolean };
  start(files: string[], mode: "run" | "coverage"): Promise<WatchStart>;
  stop(id: string): Promise<void> | void;
  /** Opens the change stream; `ended` once when it closes or fails (never after the returned stop). */
  open(root: string, onEvent: (e: TestsWatchEvent) => void, ended: () => void): () => void;
  publish(v: WatchView): void;
  load(root: string): TestsWatchSetting;
  save(root: string, v: TestsWatchSetting): void;
  /** The file was saved in the app's editor a moment ago (a user's save, never a loop). */
  savedByUser(file: string): boolean;
  clock?: { now(): number; setTimeout(fn: () => void, ms: number): unknown; clearTimeout(t: unknown): void };
}

export const MAX_WATCH_FILES = 200;
/** Runs in a row triggered only by files changed during a watch run before watch pauses. */
export const LOOP_LIMIT = 3;
/** A change this soon after a watch run ended still counts as written by it (the stream's quiet time + slack). */
export const LOOP_GRACE_MS = 2000;
export const RETRY_MIN_MS = 1000;
export const RETRY_MAX_MS = 10_000;

const base = (f: string) => f.split("/").pop() ?? f;

/**
 * The tests a batch of changed files runs (pure): changed test files of a package that can run, and the
 * tests linked to changed sources; e2e and not-installed packages are left out. `coverable`: every one
 * of them can run with coverage.
 */
export function watchTargets(info: TestsInfo | undefined, files: readonly string[]): { tests: string[]; unlinked: string[]; coverable: boolean } {
  if (!info) return { tests: [], unlinked: [...files], coverable: false };
  const runnable = new Map(info.packages.filter((p) => p.state === "ready" && p.can.run && !isE2eRunner(p.runner)).map((p) => [p.dir, p]));
  const known = new Map(info.files.filter((f) => !f.e2e && runnable.has(f.package)).map((f) => [f.file, f]));
  const tests: string[] = [];
  const unlinked: string[] = [];
  for (const f of files) {
    if (known.has(f)) {
      if (!tests.includes(f)) tests.push(f);
      continue;
    }
    if (info.files.some((x) => x.file === f)) continue; // a test file of a package that can't run
    const linked = (info.links[f] ?? []).map((l) => l.test).filter((t) => known.has(t));
    if (!linked.length) unlinked.push(f);
    for (const t of linked) if (!tests.includes(t)) tests.push(t);
  }
  const coverable = tests.length > 0 && tests.every((t) => runnable.get(known.get(t)!.package)?.can.coverage);
  return { tests, unlinked, coverable };
}

/** The project has a package watch can run. */
export const watchReady = (info: TestsInfo | undefined) => !!info?.packages.some((p) => p.state === "ready" && p.can.run && !isE2eRunner(p.runner));

/** Why the Watch toggle can't be turned on: no package can run here (3.6). */
export const watchWhy = (ready: boolean, loaded: boolean) => (!loaded ? "Looking for tests…" : ready ? undefined : "Install the runner first");

/** The state line ("Watching · 3 files changed · queued"); empty when off. */
export function watchLine(v: WatchView | undefined): string {
  if (!v?.on) return "";
  if (v.state === "error") return "Watch disconnected · retrying";
  if (v.paused === "loop") return "Watch paused: tests are changing files";
  if (v.paused === "debug") return `Watch paused (debug)${v.skipped ? ` · skipped ${v.skipped} ${v.skipped === 1 ? "change" : "changes"}` : ""}`;
  const n = v.last?.length ?? 0;
  const changed = n ? ` · ${n} ${n === 1 ? "file" : "files"} changed` : "";
  if (v.state === "queued") return `Watching${changed} · queued`;
  if (v.state === "running") return `Watching${changed} · running`;
  const skipped = v.skipped ? ` · skipped ${v.skipped} ${v.skipped === 1 ? "change" : "changes"} while debugging` : "";
  return `Watching${v.note ? ` · ${v.note}` : ""}${skipped}`;
}

export interface WatchController {
  setRoot(root: string | undefined): void;
  setOn(on: boolean): void;
  setCoverage(on: boolean): void;
  /** A batch from the stream. */
  onChanged(files: readonly string[]): void;
  /** The store changed (a run ended, the tests were read again): run what waits, open / close the stream. */
  kick(): void;
  /** Reconnects now (the menu's Retry). */
  retry(): void;
  /** Leaves the loop guard's pause. */
  resume(): void;
  view(): WatchView;
  dispose(): void;
}

export function createWatch(deps: WatchDeps): WatchController {
  const clock = deps.clock ?? { now: () => Date.now(), setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms), clearTimeout: (t: unknown) => clearTimeout(t as ReturnType<typeof setTimeout>) };
  let root: string | undefined;
  let on = false;
  let coverage = false;
  let state: WatchState = "idle";
  let paused: WatchView["paused"];
  let last: string[] | undefined;
  let skipped = 0;
  let note: string | undefined;
  let stopStream: (() => void) | undefined;
  let retryTimer: unknown;
  let backoff = RETRY_MIN_MS;
  let streamDown = false;
  /** The queue of one: files waiting for the user's run to end. */
  const pending = new Set<string>();
  /** The files of the run after the watch run being stopped (cancel-and-restart). */
  let restart: Set<string> | undefined;
  /** Runs this controller started → the changed files that started them. */
  const watchRuns = new Map<string, string[]>();
  let stopping: string | undefined;
  let launching = false;
  let loops = 0;
  let lastWatchEnd = -Infinity;
  let endedSeen: string | undefined;
  let gen = 0;

  const view = (): WatchView => ({
    on,
    coverage,
    state: streamDown && on ? "error" : state,
    ready: watchReady(deps.now().info),
    ...(paused ? { paused } : {}),
    ...(last ? { last } : {}),
    ...(skipped ? { skipped } : {}),
    ...(note ? { note } : {}),
  });
  const publish = () => deps.publish(view());

  const close = () => {
    stopStream?.();
    stopStream = undefined;
    clock.clearTimeout(retryTimer);
    retryTimer = undefined;
  };
  const connect = () => {
    if (!root || !on || !watchReady(deps.now().info)) {
      if (stopStream || retryTimer) close();
      return;
    }
    if (stopStream || retryTimer) return;
    const mine = ++gen;
    let ended = false;
    stopStream = deps.open(
      root,
      (e) => {
        if (mine !== gen) return;
        if (e.type === "watching") {
          backoff = RETRY_MIN_MS;
          if (streamDown) {
            streamDown = false;
            publish();
          }
        } else if (e.type === "changed") onChanged(e.files);
      },
      () => {
        if (mine !== gen || ended) return;
        ended = true;
        stopStream = undefined;
        if (!on) return;
        // 2.9: the server went away: state error, reconnect with backoff 1 s → 10 s
        streamDown = true;
        publish();
        retryTimer = clock.setTimeout(() => {
          retryTimer = undefined;
          connect();
        }, backoff);
        backoff = Math.min(backoff * 2, RETRY_MAX_MS);
      },
    );
  };
  const reset = () => {
    pending.clear();
    restart = undefined;
    stopping = undefined;
    state = "idle";
    paused = undefined;
    note = undefined;
    skipped = 0;
    loops = 0;
    streamDown = false;
    backoff = RETRY_MIN_MS;
  };

  const debugRunning = (run: TestRunSummary | undefined) => run?.status === "running" && run.mode === "debug";

  async function launch(files: string[], plain = false): Promise<void> {
    launching = true;
    state = "running";
    publish();
    const t = watchTargets(deps.now().info, files);
    const mode = coverage && t.coverable && !plain ? "coverage" : "run";
    const myRoot = root;
    const r = await deps.start(files, mode);
    launching = false;
    if (myRoot !== root || !on) return kick();
    if ("run" in r) {
      watchRuns.set(r.run.id, files);
      // (a few are enough: only the running one matters)
      if (watchRuns.size > 10) watchRuns.delete(watchRuns.keys().next().value!);
      skipped = 0;
      if (r.run.status !== "running") state = "idle";
      publish();
      return;
    }
    // 2.5 / F2.5: no coverage provider: the callout says so (startWatchRun), this run runs plain; the toggle stays
    if ("provider" in r) return mode === "coverage" ? launch(files, true) : (state = "idle", publish());
    if ("busy" in r) {
      for (const f of files) pending.add(f);
      state = "queued";
      publish();
      return;
    }
    note = "noLinked" in r ? `No linked tests for ${files.map(base).join(", ")}` : r.error;
    state = "idle";
    publish();
    kick();
  }

  function onChanged(input: readonly string[]) {
    if (!on || !root || paused === "loop") return;
    const files = [...new Set(input.filter((f) => f && f !== "*"))];
    if (!files.length) return;
    const s = deps.now();
    // 2.5: a debug session: dropped and counted, never queued, never a cancel
    if (debugRunning(s.run)) {
      skipped += files.length;
      paused = "debug";
      state = "paused";
      pending.clear();
      restart = undefined;
      return publish();
    }
    if (files.length > MAX_WATCH_FILES) {
      note = "Too many changes: Run all";
      last = files;
      return publish();
    }
    const t = watchTargets(s.info, files);
    if (!t.tests.length) {
      // 2.6: nothing runs, no request (so no 4xx), no toast
      note = `No linked tests for ${t.unlinked.map(base).join(", ") || files.map(base).join(", ")}`;
      last = files;
      return publish();
    }
    // the loop guard: changes no user saved, while a watch run ran or right after one
    const watchActive = s.run?.status === "running" && watchRuns.has(s.run.id);
    const suspect = files.every((f) => !deps.savedByUser(f)) && (watchActive || launching || clock.now() - lastWatchEnd < LOOP_GRACE_MS);
    loops = suspect ? loops + 1 : 0;
    if (loops > LOOP_LIMIT) {
      paused = "loop";
      state = "paused";
      note = "Watch paused: tests are changing files";
      pending.clear();
      restart = undefined;
      return publish();
    }
    last = files;
    note = undefined;
    // 2.3: a watch run in progress: stopped, then its files and the new ones
    if (watchActive) {
      const id = s.run!.id;
      restart = new Set([...(restart ?? watchRuns.get(id) ?? []), ...files]);
      state = "running";
      publish();
      if (stopping !== id) {
        stopping = id;
        void deps.stop(id);
      }
      return;
    }
    // 2.4: the user's run (or one starting, or ours being started): the queue of one
    if (s.run?.status === "running" || s.starting || launching) {
      for (const f of files) pending.add(f);
      state = "queued";
      return publish();
    }
    void launch(files);
  }

  function kick() {
    if (!on) return;
    connect();
    const s = deps.now();
    if (s.run && s.run.status !== "running" && watchRuns.has(s.run.id) && endedSeen !== s.run.id) {
      endedSeen = s.run.id;
      lastWatchEnd = clock.now();
    }
    if (debugRunning(s.run)) {
      // no run after the session (2.5)
      if (pending.size || restart) {
        pending.clear();
        restart = undefined;
      }
      if (state !== "paused") {
        state = "paused";
        paused = "debug";
        publish();
      }
      return;
    }
    if (paused === "debug") {
      paused = undefined;
      state = "idle";
      publish();
    }
    if (s.run?.status === "running" || s.starting || launching || paused === "loop") return;
    stopping = undefined;
    if (restart || pending.size) {
      const files = [...new Set([...(restart ?? []), ...pending])];
      restart = undefined;
      pending.clear();
      void launch(files);
      return;
    }
    if (state === "running" || state === "queued") {
      state = "idle";
      publish();
    }
  }

  return {
    setRoot(r) {
      if (r === root) return;
      close();
      reset();
      watchRuns.clear();
      last = undefined;
      root = r;
      const v = r ? deps.load(r) : { on: false, coverage: false };
      on = v.on;
      coverage = v.coverage;
      publish();
      connect();
    },
    setOn(v) {
      if (!root || v === on) return;
      on = v;
      deps.save(root, { on, coverage });
      close();
      reset();
      last = undefined;
      publish();
      connect();
    },
    setCoverage(v) {
      if (!root || v === coverage) return;
      coverage = v;
      deps.save(root, { on, coverage });
      publish();
    },
    onChanged,
    kick() {
      kick();
      if (!on) close();
    },
    retry() {
      clock.clearTimeout(retryTimer);
      retryTimer = undefined;
      backoff = RETRY_MIN_MS;
      stopStream?.();
      stopStream = undefined;
      connect();
    },
    resume() {
      if (paused !== "loop") return;
      paused = undefined;
      state = "idle";
      note = undefined;
      loops = 0;
      publish();
    },
    view,
    dispose() {
      close();
      gen++;
    },
  };
}

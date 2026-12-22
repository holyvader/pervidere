import { existsSync, statSync } from "node:fs";
import { resolve } from "node:path";
import type { TestsWatchEvent } from "@pervidere/schema/tests";
import type { Answer } from "./agentLibrary.ts";
import { affectsTests, watchProject, type WatchOptions } from "./watch.ts";

/*
 * Watch mode's change stream (spec test-watch F1): GET /api/tests/watch?path= on both servers, as
 * NDJSON `{type:"watching"}`, then `{type:"changed", files}` per batch of test / source saves (quiet
 * 400 ms, at most 3 s; PERVIDERE_TESTS_WATCH_QUIET_MS shortens the quiet time for the e2e), `{type:"ping"}`
 * every 25 s and `{type:"error"}`. The viewer's controller (viewer/src/lib/testsWatch.ts) decides what
 * runs, through POST /api/tests/run-changed: nothing here starts a process.
 */

export const WATCH_PING_MS = 25_000;

/** Every test / source change under `root` (`affectsTests`), batched like the scan watcher. Returns the stop. */
export function followTests(root: string, onChange: (files: string[]) => void, opts: Omit<WatchOptions, "accept"> = {}): () => void {
  return watchProject(root, onChange, { ...opts, accept: affectsTests });
}

/** The quiet time a stream waits for (PERVIDERE_TESTS_WATCH_QUIET_MS, 10–5000 ms; default 400). */
export function watchQuietMs(env: Record<string, string | undefined> = process.env): number {
  const n = Number(env.PERVIDERE_TESTS_WATCH_QUIET_MS);
  return Number.isFinite(n) && n >= 10 && n <= 5000 ? Math.round(n) : 400;
}

export interface TestsWatchDeps {
  follow?: typeof followTests;
  setInterval?: (fn: () => void, ms: number) => unknown;
  clearInterval?: (t: unknown) => void;
  env?: Record<string, string | undefined>;
}

/**
 * Starts one stream: the gates (GET 405 · path 400 · a project open in the app 403), then the watcher
 * and its ping. Returns an error answer, or `stop` (call it when the response closes) and `ended` when
 * the watcher couldn't start (an `error` line was sent: end the response).
 */
export function testsWatchStream(method: string | undefined, params: URLSearchParams, knownRoot: (root: string) => boolean, send: (e: TestsWatchEvent) => void, deps: TestsWatchDeps = {}): Answer | { stop: () => void; ended?: true } {
  if (method !== "GET") return { status: 405, body: { error: "GET only" } };
  const q = params.get("path");
  if (!q) return { status: 400, body: { error: "path is required" } };
  const root = resolve(q);
  if (!existsSync(root) || !statSync(root).isDirectory()) return { status: 400, body: { error: `Path not found: ${q}` } };
  if (!knownRoot(root)) return { status: 403, body: { error: "Not a project open in the app" } };
  const follow = deps.follow ?? followTests;
  const every = deps.setInterval ?? ((fn: () => void, ms: number) => setInterval(fn, ms));
  const clear = deps.clearInterval ?? ((t: unknown) => clearInterval(t as ReturnType<typeof setInterval>));
  let closed = false;
  const emit = (e: TestsWatchEvent) => {
    if (!closed) send(e);
  };
  let stopWatch: (() => void) | undefined;
  try {
    stopWatch = follow(root, (files) => emit({ type: "changed", files }), { quietMs: watchQuietMs(deps.env), onError: (e) => emit({ type: "error", message: e.message }) });
  } catch (e) {
    send({ type: "error", message: (e as Error).message });
    return { stop: () => {}, ended: true };
  }
  send({ type: "watching", path: root });
  const ping = every(() => emit({ type: "ping" }), WATCH_PING_MS);
  return {
    stop: () => {
      if (closed) return;
      closed = true;
      clear(ping);
      stopWatch?.();
    },
  };
}

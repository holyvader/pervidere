import { beforeEach, describe, expect, test } from "bun:test";
import type { MenuEntry } from "@pervidere/design-system";
import type { Snapshot } from "@pervidere/schema";
import type { TestFile, TestRunSummary, TestsInfo, TestsWatchEvent } from "@pervidere/schema/tests";
import { createWatch, LOOP_LIMIT, RETRY_MAX_MS, WATCH_OFF, type WatchDeps, type WatchStart, type WatchView, watchLine, watchTargets, watchWhy } from "../src/lib/testsWatch.ts";
import { readTestsWatch, writeTestsWatch, type TestsWatchSetting } from "../src/lib/settings.ts";
import { barMenu, statusItemMenu, treeAreaMenu, watchChipMenu, watchItems } from "../src/components/tests/testsMenu.tsx";
import { useTests } from "../src/lib/tests.ts";
import { testsCommands } from "../src/lib/commands.ts";
import { useExplorer } from "../src/store.ts";

/* Watch mode (spec test-watch F2, F3): the controller's state machine over fake deps, the filters, the line, the menus, the palette. */

const SRC = "packages/watch/src/watch-me.ts";
const TEST = "packages/watch/src/watch-me.test.ts";
const OTHER = "packages/watch/src/other.test.ts";
const tf = (file: string, pkg = "packages/watch", e2e = false): TestFile => ({ file, package: pkg, tests: 1, sources: [], mtimeMs: 1, nodes: [], ...(e2e ? { e2e: true as const } : {}) });
const can = { run: true, debug: true, coverage: true, branches: true, live: true };
const info: TestsInfo = {
  root: "/p",
  packages: [
    { dir: "packages/watch", runner: "fake", evidence: [], state: "ready", can, manager: "bun" },
    { dir: "packages/vt", runner: "vitest", evidence: [], state: "notInstalled", why: "not installed", can: { ...can, run: false }, manager: "bun" },
    { dir: "packages/pw", runner: "playwright", evidence: [], state: "ready", can: { ...can, coverage: false }, manager: "bun" },
  ],
  files: [tf(TEST), tf(OTHER), tf("packages/vt/src/v.test.ts", "packages/vt"), tf("packages/pw/e2e/a.spec.ts", "packages/pw", true)],
  links: { [SRC]: [{ test: TEST, by: "name" }], "packages/vt/src/v.ts": [{ test: "packages/vt/src/v.test.ts", by: "name" }] },
};
const summary = (o: Partial<TestRunSummary>): TestRunSummary => ({ id: "r", root: "/p", package: "packages/watch", runner: "fake", mode: "run", label: "x", status: "running", counts: { passed: 0, failed: 0, skipped: 0, todo: 0, total: 0 }, files: [TEST], startedAt: 0, endedAt: null, exitCode: null, command: "node x", ...o });

/** A fake world: the store, the server's answers, the stream, a clock. */
function world(setting: TestsWatchSetting = { on: true, coverage: false }) {
  const st: { info?: TestsInfo; run?: TestRunSummary; starting: boolean } = { info, starting: false };
  const started: { files: string[]; mode: string }[] = [];
  const stopped: string[] = [];
  const saved: Record<string, TestsWatchSetting> = { "/p": setting };
  let views: WatchView[] = [];
  let answer: (files: string[], mode: string) => WatchStart = (files, mode) => ({ run: summary({ id: `w${started.length}`, mode: mode as "run", files }) });
  const streams: { root: string; on: (e: TestsWatchEvent) => void; ended: () => void; closed: boolean }[] = [];
  let now = 10_000;
  const timers: { at: number; fn: () => void; id: number }[] = [];
  let tid = 0;
  const userSaved = new Set<string>();
  const deps: WatchDeps = {
    now: () => ({ ...(st.info ? { info: st.info } : {}), ...(st.run ? { run: st.run } : {}), starting: st.starting }),
    start: async (files, mode) => {
      started.push({ files, mode });
      const a = answer(files, mode);
      if ("run" in a) st.run = a.run;
      return a;
    },
    stop: (id) => void stopped.push(id),
    open: (root, on, ended) => {
      const s = { root, on, ended, closed: false };
      streams.push(s);
      return () => (s.closed = true);
    },
    publish: (v) => void views.push(v),
    load: (root) => saved[root] ?? { on: false, coverage: false },
    save: (root, v) => void (saved[root] = v),
    savedByUser: (f) => userSaved.has(f),
    clock: { now: () => now, setTimeout: (fn, ms) => (timers.push({ at: now + ms, fn, id: ++tid }), tid), clearTimeout: (t) => void timers.splice(timers.findIndex((x) => x.id === t) >>> 0, timers.some((x) => x.id === t) ? 1 : 0) },
  };
  const w = createWatch(deps);
  const flush = () => new Promise((ok) => setTimeout(ok, 0));
  return {
    w,
    st,
    started,
    stopped,
    saved,
    streams,
    userSaved,
    get view() {
      return views.at(-1) ?? WATCH_OFF;
    },
    clearViews: () => (views = []),
    answer: (f: typeof answer) => (answer = f),
    stream: () => streams.at(-1)!,
    /** The current run ends (its exit came through the events stream). */
    end: async (status: TestRunSummary["status"] = "passed") => {
      st.run = { ...st.run!, status, endedAt: now };
      w.kick();
      await flush();
    },
    changed: async (...files: string[]) => {
      streams.at(-1)!.on({ type: "changed", files });
      await flush();
    },
    tick: (ms: number) => {
      now += ms;
      for (const t of [...timers].sort((a, b) => a.at - b.at))
        if (t.at <= now) {
          timers.splice(timers.indexOf(t), 1);
          t.fn();
        }
    },
    flush,
  };
}

describe("watchTargets / watchLine / watchWhy (pure)", () => {
  test("a changed test runs itself, a source its linked tests; e2e, not installed, unlinked and unknown files run nothing", () => {
    expect(watchTargets(info, [SRC])).toEqual({ tests: [TEST], unlinked: [], coverable: true });
    expect(watchTargets(info, [OTHER, TEST, SRC]).tests).toEqual([OTHER, TEST]);
    expect(watchTargets(info, ["packages/vt/src/v.ts", "packages/vt/src/v.test.ts", "packages/pw/e2e/a.spec.ts"]).tests).toEqual([]);
    expect(watchTargets(info, ["packages/watch/src/unwatched.ts"])).toEqual({ tests: [], unlinked: ["packages/watch/src/unwatched.ts"], coverable: false });
    expect(watchTargets(undefined, [SRC]).tests).toEqual([]);
  });
  test("the state line follows the state; off says nothing", () => {
    const v = (o: Partial<WatchView>): WatchView => ({ ...WATCH_OFF, on: true, ready: true, ...o });
    expect(watchLine(WATCH_OFF)).toBe("");
    expect(watchLine(v({}))).toBe("Watching");
    expect(watchLine(v({ state: "queued", last: ["a", "b", "c"] }))).toBe("Watching · 3 files changed · queued");
    expect(watchLine(v({ state: "running", last: ["a"] }))).toBe("Watching · 1 file changed · running");
    expect(watchLine(v({ state: "paused", paused: "debug", skipped: 3 }))).toBe("Watch paused (debug) · skipped 3 changes");
    expect(watchLine(v({ skipped: 3 }))).toBe("Watching · skipped 3 changes while debugging");
    expect(watchLine(v({ state: "paused", paused: "loop" }))).toBe("Watch paused: tests are changing files");
    expect(watchLine(v({ state: "error" }))).toBe("Watch disconnected · retrying");
    expect(watchLine(v({ note: "No linked tests for utils.ts" }))).toBe("Watching · No linked tests for utils.ts");
  });
  test("3.6: the toggle's reason when nothing can run", () => {
    expect(watchWhy(false, true)).toBe("Install the runner first");
    expect(watchWhy(true, true)).toBeUndefined();
  });
});

describe("the controller (spec F2)", () => {
  test("2.1 on → the stream opens for the project; off → closed, the queue cleared; the setting is kept", async () => {
    const x = world({ on: false, coverage: false });
    x.w.setRoot("/p");
    expect(x.streams.length).toBe(0);
    x.w.setOn(true);
    expect(x.stream()).toMatchObject({ root: "/p", closed: false });
    expect(x.saved["/p"]).toEqual({ on: true, coverage: false });
    x.st.run = summary({ id: "user" });
    await x.changed(SRC);
    expect(x.view.state).toBe("queued");
    x.w.setOn(false);
    expect(x.stream().closed).toBe(true);
    expect(x.view).toMatchObject({ on: false, state: "idle" });
    await x.end();
    expect(x.started).toEqual([]);
  });
  test("no ready package: no stream until the tests say one can run", () => {
    const x = world();
    x.st.info = { ...info, packages: [info.packages[1]!] };
    x.w.setRoot("/p");
    expect(x.streams.length).toBe(0);
    expect(x.view.ready).toBe(false);
    x.st.info = info;
    x.w.kick();
    expect(x.streams.length).toBe(1);
  });
  test("2.2 a save of the source: exactly one run of its linked test, mode run", async () => {
    const x = world();
    x.w.setRoot("/p");
    await x.changed(SRC);
    expect(x.started).toEqual([{ files: [SRC], mode: "run" }]);
    expect(x.view).toMatchObject({ state: "running", last: [SRC] });
    await x.end();
    expect(x.view.state).toBe("idle");
  });
  test("2.3 a save during a watch run: that run is stopped, then one run of its files and the new ones", async () => {
    const x = world();
    x.w.setRoot("/p");
    await x.changed(SRC);
    await x.changed(OTHER);
    await x.changed(TEST);
    expect(x.stopped).toEqual(["w1"]);
    expect(x.started.length).toBe(1);
    await x.end("stopped");
    expect(x.started[1]).toEqual({ files: [SRC, OTHER, TEST], mode: "run" });
  });
  test("2.4 during the user's run: never stopped; three saves queue once, merged, run after it", async () => {
    const x = world();
    x.w.setRoot("/p");
    x.st.run = summary({ id: "user" });
    await x.changed(SRC);
    await x.changed(OTHER);
    await x.changed(SRC, TEST);
    expect(x.stopped).toEqual([]);
    expect(x.started).toEqual([]);
    expect(x.view.state).toBe("queued");
    await x.end();
    expect(x.started).toEqual([{ files: [SRC, OTHER, TEST], mode: "run" }]);
  });
  test("a run being started (the user's Starting…) queues too; a 409 from the server queues", async () => {
    const x = world();
    x.w.setRoot("/p");
    x.st.starting = true;
    await x.changed(SRC);
    expect(x.started).toEqual([]);
    x.st.starting = false;
    x.answer(() => ({ busy: true }));
    x.w.kick();
    await x.flush();
    expect(x.started.length).toBe(1);
    expect(x.view.state).toBe("queued");
    x.answer((files) => ({ run: summary({ id: "w-after", files }) }));
    x.w.kick();
    await x.flush();
    expect(x.started.length).toBe(2);
  });
  test("2.5 during a debug run: dropped and counted, never queued or stopped; watch resumes with the next save", async () => {
    const x = world();
    x.w.setRoot("/p");
    x.st.run = summary({ id: "dbg", mode: "debug" });
    await x.changed(SRC);
    await x.changed(SRC, OTHER);
    expect(x.view).toMatchObject({ state: "paused", paused: "debug", skipped: 3 });
    expect(x.stopped).toEqual([]);
    await x.end();
    expect(x.started).toEqual([]);
    expect(x.view.state).toBe("idle");
    expect(watchLine(x.view)).toContain("skipped 3 changes while debugging");
    await x.changed(SRC);
    expect(x.started.length).toBe(1);
    expect(x.view.skipped).toBeUndefined();
  });
  test("2.6 a file with no linked tests: no request at all, a note", async () => {
    const x = world();
    x.w.setRoot("/p");
    await x.changed("packages/watch/src/unwatched.ts");
    expect(x.started).toEqual([]);
    expect(x.view.note).toBe("No linked tests for unwatched.ts");
  });
  test("over 200 files: nothing runs, a note", async () => {
    const x = world();
    x.w.setRoot("/p");
    await x.changed(...Array.from({ length: 201 }, (_, i) => `src/f${i}.ts`));
    expect(x.started).toEqual([]);
    expect(x.view.note).toBe("Too many changes: Run all");
  });
  test("2.7 with coverage: mode coverage; F2.5 no provider → the same files run plain, the toggle stays on", async () => {
    const x = world({ on: true, coverage: true });
    x.w.setRoot("/p");
    x.answer((files, mode) => (mode === "coverage" ? { provider: true } : { run: summary({ id: "plain", files }) }));
    await x.changed(SRC);
    expect(x.started).toEqual([
      { files: [SRC], mode: "coverage" },
      { files: [SRC], mode: "run" },
    ]);
    expect(x.view.coverage).toBe(true);
    x.answer((files, mode) => ({ run: summary({ id: "cov", mode: mode as "coverage", files }) }));
    await x.end();
    await x.changed(SRC);
    expect(x.started.at(-1)).toEqual({ files: [SRC], mode: "coverage" });
  });
  test("2.8 per project: A on, B off stays so after switching; the stream follows", () => {
    const x = world();
    x.saved["/q"] = { on: false, coverage: false };
    x.w.setRoot("/p");
    expect(x.view.on).toBe(true);
    x.w.setRoot("/q");
    expect(x.streams[0]!.closed).toBe(true);
    expect(x.view.on).toBe(false);
    expect(x.streams.length).toBe(1);
    x.w.setRoot("/p");
    expect(x.view.on).toBe(true);
    expect(x.streams.length).toBe(2);
  });
  test("2.9 the stream ends: state error, reconnect with backoff 1 s → 10 s; Retry reconnects at once; watching clears it", () => {
    const x = world();
    x.w.setRoot("/p");
    x.stream().ended();
    expect(x.view.state).toBe("error");
    x.tick(999);
    expect(x.streams.length).toBe(1);
    x.tick(1);
    expect(x.streams.length).toBe(2);
    x.stream().ended();
    x.tick(1999);
    expect(x.streams.length).toBe(2);
    x.tick(1);
    expect(x.streams.length).toBe(3);
    for (let i = 0; i < 6; i++) {
      x.stream().ended();
      x.tick(RETRY_MAX_MS);
    }
    const n = x.streams.length;
    x.stream().ended();
    x.tick(RETRY_MAX_MS - 1);
    expect(x.streams.length).toBe(n);
    x.w.retry();
    expect(x.streams.length).toBe(n + 1);
    x.stream().on({ type: "watching", path: "/p" });
    expect(x.view.state).toBe("idle");
  });
  test("a stream stopped by the controller never counts as ended", () => {
    const x = world();
    x.w.setRoot("/p");
    const s = x.stream();
    x.w.setOn(false);
    s.ended();
    expect(x.view.state).toBe("idle");
    x.tick(20_000);
    expect(x.streams.length).toBe(1);
  });
  test("the loop guard: a 4th run in a row from files changed during / right after a watch run pauses watch; a user's save never counts", async () => {
    const x = world();
    x.w.setRoot("/p");
    await x.changed(SRC); // the user's save
    for (let i = 0; i < LOOP_LIMIT; i++) {
      await x.end();
      await x.changed(SRC); // right after: written by the run
      expect(x.view.paused).toBeUndefined();
    }
    await x.end();
    await x.changed(SRC);
    expect(x.view).toMatchObject({ state: "paused", paused: "loop" });
    expect(x.started.length).toBe(1 + LOOP_LIMIT);
    await x.changed(SRC);
    expect(x.started.length).toBe(1 + LOOP_LIMIT);
    x.w.resume();
    x.userSaved.add(SRC);
    await x.changed(SRC);
    expect(x.started.length).toBe(2 + LOOP_LIMIT);
  });
  test("changes long after a run don't count toward the loop guard", async () => {
    const x = world();
    x.w.setRoot("/p");
    for (let i = 0; i < LOOP_LIMIT + 3; i++) {
      await x.changed(SRC);
      await x.end();
      x.tick(5000);
    }
    expect(x.view.paused).toBeUndefined();
    expect(x.started.length).toBe(LOOP_LIMIT + 3);
  });
});

describe("persisted per project (2.8: pervidere.testsWatch)", () => {
  // a minimal localStorage (bun has none), unless another test file set one
  const g = globalThis as { localStorage?: unknown };
  if (!g.localStorage) {
    const m = new Map<string, string>();
    g.localStorage = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
  }
  test("default off; each root its own; off and no coverage drops the entry", () => {
    localStorage.removeItem("pervidere.testsWatch");
    expect(readTestsWatch("/a")).toEqual({ on: false, coverage: false });
    writeTestsWatch("/a", { on: true, coverage: true });
    writeTestsWatch("/b", { on: false, coverage: true });
    expect(readTestsWatch("/a")).toEqual({ on: true, coverage: true });
    expect(readTestsWatch("/b")).toEqual({ on: false, coverage: true });
    writeTestsWatch("/a", { on: false, coverage: false });
    expect(JSON.parse(localStorage.getItem("pervidere.testsWatch")!)).toEqual({ "/b": { on: false, coverage: true } });
  });
});

describe("menus and the palette (spec F3: 3.3–3.6)", () => {
  const labels = (es: MenuEntry[]) => es.map((e) => (e.type === "separator" ? "|" : e.type === "label" ? `#${String(e.label)}` : String(e.label)));
  const find = (es: MenuEntry[], v: string) => es.find((e) => e.type === "item" && e.value === v) as Extract<MenuEntry, { type: "item" }> | undefined;
  beforeEach(() => {
    useExplorer.getState().setSnapshot({ schemaVersion: 3, createdAt: "", rootDir: "/p", framework: "react", stats: { files: 0, durationMs: 0, phases: {}, cacheHits: 0, types: false }, nodes: {}, edges: [] } as unknown as Snapshot, "s.json");
    useTests.setState({ info, results: {}, fileResults: {}, done: {}, run: undefined, watch: { ...WATCH_OFF, ready: true } });
  });
  test("3.5 the order: navigate · own (Run, Debug, Coverage, Stop, Watch, Watch with coverage) · copy · Ask Claude", () => {
    const bar = labels(barMenu(SRC, [tf(TEST)], [SRC], []));
    expect(bar.slice(0, 8)).toEqual(["Open test file", "|", "Run", "Debug", "Run with coverage", "Stop", "Watch", "Watch with coverage"]);
    expect(labels(treeAreaMenu()).slice(0, 6)).toEqual(["Run all", "Run failed", "Run all with coverage", "Stop", "Watch", "Watch with coverage"]);
    expect(labels(statusItemMenu())).toEqual(["Show in Tests", "|", "Run all", "Stop", "Watch", "Watch with coverage", "|", "Copy status"]);
    expect(labels(watchChipMenu())).toEqual(["Show in Tests", "|", "Turn watch on", "With coverage", "Stop watching", "|", "Copy"]);
  });
  test("checked state: ✓ hint when on; Retry when disconnected, Resume when the loop guard paused it", () => {
    useTests.setState({ watch: { ...WATCH_OFF, ready: true, on: true, coverage: true, state: "error" } });
    expect(find(watchItems(), "watch")!.hint).toBe("On");
    expect(find(watchItems(), "watch-coverage")!.hint).toBe("On");
    expect(labels(watchChipMenu())).toEqual(["Show in Tests", "|", "Turn watch off", "With coverage", "Retry", "Stop watching", "|", "Copy"]);
    expect(labels(statusItemMenu())).toContain("Retry watch");
    useTests.setState({ watch: { ...WATCH_OFF, ready: true, on: true, state: "paused", paused: "loop" } });
    expect(labels(watchChipMenu())).toContain("Resume watching");
  });
  test("3.6 nothing can run: the entries are off with the reason", () => {
    useTests.setState({ watch: { ...WATCH_OFF, ready: false } });
    expect(find(watchItems(), "watch")).toMatchObject({ disabled: true, hint: "Install the runner first" });
    expect(find(watchChipMenu(), "toggle-watch")!.disabled).toBe(true);
  });
  test("3.3 the palette: Tests: Toggle watch / Toggle watch with coverage, no key", () => {
    const cmds = testsCommands().filter((c) => c.id.startsWith("tests.toggleWatch"));
    expect(cmds.map((c) => c.label)).toEqual(["Tests: Toggle watch", "Tests: Toggle watch with coverage"]);
    expect(cmds.every((c) => !c.keys)).toBe(true);
    useTests.setState({ watch: { ...WATCH_OFF, ready: false } });
    expect(testsCommands().some((c) => c.id === "tests.toggleWatch")).toBe(false);
  });
});

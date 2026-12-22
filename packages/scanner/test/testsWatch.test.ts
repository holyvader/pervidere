import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestsWatchEvent } from "@pervidere/schema/tests";
import { followTests, testsWatchStream, watchQuietMs } from "../src/testsWatch.ts";
import { affectsScan, affectsTests } from "../src/watch.ts";

/* Watch mode's change stream (spec test-watch F1): the filter, the batching, the route's gates and its cleanup. */
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-tests-watch-")));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe("affectsTests (AC 1.1, 1.2)", () => {
  test("tests and sources pass; a test file is not a scan's", () => {
    for (const f of ["src/a.test.ts", "src/a.spec.tsx", "src/__tests__/b.tsx", "src/a.ts", "lib/x.mjs", "lib/y.cts", "App.jsx"]) expect([f, affectsTests(f)]).toEqual([f, true]);
    expect(affectsScan("src/a.test.ts")).toBe(false);
  });
  test("skipped folders, declarations, stories, configs, non-sources: no", () => {
    for (const f of ["node_modules/x.ts", "coverage/a.ts", "a.d.ts", "src/b.d.mts", ".explorer/snapshots/x.ts", ".git/x.ts", "dist/a.js", "src/a.stories.tsx", "vitest.config.ts", "package.json", "tsconfig.json", "src/a.snap", "README.md"]) expect([f, affectsTests(f)]).toEqual([f, false]);
  });
});

describe("watchQuietMs (AC 0.2)", () => {
  test("PERVIDERE_TESTS_WATCH_QUIET_MS shortens the batch; nonsense is the default", () => {
    expect(watchQuietMs({})).toBe(400);
    expect(watchQuietMs({ PERVIDERE_TESTS_WATCH_QUIET_MS: "50" })).toBe(50);
    for (const v of ["0", "-5", "x", "999999"]) expect(watchQuietMs({ PERVIDERE_TESTS_WATCH_QUIET_MS: v })).toBe(400);
  });
});

describe("followTests (AC 1.3, 1.4)", () => {
  const proj = join(tmp, "proj");
  mkdirSync(join(proj, "src"), { recursive: true });
  mkdirSync(join(proj, "coverage"), { recursive: true });
  const batches = async (act: () => void, ms = 700): Promise<string[][]> => {
    const got: string[][] = [];
    const stop = followTests(proj, (files) => got.push(files.sort()), { quietMs: 50, perFolder: true });
    await Bun.sleep(100);
    act();
    await Bun.sleep(ms);
    stop();
    return got;
  };
  test("saving a test file: one batch with its path after the quiet time", async () => {
    expect(await batches(() => writeFileSync(join(proj, "src/a.test.ts"), "x"))).toEqual([["src/a.test.ts"]]);
  });
  test("five writes in the window: one batch; coverage / a .d.ts don't count", async () => {
    const got = await batches(() => {
      for (let i = 0; i < 5; i++) writeFileSync(join(proj, "src/b.ts"), String(i));
      writeFileSync(join(proj, "coverage/c.ts"), "x");
      writeFileSync(join(proj, "src/d.d.ts"), "x");
    });
    expect(got).toEqual([["src/b.ts"]]);
  });
});

describe("testsWatchStream: gates and cleanup (AC 1.5, 1.6)", () => {
  const known = (r: string) => r === tmp;
  const send = () => {};
  test("GET only 405; no path or a missing one 400; a project the app doesn't have open 403", () => {
    expect(testsWatchStream("POST", new URLSearchParams({ path: tmp }), known, send)).toMatchObject({ status: 405 });
    expect(testsWatchStream("GET", new URLSearchParams(), known, send)).toMatchObject({ status: 400 });
    expect(testsWatchStream("GET", new URLSearchParams({ path: join(tmp, "nope") }), known, send)).toMatchObject({ status: 400 });
    expect(testsWatchStream("GET", new URLSearchParams({ path: "/" }), known, send)).toMatchObject({ status: 403, body: { error: "Not a project open in the app" } });
  });
  test("watching first, changed per batch, a ping; closing stops the watcher and the ping, nothing after", () => {
    const lines: TestsWatchEvent[] = [];
    let onChange: ((files: string[]) => void) | undefined;
    let stopped = 0;
    let ping: (() => void) | undefined;
    let cleared: unknown;
    let quiet: number | undefined;
    const w = testsWatchStream("GET", new URLSearchParams({ path: tmp }), known, (e) => lines.push(e), {
      follow: (_root, cb, opts) => {
        onChange = cb;
        quiet = opts?.quietMs;
        return () => stopped++;
      },
      setInterval: (fn) => ((ping = fn), "timer-1"),
      clearInterval: (t) => (cleared = t),
      env: { PERVIDERE_TESTS_WATCH_QUIET_MS: "50" },
    });
    if ("status" in w) throw new Error("gate");
    expect(quiet).toBe(50);
    onChange!(["src/a.test.ts"]);
    ping!();
    expect(lines).toEqual([{ type: "watching", path: tmp }, { type: "changed", files: ["src/a.test.ts"] }, { type: "ping" }]);
    w.stop();
    w.stop();
    expect(stopped).toBe(1);
    expect(cleared).toBe("timer-1");
    onChange!(["src/late.ts"]);
    ping!();
    expect(lines.length).toBe(3);
  });
  test("a watcher that can't start: one error line, the stream ends", () => {
    const lines: TestsWatchEvent[] = [];
    const w = testsWatchStream("GET", new URLSearchParams({ path: tmp }), known, (e) => lines.push(e), {
      follow: () => {
        throw new Error("EMFILE");
      },
    });
    expect(w).toMatchObject({ ended: true });
    expect(lines).toEqual([{ type: "error", message: "EMFILE" }]);
  });
});

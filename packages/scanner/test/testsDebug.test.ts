import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { cpSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DebugEvent } from "@pervidere/schema";
import type { TestRunSummary } from "@pervidere/schema/tests";
import { debugRequest, followDebug } from "../src/debugger/index.ts";
import { testsRequest } from "../src/tests.ts";
import { followTestRun, stopAllTestRuns } from "../src/testsRun.ts";

/*
 * F7 against a real Node inspector (the fake runner is a real `node --inspect-wait` child):
 * A2 a breakpoint on a line that runs as the module loads still pauses (held until bound);
 * A1 at the end the run doesn't hang on "Waiting for the debugger to disconnect...".
 */
const fixture = join(import.meta.dir, "../../fixtures/tests-app");
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-tests-debug-")));
const root = join(tmp, "proj");
const ctx = { knownRoot: (d: string) => d === root, env: { PERVIDERE_FAKE_TESTS: "1" } };
const entry = "packages/shop/src/debug-me.mjs";

beforeAll(() => cpSync(fixture, root, { recursive: true }));
afterAll(async () => {
  await stopAllTestRuns(0);
  await debugRequest({ op: "breakpoints", list: [] });
  rmSync(tmp, { recursive: true, force: true });
});

describe("debugging a test run (F7)", () => {
  test("A2 a load-time line and a conditional one both pause; A1 the run then ends by itself", async () => {
    await debugRequest({ op: "breakpoints", root, list: [
      { id: "bp-load", file: entry, line: 5, enabled: true },
      { id: "bp-touch", file: entry, line: 2, enabled: true, condition: 'name === "multiplies"' },
    ] });
    const pauses: { file?: string; line?: number }[] = [];
    const stop = followDebug((e: DebugEvent) => {
      if (e.type !== "paused") return;
      pauses.push({ file: e.paused.frames[0]?.file, line: e.paused.frames[0]?.line });
      setTimeout(() => void debugRequest({ op: "resume" }), 50);
    });
    const r = await testsRequest("/run", "POST", new URLSearchParams(), "application/json", { path: root, scope: { package: "packages/shop", files: ["packages/shop/src/price.test.ts"] }, mode: "debug" }, ctx);
    expect(r.status).toBe(200);
    const s = r.body as TestRunSummary;
    const end = await new Promise<TestRunSummary>((ok) => followTestRun(s.id, 0, (e) => e.type === "exit" && ok(e.run)));
    stop();
    expect(pauses).toEqual([{ file: entry, line: 5 }, { file: entry, line: 2 }]);
    expect(end.status).toBe("failed");
    expect(end.counts.total).toBe(7);
    expect(end.inspectors?.length).toBe(1);
    expect(end.endedAt! - end.startedAt).toBeLessThan(8000);
  }, 20000);

  test("bun can't be debugged; a plain run of the same file has no inspector", async () => {
    const r = await testsRequest("/run", "POST", new URLSearchParams(), "application/json", { path: root, scope: { package: "packages/shop", files: ["packages/shop/src/checkout.test.ts"] } }, ctx);
    const end = await new Promise<TestRunSummary>((ok) => followTestRun((r.body as TestRunSummary).id, 0, (e) => e.type === "exit" && ok(e.run)));
    expect(end.inspectors).toBeUndefined();
    expect(end.status).toBe("passed");
  });
});

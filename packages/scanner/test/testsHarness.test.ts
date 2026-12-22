import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { cpSync, existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestRunEvent, TestRunSummary } from "@pervidere/schema/tests";
import { fakeConfig, fakeTestsOn } from "../src/fakeTests.ts";
import { testsRequest } from "../src/tests.ts";
import { followTestRun, runDirOf, startTestRun, stopAllTestRuns } from "../src/testsRun.ts";

/*
 * F0: the fake runner harness. PERVIDERE_FAKE_TESTS exactly "1"; a real child process through the same
 * spawn / progress / stop code as vitest; deterministic per marker (packages/fixtures/tests-app).
 */
const fixture = join(import.meta.dir, "../../fixtures/tests-app");
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-tests-harness-")));
const root = join(tmp, "proj");
const env = { ...process.env, PERVIDERE_FAKE_TESTS: "1" };
const ctx = { knownRoot: (d: string) => d === root, env };

beforeAll(() => cpSync(fixture, root, { recursive: true }));
afterAll(async () => {
  await stopAllTestRuns(0);
  rmSync(tmp, { recursive: true, force: true });
});

async function run(scope: Record<string, unknown>, mode = "run"): Promise<{ summary: TestRunSummary; events: TestRunEvent[] }> {
  const r = await testsRequest("/run", "POST", new URLSearchParams(), "application/json", { path: root, scope, mode }, ctx);
  if (r.status !== 200) throw new Error(JSON.stringify(r.body));
  const started = r.body as TestRunSummary;
  const events: TestRunEvent[] = [];
  const summary = await new Promise<TestRunSummary>((ok) =>
    followTestRun(started.id, 0, (e) => {
      events.push(e);
      if (e.type === "exit") ok(e.run);
    }),
  );
  return { summary, events };
}
const tests = (events: TestRunEvent[]) => events.flatMap((e) => (e.type === "test" ? [`${e.result.status} ${e.result.titles.join(" > ")}`] : []));

describe("F0 the flag", () => {
  test("only exactly \"1\" turns it on", () => {
    expect(fakeTestsOn({ PERVIDERE_FAKE_TESTS: "1" })).toBe(true);
    for (const v of ["0", "true", "yes", " 1", "1 ", "", undefined]) expect(fakeTestsOn({ PERVIDERE_FAKE_TESTS: v })).toBe(false);
  });
  test("pv-fake.json is read only with the flag on", () => {
    const shop = join(fixture, "packages/shop");
    expect(fakeConfig(shop, {})).toBeUndefined();
    expect(fakeConfig(shop, { PERVIDERE_FAKE_TESTS: "1" })).toEqual({ coverage: "coverage.fake.json", debugEntry: "src/debug-me.mjs" });
  });
  test("without the flag the fake packages are not runner fake", async () => {
    const r = await testsRequest("", "GET", new URLSearchParams({ path: root, refresh: "1" }), "", undefined, { knownRoot: ctx.knownRoot, env: {} });
    const info = r.body as { packages: { dir: string; runner: string }[]; fake?: true };
    expect(info.fake).toBeUndefined();
    expect(info.packages.some((p) => p.runner === "fake")).toBe(false);
    await testsRequest("", "GET", new URLSearchParams({ path: root, refresh: "1" }), "", undefined, ctx);
  });
});

describe("F0 the markers", () => {
  test("pass, [fail] with expected / actual and frames, skip, todo, [dynamic:N] cases", async () => {
    const { summary, events } = await run({ package: "packages/shop", files: ["packages/shop/src/price.test.ts"] });
    expect(summary.status).toBe("failed");
    expect(summary.counts).toEqual({ passed: 4, failed: 1, skipped: 1, todo: 1, total: 7 });
    expect(tests(events)).toEqual([
      "passed price > multiplies",
      "failed price > vip (nested) > fails on purpose [fail]",
      "skipped price > vip (nested) > skipped",
      "todo price > vip (nested) > todo one",
      "passed price > each 1 -> 1 [dynamic:2]",
      "passed price > each 2 -> 2 [dynamic:2]",
      "passed top level $weird (chars) [x]",
    ]);
    const failed = events.find((e) => e.type === "test" && e.result.status === "failed");
    const err = failed?.type === "test" ? failed.result.errors?.[0] : undefined;
    expect(err?.message).toBe("expected { a: 25 } to deeply equal { a: 99 }");
    expect(err?.expected).toContain('"a": 99');
    expect(err?.actual).toContain('"a": 25');
    expect(err?.frames[0]).toMatchObject({ file: "packages/shop/src/price.test.ts", line: 9, own: true });
    expect(err?.frames[1]?.own).toBe(false);
  });

  test("deterministic: the same scope twice gives the same results", async () => {
    const a = await run({ package: "packages/shop", files: ["packages/shop/src/price.test.ts", "packages/shop/src/Badge.test.tsx"] });
    const b = await run({ package: "packages/shop", files: ["packages/shop/src/price.test.ts", "packages/shop/src/Badge.test.tsx"] });
    expect(tests(a.events)).toEqual(tests(b.events));
    expect(a.summary.counts).toEqual(b.summary.counts);
  });

  test("[crash]: the stderr line and a crashed run", async () => {
    const { summary, events } = await run({ package: "packages/shop", files: ["packages/shop/src/boom.test.ts"] });
    expect(summary.status).toBe("crashed");
    expect(summary.exitCode).toBe(7);
    expect(summary.note).toBe("fake runner: out of memory");
    expect(events.some((e) => e.type === "out" && e.stream === "stderr" && e.text.includes("out of memory"))).toBe(true);
  });

  test("a broken test file: a file-level failure with its SyntaxError", async () => {
    const { summary, events } = await run({ package: "packages/shop", files: ["packages/shop/src/bad.broken.test.ts"] });
    const done = events.find((e) => e.type === "file" && e.state === "done");
    expect(done?.type === "file" && done.result?.status).toBe("failed");
    expect(done?.type === "file" && done.result?.errors?.[0]?.message).toContain("SyntaxError");
    expect(summary.status).toBe("failed");
  });

  test("a selected test runs alone, labelled by its title", async () => {
    const { summary, events } = await run({ package: "packages/shop", tests: ["packages/shop/src/price.test.ts::price\u0000multiplies"] });
    expect(summary.label).toBe("multiplies");
    expect(tests(events)).toEqual(["passed price > multiplies"]);
  });

  test("[slow:N] can be stopped: the run ends stopped, its process group gone", async () => {
    const r = await testsRequest("/run", "POST", new URLSearchParams(), "application/json", { path: root, scope: { package: "packages/shop", files: ["packages/shop/src/__tests__/Cart.spec.tsx"] }, mode: "run" }, ctx);
    const s = r.body as TestRunSummary;
    const ended = new Promise<TestRunSummary>((ok) => followTestRun(s.id, 0, (e) => e.type === "exit" && ok(e.run)));
    await new Promise((ok) => setTimeout(ok, 400));
    const busy = await testsRequest("/run", "POST", new URLSearchParams(), "application/json", { path: root, scope: { package: "packages/shop" } }, ctx);
    expect(busy.status).toBe(409);
    expect((busy.body as { running: { id: string } }).running.id).toBe(s.id);
    const stop = await testsRequest("/stop", "POST", new URLSearchParams(), "application/json", { path: root }, ctx);
    expect(stop.status).toBe(200);
    const end = await ended;
    expect(end.status).toBe("stopped");
    expect(end.endedAt! - end.startedAt).toBeLessThan(1500);
  });

  test("the child's env has no PERVIDERE_* of the server (A17)", async () => {
    const files = ["packages/shop/src/checkout.test.ts"];
    process.env.PERVIDERE_SECRET_TEST = "x";
    const s = await startTestRun({ root, pkg: { dir: "packages/shop", abs: join(root, "packages/shop"), runner: "fake" }, mode: "run", label: "env", files, guard: { files: new Set(files) }, plan: { tests: [], printEnv: true } });
    if ("error" in s) throw new Error(s.error);
    const out: string[] = [];
    await new Promise<void>((ok) => followTestRun(s.id, 0, (e) => (e.type === "out" && out.push(e.text), e.type === "exit" && ok())));
    delete process.env.PERVIDERE_SECRET_TEST;
    const keys = out.join("");
    expect(keys).toContain("PERVIDERE_TESTS_PROGRESS");
    expect(keys.replace("PERVIDERE_TESTS_PROGRESS", "")).not.toMatch(/PERVIDERE_/);
    expect(keys).toContain("NO_COLOR");
  });

  test("dismiss removes a finished run and its folder", async () => {
    const { summary } = await run({ package: "packages/shop", files: ["packages/shop/src/checkout.test.ts"] });
    const dir = runDirOf(summary.id)!;
    expect(existsSync(dir)).toBe(true);
    const r = await testsRequest("/dismiss", "POST", new URLSearchParams(), "application/json", { path: root, id: summary.id }, ctx);
    expect(r.status).toBe(200);
    expect(existsSync(dir)).toBe(false);
  });
});

describe("describe.each with the fake (code review B2)", () => {
  const file = "packages/mixed/src/sum.test.ts";
  const info = async () => (await testsRequest("", "GET", new URLSearchParams({ path: root, refresh: "1" }), "", undefined, ctx)).body as { files: { file: string; nodes: { id: string; children?: { id: string }[] }[] }[] };
  test("the fake expands a suite template's names as vitest does", async () => {
    const { events } = await run({ package: "packages/mixed", files: [file] });
    expect(tests(events)).toEqual(["passed adds", "passed case 1 [dynamic:2] > works", "failed case 1 [dynamic:2] > fails [fail]", "passed case 2 [dynamic:2] > works", "failed case 2 [dynamic:2] > fails [fail]"]);
  });
  test("selecting the template suite or a test in it stores its expanded results", async () => {
    const suite = (await info()).files.find((f) => f.file === file)!.nodes[1]!;
    const bySuite = await run({ package: "packages/mixed", tests: [suite.id] });
    expect(bySuite.summary.note).toBeUndefined();
    expect(tests(bySuite.events)).toEqual(["passed case 1 [dynamic:2] > works", "failed case 1 [dynamic:2] > fails [fail]", "passed case 2 [dynamic:2] > works", "failed case 2 [dynamic:2] > fails [fail]"]);
    const byTest = await run({ package: "packages/mixed", tests: [suite.children![0]!.id] });
    expect(tests(byTest.events)).toEqual(["passed case 1 [dynamic:2] > works", "passed case 2 [dynamic:2] > works"]);
  });
});

describe("run-time test ids (code review S4)", () => {
  test("an .each case and a describe.each case run by their own id: that case alone", async () => {
    const each = await run({ package: "packages/shop", tests: ["packages/shop/src/price.test.ts::price\u0000each 2 -> 2 [dynamic:2]"] });
    expect(tests(each.events)).toEqual(["passed price > each 2 -> 2 [dynamic:2]"]);
    expect(each.summary.label).toBe("each 2 -> 2 [dynamic:2]");
    const suiteCase = await run({ package: "packages/mixed", tests: ["packages/mixed/src/sum.test.ts::case 2 [dynamic:2]\u0000works"] });
    expect(tests(suiteCase.events)).toEqual(["passed case 2 [dynamic:2] > works"]);
  });
  test("an id that matches nothing is still refused", async () => {
    const r = await testsRequest("/run", "POST", new URLSearchParams(), "application/json", { path: root, scope: { package: "packages/shop", tests: ["packages/shop/src/price.test.ts::price\u0000nope 1"] } }, ctx);
    expect(r).toEqual({ status: 400, body: { error: "Not a known test of this project: refresh the tests" } });
  });
});

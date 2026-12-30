import { appSent } from "@pervidere/schema/say";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { cpSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { planRun, relPathOk, testsEvents, testsRequest } from "../src/tests.ts";
import { getRun, runningIn, startTestRun, stateOf, stopAllTestRuns, titlePattern } from "../src/testsRun.ts";

/* A15: every gate of /api/tests, in order, on the shared handler (testsParity.test.ts: both servers). */
const fixture = join(import.meta.dir, "../../fixtures/tests-app");
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-tests-routes-")));
const root = join(tmp, "proj");
const ctx = { knownRoot: (d: string) => d === root, env: { PERVIDERE_FAKE_TESTS: "1" } };
const J = "application/json";
const post = (sub: string, body: unknown, type = J) => testsRequest(sub, "POST", new URLSearchParams(), type, body, ctx);
const run = (scope: unknown, mode?: string) => post("/run", { path: root, scope, ...(mode ? { mode } : {}) });

beforeAll(() => {
  cpSync(fixture, root, { recursive: true });
  symlinkSync("/etc", join(root, "packages/shop/src/out"));
});
afterAll(async () => {
  await stopAllTestRuns(0);
  rmSync(tmp, { recursive: true, force: true });
});

describe("gates", () => {
  test("method 405, content type 415, unknown sub-route 404", async () => {
    expect((await testsRequest("", "POST", new URLSearchParams({ path: root }), J, {}, ctx)).status).toBe(405);
    expect((await testsRequest("/run", "GET", new URLSearchParams(), "", undefined, ctx)).status).toBe(405);
    expect((await post("/run", { path: root }, "text/plain")).status).toBe(415);
    expect((await post("/nope", {})).status).toBe(404);
    expect((await post("/run", undefined)).status).toBe(400);
  });
  test("a project the app doesn't have open: 403, GETs too", async () => {
    for (const r of [await testsRequest("", "GET", new URLSearchParams({ path: tmp }), "", undefined, ctx), await testsRequest("/state", "GET", new URLSearchParams({ path: "/etc" }), "", undefined, ctx), await post("/run", { path: "/", scope: { package: "" } }), await post("/clear", { path: tmp })]) {
      expect(r.status).toBe(403);
      expect(r.body).toEqual({ error: "Not a project open in the app" });
    }
    expect((await testsRequest("", "GET", new URLSearchParams(), "", undefined, ctx)).status).toBe(400);
  });
  test("files: relative, no .., inside the project on disk: 400", async () => {
    for (const f of ["/etc/passwd", "../x.test.ts", "packages/shop/../../x.test.ts", "packages/shop/src/out/passwd", "C:/x.test.ts", ""]) {
      const r = await run({ package: "packages/shop", files: [f] });
      expect(r.status).toBe(400);
    }
    expect(relPathOk(root, "packages/shop/src/price.test.ts")).toBe(true);
    expect(relPathOk(root, "packages/shop/src/out/passwd")).toBe(false);
  });
  test("not a test file discovery found / not a known test id: 400", async () => {
    expect((await run({ package: "packages/shop", files: ["packages/shop/src/price.ts"] })).body).toEqual({ error: "Not a test file of this project" });
    expect((await run({ package: "packages/shop", files: ["packages/vt/src/v.test.ts"] })).body).toEqual({ error: "Not a test file of this project" });
    expect((await run({ package: "packages/shop", tests: ["packages/shop/src/price.test.ts::nope"] })).status).toBe(400);
  });
  test("at most 200 files and 200 ids", async () => {
    const files = Array.from({ length: 201 }, () => "packages/shop/src/price.test.ts");
    expect((await run({ package: "packages/shop", files })).body).toEqual({ error: appSent("files", "a list of at most 200") });
    expect((await run({ package: "packages/shop", tests: files })).body).toEqual({ error: appSent("tests", "a list of at most 200") });
  });
  test("package and mode checks: unknown, not installed, unsupported, coverage later, bad mode", async () => {
    expect((await run({ package: "nope" })).status).toBe(400);
    expect((await run({ package: "packages/vt" })).body).toEqual({ error: "vitest isn't installed here. Run install." });
    expect((await run({ package: "packages/mixed", e2e: true })).body).toEqual({ error: "@playwright/test isn't installed here. Run install." });
    expect((await run({ package: "packages/pw", e2e: true, projects: ["webkit"] })).body).toEqual({ error: appSent("projects", "names of this entry's projects") });
    expect((await run({ package: "packages/vt" }, "coverage")).body).toEqual({ error: "vitest isn't installed here. Run install." });
    expect((await run({ package: "packages/shop" }, "nope")).status).toBe(400);
    expect((await run({ package: "packages/shop", failed: true })).body).toEqual({ error: "No failed tests to run" });
  });
  test("dismiss needs an id; stop with nothing running is fine; events of an unknown run: missing", async () => {
    expect((await post("/dismiss", { path: root })).status).toBe(400);
    expect((await post("/stop", { path: root })).status).toBe(200);
    expect(testsEvents(new URLSearchParams({ id: "trun-x" }), ctx)).toEqual({ missing: true });
  });
});

describe("info, state, run failed", () => {
  test("GET: packages without absolute paths, files with trees, links, the fake flag", async () => {
    const r = await testsRequest("", "GET", new URLSearchParams({ path: root }), "", undefined, ctx);
    const info = r.body as { fake?: true; packages: Record<string, unknown>[]; links: Record<string, { test: string; by: string }[]> };
    expect(info.fake).toBe(true);
    expect(JSON.stringify(info.packages)).not.toContain(tmp);
    expect(info.links["packages/shop/src/price.ts"]).toEqual([{ test: "packages/shop/src/price.test.ts", by: "name" }]);
    expect(info.links["packages/shop/src/Cart.tsx"]).toEqual([{ test: "packages/shop/src/__tests__/Cart.spec.tsx", by: "name" }]);
  });
  test("a run's results are kept in state; Run failed reruns just the failed one; clear empties them", async () => {
    const r = await run({ package: "packages/shop", files: ["packages/shop/src/price.test.ts"] });
    expect(r.status).toBe(200);
    await new Promise((ok) => setTimeout(ok, 1500));
    const state = (await testsRequest("/state", "GET", new URLSearchParams({ path: root }), "", undefined, ctx)).body as { runs: { status: string }[]; results: { status: string }[] };
    expect(state.runs[0]!.status).toBe("failed");
    expect(state.results.filter((x) => x.status === "failed").length).toBe(1);
    const again = await run({ package: "packages/shop", failed: true });
    expect((again.body as { label: string }).label).toBe("1 failed test");
    await new Promise((ok) => setTimeout(ok, 1000));
    expect((await post("/clear", { path: root })).status).toBe(200);
    const after = (await testsRequest("/state", "GET", new URLSearchParams({ path: root }), "", undefined, ctx)).body as { runs: unknown[]; results: unknown[] };
    expect(after).toEqual({ runs: [], results: [], fileResults: [], coverage: [] } as never);
  });
});

describe("Run tests for my changes (F17 AC 6, 7)", () => {
  const changed = (files: unknown, mode?: string) => post("/run-changed", { path: root, files, ...(mode ? { mode } : {}) });
  test("a file outside the root, a bad list: 400; only lonely.ts (no linked test): 400 with the reason", async () => {
    for (const f of ["/etc/passwd", "../x.ts", "packages/shop/src/out/passwd"]) expect((await changed([f])).status).toBe(400);
    expect((await changed([])).status).toBe(400);
    expect((await changed("x")).status).toBe(400);
    const r = await changed(["packages/shop/src/lonely.ts"]);
    expect(r.status).toBe(400);
    expect(r.body).toEqual({ error: "No tests are linked to the changed files", unlinked: ["packages/shop/src/lonely.ts"] });
  });
  test("checkout.ts, fees.ts, Badge.tsx: one run of checkout.test.ts and Badge.test.tsx; fees.ts has no linked test", async () => {
    const r = await changed(["packages/shop/src/checkout.ts", "packages/shop/src/fees.ts", "packages/shop/src/Badge.tsx"], "coverage");
    expect(r.status).toBe(200);
    const body = r.body as { id: string; package: string; files?: string[]; more: string[]; unlinked: string[]; label: string };
    expect(body.package).toBe("packages/shop");
    expect(body.more).toEqual([]);
    expect(body.unlinked).toEqual(["packages/shop/src/fees.ts"]);
    expect(body.label).toBe("Tests for my changes (2 test files)");
    for (let i = 0; i < 50 && runningIn(root); i++) await new Promise((ok) => setTimeout(ok, 100));
    const state = (await testsRequest("/state", "GET", new URLSearchParams({ path: root }), "", undefined, ctx)).body as { results: { file: string; status: string }[] };
    const files = [...new Set(state.results.filter((x) => x.status !== "notRun").map((x) => x.file))].sort();
    expect(files).toEqual(["packages/shop/src/Badge.test.tsx", "packages/shop/src/checkout.test.ts"]);
  });
  test("files of shop and lcov: a run of shop, lcov answered in `more`; a changed test file runs itself", async () => {
    const r = await changed(["packages/shop/src/checkout.ts", "packages/lcov/src/b.ts"]);
    expect(r.status).toBe(200);
    expect((r.body as { package: string; more: string[] }).package).toBe("packages/shop");
    expect((r.body as { more: string[] }).more).toEqual(["packages/lcov"]);
    for (let i = 0; i < 50 && runningIn(root); i++) await new Promise((ok) => setTimeout(ok, 100));
    const t = await changed(["packages/shop/src/price.test.ts"]);
    expect((t.body as { label: string }).label).toBe("Tests for my changes (price.test.ts)");
    for (let i = 0; i < 50 && runningIn(root); i++) await new Promise((ok) => setTimeout(ok, 100));
  });
});

describe("watch mode's trigger (spec test-watch F4 AC 4.1, 4.3)", () => {
  const wait = async () => {
    for (let i = 0; i < 80 && runningIn(root); i++) await new Promise((ok) => setTimeout(ok, 100));
  };
  test('only "watch", only on run-changed, never a debug run: else 400', async () => {
    const files = ["packages/watch/src/watch-me.ts"];
    for (const body of [{ files, trigger: "manual" }, { files, trigger: true }, { files, trigger: "watch", mode: "debug" }]) expect((await post("/run-changed", { path: root, ...body })).status).toBe(400);
    expect((await post("/run", { path: root, scope: { package: "packages/watch" }, trigger: "watch" })).status).toBe(400);
  });
  test("a watch run is labelled Watch and carries trigger; without it nothing changes", async () => {
    await wait();
    const r = await post("/run-changed", { path: root, files: ["packages/watch/src/watch-me.ts"], trigger: "watch" });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ label: "Watch · watch-me.test.ts", trigger: "watch", files: ["packages/watch/src/watch-me.test.ts"], package: "packages/watch" });
    await wait();
    const plain = await post("/run-changed", { path: root, files: ["packages/watch/src/watch-me.ts"] });
    expect((plain.body as { label: string }).label).toBe("Tests for my changes (watch-me.test.ts)");
    expect("trigger" in (plain.body as object)).toBe(false);
    await wait();
  });
});

describe("a package with Playwright beside its unit runner (code review B1)", () => {
  const info = async () => (await testsRequest("", "GET", new URLSearchParams({ path: root, refresh: "1" }), "", undefined, ctx)).body as { packages: { dir: string; runner: string }[]; files: { file: string; package: string; e2e?: true }[] };
  test("both entries are listed; test files say which one they belong to", async () => {
    const i = await info();
    expect(i.packages.filter((p) => p.dir === "packages/mixed").map((p) => p.runner)).toEqual(["playwright", "fake"]);
    expect(i.files.find((f) => f.file === "packages/mixed/src/sum.test.ts")).toMatchObject({ package: "packages/mixed" });
    expect(i.files.find((f) => f.file === "packages/mixed/src/sum.test.ts")!.e2e).toBeUndefined();
    expect(i.files.find((f) => f.file === "packages/mixed/e2e/home.spec.ts")).toMatchObject({ package: "packages/mixed", e2e: true });
  });
  test("its unit tests run (the unit runner is picked); an e2e file says why it can't run", async () => {
    const r = await run({ package: "packages/mixed" });
    expect(r.status).toBe(200);
    expect((r.body as { runner: string; files: string[] }).runner).toBe("fake");
    expect((r.body as { files: string[] }).files).toEqual(["packages/mixed/src/sum.test.ts"]);
    await new Promise((ok) => setTimeout(ok, 800));
    await stopAllTestRuns(0);
    const e2e = await run({ package: "packages/mixed", files: ["packages/mixed/e2e/home.spec.ts"] });
    expect(e2e).toEqual({ status: 400, body: { error: "@playwright/test isn't installed here. Run install." } });
  });
  test("a test of an e2e file, by id, says why too (impl review R2), not \"refresh the tests\"", async () => {
    await info();
    const r = await run({ package: "packages/mixed", tests: ["packages/mixed/e2e/home.spec.ts::opens the home page"] });
    expect(r).toEqual({ status: 400, body: { error: "@playwright/test isn't installed here. Run install." } });
  });
});

describe("node --test and Playwright through their fakes (F0, F1, F2)", () => {
  const until = async (id: string) => {
    for (let i = 0; i < 200 && getRun(id)?.status === "running"; i++) await new Promise((ok) => setTimeout(ok, 25));
    return getRun(id)!;
  };
  const results = () => stateOf(root).results;
  test("node: run all → passed 3 · failed 1 · skipped 1, placed on their files, failure frame (AC1.2, AC1.4, AC1.7)", async () => {
    await idle();
    const r = await run({ package: "packages/node" });
    expect(r.status).toBe(200);
    const s = await until((r.body as { id: string }).id);
    expect(s.counts).toMatchObject({ passed: 3, failed: 1, skipped: 1 });
    expect(s.command).toContain("--test-reporter=junit");
    const bad = results().find((x) => x.titles.at(-1) === "bad two [fail]")!;
    expect(bad.file).toBe("packages/node/test/suite.test.mjs");
    expect(bad.errors![0]!.frames[0]).toMatchObject({ file: "packages/node/test/suite.test.mjs", line: 10, col: 5 });
    expect(results().some((x) => x.file === "packages/node/test/typed.test.mts" && x.status === "passed")).toBe(true);
  });
  test("node: one test → exactly --test-name-pattern=^suite A bad two \\[fail\\]$ (AC1.3); coverage from lcov (AC1.5)", async () => {
    await idle();
    const id = "packages/node/test/suite.test.mjs::suite A\u0000bad two [fail]";
    const r = await run({ package: "packages/node", tests: [id] });
    const s = await until((r.body as { id: string }).id);
    expect(s.command).toContain("'--test-name-pattern=^suite A bad two \\[fail\\]$'");
    expect(s.counts).toMatchObject({ failed: 1, total: 1 });
    await idle();
    const c = await run({ package: "packages/node" }, "coverage");
    const cs = await until((c.body as { id: string }).id);
    expect(cs.coverage).toBeTruthy();
  });
  test("playwright: run all live; flaky passes with a badge; skip; projects passed; the failure's code frame (AC2.2, AC2.5, AC2.6)", async () => {
    await idle();
    const r = await run({ package: "packages/pw", e2e: true, files: ["packages/pw/e2e/basket.spec.ts"], projects: ["firefox"] });
    expect(r.status).toBe(200);
    const s = await until((r.body as { id: string }).id);
    expect(s.runner).toBe("playwright");
    expect(s.command).toContain("--project=firefox");
    expect(s.counts).toMatchObject({ passed: 2, failed: 1, skipped: 1 });
    expect(results().find((x) => x.titles.at(-1) === "checkout [flaky]")).toMatchObject({ status: "passed", flaky: true });
    expect(results().find((x) => x.titles.at(-1) === "shows the total (EUR) [fail]")!.errors![0]!.message).toContain("toHaveText('Shop')");
  });
  test("playwright: one test → an escaped --grep and one worker (AC2.3); no browser → the install hint, nothing installed (AC2.7)", async () => {
    await idle();
    const r = await run({ package: "packages/pw", e2e: true, tests: ["packages/pw/e2e/basket.spec.ts::basket\u0000shows the total (EUR) [fail]"] });
    const s = await until((r.body as { id: string }).id);
    expect(s.command).toContain("'--grep=(?:^| )basket shows the total \\(EUR\\) \\[fail\\]$'");
    expect(s.command).toContain("--workers=1");
    await idle();
    const n = await run({ package: "packages/pw", e2e: true, files: ["packages/pw/e2e/setup.spec.ts"] });
    const ns = await until((n.body as { id: string }).id);
    expect(ns.installHint).toEqual({ command: "bunx playwright install chromium", why: "Browsers aren't installed for chromium" });
    // tester issue 1: the browser-missing state only, never a crash panel with the banner
    expect(ns.status).toBe("failed");
    expect(ns.note ?? "").not.toMatch(/[\u2500-\u257F]|crash/i);
  });
});

/** Every run of the project stopped and ended (stopAllTestRuns(0) doesn't wait for the close). */
async function idle() {
  await stopAllTestRuns(300);
  for (let i = 0; i < 100 && runningIn(root); i++) await new Promise((ok) => setTimeout(ok, 20));
}

describe("one run per project, even when two start at once (code review S1)", () => {
  test("two /run requests together: one starts, the other answers 409", async () => {
    await idle();
    const body = { package: "packages/shop", files: ["packages/shop/src/price.test.ts"] };
    const [a, b] = await Promise.all([run(body), run(body)]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect(stateOf(root).runs.filter((r) => r.status === "running").length).toBe(1);
    await idle();
  });
  test("two startTestRun calls together: the root is taken before the first await", async () => {
    await idle();
    const input = { root, pkg: { dir: "packages/shop", abs: join(root, "packages/shop"), runner: "fake" as const }, mode: "run" as const, label: "x", files: ["packages/shop/src/price.test.ts"], guard: { files: new Set(["packages/shop/src/price.test.ts"]) }, plan: { tests: [] } };
    const [a, b] = await Promise.all([startTestRun(input), startTestRun(input)]);
    expect([a, b].map((x) => ("id" in x ? "ok" : x.error)).sort()).toEqual(["A run is in progress", "ok"]);
    expect(stateOf(root).runs.filter((r) => r.status === "running").length).toBe(1);
    await idle();
  });
});

describe("a runner that can't be spawned (code review S2)", () => {
  test("the run ends crashed with the reason, and the next run can start", async () => {
    await idle();
    // a NUL in an argument: spawn throws at once
    const r = await startTestRun({ root, pkg: { dir: "", abs: tmp, runner: "vitest", entry: join(tmp, "vitest.mjs") }, mode: "run", label: "x", files: ["packages/shop/src/price.test.ts"], guard: { files: new Set(["packages/shop/src/price.test.ts"]) }, pattern: "a\0b" });
    expect(r).toHaveProperty("id");
    const s = getRun((r as { id: string }).id)!;
    expect(s.status).toBe("crashed");
    expect(s.note).toMatch(/null bytes/);
    expect(runningIn(root)).toBeUndefined();
    expect((await run({ package: "packages/shop", files: ["packages/shop/src/price.test.ts"] })).status).toBe(200);
    await idle();
  });
  test("a control character in a title never reaches the argv: the pattern escapes it", () => {
    const p = titlePattern([{ title: "nul\0x\ty" }]);
    // oxlint-disable-next-line no-control-regex -- deliberately matching control characters
    expect(p).not.toMatch(/[\0-\x1f]/);
    expect(new RegExp(p).test("nul\0x\ty")).toBe(true);
  });
});

describe("code review N6, N11", () => {
  test("refresh=0 reads the cache; refresh=1 reads the tests again", async () => {
    const get = async (q: Record<string, string>) => ((await testsRequest("", "GET", new URLSearchParams({ path: root, ...q }), "", undefined, ctx)).body as { files: { file: string }[] }).files.map((f) => f.file);
    await get({ refresh: "1" });
    writeFileSync(join(root, "packages/shop/src/later.test.ts"), 'it("later", () => {});');
    try {
      expect(await get({ refresh: "0" })).not.toContain("packages/shop/src/later.test.ts");
      expect(await get({ refresh: "1" })).toContain("packages/shop/src/later.test.ts");
    } finally {
      rmSync(join(root, "packages/shop/src/later.test.ts"));
      await get({ refresh: "1" });
    }
  });
  test("a fake debugEntry outside its package is not used", () => {
    const cfg = join(root, "packages/nocov/pv-fake.json");
    const was = readFileSync(cfg, "utf8");
    writeFileSync(cfg, JSON.stringify({ debugEntry: "../../../../etc/hosts" }));
    try {
      const plan = planRun(root, { info: { root, packages: [], files: [{ file: "packages/nocov/src/a.test.ts", package: "packages/nocov", tests: 1, sources: [], nodes: [] }], links: {} }, packages: [{ dir: "packages/nocov", abs: join(root, "packages/nocov"), runner: "fake", evidence: [], state: "ready", can: { run: true, debug: true, coverage: true, branches: true, live: true }, manager: "bun" }] }, { package: "packages/nocov" }, "debug", ctx.env);
      expect("plan" in plan && plan.plan?.debugEntry).toBeFalsy();
    } finally {
      writeFileSync(cfg, was);
    }
  });
});

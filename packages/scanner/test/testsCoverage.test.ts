import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type CoverageSnapshotInfo, type CoverageSummary, type FileCoverage, summaryOf } from "@pervidere/schema/coverage";
import type { TestRunEvent, TestRunSummary, TestsState } from "@pervidere/schema/tests";
import { testsRequest } from "../src/tests.ts";
import { hashOf, hashStats, parseLcov, readCoverageDir } from "../src/testsCoverage.ts";
import { clearAllCoverage, coverageDir, coverageSummary, deleteCoverage, fileCoverage, forgetCoverageMemory, listCoverage, loadCoverage, pinCoverage, saveCoverage } from "../src/testsCoverageStore.ts";
import { followTestRun, stopAllTestRuns } from "../src/testsRun.ts";

/*
 * Coverage on the server (F0 AC 6, F8, F11, A37): the parsers, the snapshot store with its caps and
 * modes, coverage runs of the fake runner, and the /api/tests/coverage* routes.
 */
const fixture = join(import.meta.dir, "../../fixtures/tests-app");
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-tests-cov-")));
const root = join(tmp, "proj");
const dataDir = join(tmp, "data");
const env = { ...process.env, PERVIDERE_FAKE_TESTS: "1" };
const ctx = { knownRoot: (d: string) => d === root, env, dataDir };

beforeAll(() => cpSync(fixture, root, { recursive: true }));
afterAll(async () => {
  await stopAllTestRuns(0);
  rmSync(tmp, { recursive: true, force: true });
});

async function run(scope: Record<string, unknown>, mode = "coverage"): Promise<{ summary: TestRunSummary; events: TestRunEvent[] }> {
  const r = await testsRequest("/run", "POST", new URLSearchParams(), "application/json", { path: root, scope, mode }, ctx);
  if (r.status !== 200) throw new Error(JSON.stringify(r.body));
  const events: TestRunEvent[] = [];
  const summary = await new Promise<TestRunSummary>((ok) =>
    followTestRun((r.body as TestRunSummary).id, 0, (e) => {
      events.push(e);
      if (e.type === "exit") ok(e.run);
    }),
  );
  return { summary, events };
}
const get = (sub: string, q: Record<string, string>) => testsRequest(sub, "GET", new URLSearchParams({ path: root, ...q }), "", undefined, ctx);
const post = (sub: string, body: Record<string, unknown>) => testsRequest(sub, "POST", new URLSearchParams(), "application/json", { path: root, ...body }, ctx);

describe("parsers (F8 AC 3, A25)", () => {
  test("bun's lcov: lines 8 / 15, functions 1 / 2, no branches; SF relative to the cwd", () => {
    const text = readFileSync(join(fixture, "packages/lcov/coverage.fake.lcov"), "utf8");
    const [one] = parseLcov(text, "/p/packages/lcov");
    expect(one!.abs).toBe("/p/packages/lcov/src/b.ts");
    const s = summaryOf({ file: "x", hash: "", ...one!.data });
    expect([s.lines, s.functions, s.branches]).toEqual([{ total: 15, covered: 8 }, { total: 2, covered: 1 }, null]);
  });
  test("a report's files outside the root and test files are dropped; paths become project-relative", () => {
    const dir = join(tmp, "rep");
    mkdirSync(dir, { recursive: true });
    const o = (path: string) => ({ path, statementMap: { 0: { start: { line: 1, column: 0 }, end: { line: 1, column: 5 } } }, fnMap: {}, branchMap: {}, s: { 0: 1 }, f: {}, b: {} });
    writeFileSync(join(dir, "coverage-final.json"), JSON.stringify({ a: o(join(root, "packages/shop/src/price.ts")), b: o("/elsewhere/x.ts"), c: o(join(root, "packages/shop/src/price.test.ts")) }));
    const r = readCoverageDir(dir, root, join(root, "packages/shop"), Date.now() + 1000);
    expect("files" in r && r.files.map((f) => f.file)).toEqual(["packages/shop/src/price.ts"]);
    expect("files" in r && r.files[0]!.hash.length).toBe(40);
    expect("files" in r && r.texts.get("packages/shop/src/price.ts")).toContain("export function price");
  });
  test("a source written after the run started: no text, no hash (wholly stale, A37)", () => {
    const dir = join(tmp, "rep");
    const r = readCoverageDir(dir, root, join(root, "packages/shop"), 0);
    expect("files" in r && r.files[0]!.hash).toBe("");
    expect("files" in r && r.texts.size).toBe(0);
  });
  test("a project opened through a symlink keeps its files (the runner reports real paths; code review S4)", () => {
    const dir = join(tmp, "rep-link");
    mkdirSync(dir, { recursive: true });
    const o = { path: join(root, "packages/shop/src/price.ts"), statementMap: { 0: { start: { line: 1, column: 0 }, end: { line: 1, column: 5 } } }, fnMap: {}, branchMap: {}, s: { 0: 1 }, f: {}, b: {} };
    writeFileSync(join(dir, "coverage-final.json"), JSON.stringify({ a: o }));
    const link = join(tmp, "proj-link");
    symlinkSync(root, link);
    const r = readCoverageDir(dir, link, join(link, "packages/shop"), Date.now() + 1000);
    expect("files" in r && r.files.map((f) => f.file)).toEqual(["packages/shop/src/price.ts"]);
  });
  test("no report: a note", () => {
    expect(readCoverageDir(join(tmp, "nothing"), root, root, 0)).toEqual({ note: "The runner wrote no coverage report" });
  });
});

describe("the store (F11 AC 1, A37)", () => {
  const sroot = join(tmp, "store-root");
  const data = join(tmp, "store-data");
  const info = (pkg = "p", at = 1) => ({ run: "r", root: sroot, package: pkg, at, scope: { label: "all tests in p", key: "all" }, runner: "fake" as const, provider: "v8" as const });
  const file = { file: "p/a.ts", hash: "x", provider: "v8" as const, s: [{ at: [1, 0, 1, null] as [number, number, number, null], n: 1 }], f: [], b: [] };
  beforeAll(() => mkdirSync(sroot, { recursive: true }));
  test("written and read back equal, after a restart too; modes 0700 / 0600", () => {
    const a = saveCoverage(data, sroot, info(), [file], { "p/a.ts": "const a = 1;\n" });
    forgetCoverageMemory();
    const back = loadCoverage(data, sroot, a.id)!;
    expect(back.info).toEqual(a);
    expect(back.files).toEqual([file]);
    expect(back.texts).toEqual({ "p/a.ts": "const a = 1;\n" });
    const dir = coverageDir(data, sroot);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(statSync(join(dir, `${a.id}.json`)).mode & 0o777).toBe(0o600);
    expect(statSync(join(dir, "index.json")).mode & 0o777).toBe(0o600);
    expect(readdirSync(dir).some((n) => n.endsWith(".tmp"))).toBe(false);
  });
  test("the 11th unpinned snapshot of a package drops the oldest and its file; a pinned one survives", () => {
    deleteCoverage(data, sroot, "all");
    const first = saveCoverage(data, sroot, info("p", 1), [file], {});
    const pinned = saveCoverage(data, sroot, info("p", 2), [file], {});
    expect("id" in pinCoverage(data, sroot, pinned.id, "main")).toBe(true);
    for (let i = 3; i <= 12; i++) saveCoverage(data, sroot, info("p", i), [file], {});
    const ids = listCoverage(data, sroot).map((x) => x.id);
    expect(ids).toContain(pinned.id);
    expect(ids).not.toContain(first.id);
    expect(ids.length).toBe(11);
    expect(existsSync(join(coverageDir(data, sroot), `${first.id}.json`))).toBe(false);
    // other packages have their own count
    saveCoverage(data, sroot, info("q", 13), [file], {});
    expect(listCoverage(data, sroot).length).toBe(12);
  });
  test("over 20 MB: kept without texts; over the root cap: oldest unpinned go", () => {
    deleteCoverage(data, sroot, "all");
    const big = saveCoverage(data, sroot, info(), [file], { "p/a.ts": "x".repeat(2000) }, { textsMax: 1000 });
    expect(big.texts).toBe(false);
    expect(loadCoverage(data, sroot, big.id)!.texts).toBeUndefined();
    const a = saveCoverage(data, sroot, info("p", 5), [file], {}, { rootMax: 10_000 });
    const b = saveCoverage(data, sroot, info("q", 6), [file], {}, { rootMax: 400 });
    const ids = listCoverage(data, sroot).map((x) => x.id);
    expect(ids).toContain(b.id);
    expect(ids).not.toContain(a.id);
  });
  test("at most 5 pinned per package", () => {
    deleteCoverage(data, sroot, "all");
    const xs = Array.from({ length: 6 }, (_, i) => saveCoverage(data, sroot, info("p", i), [file], {}));
    for (const x of xs.slice(0, 5)) expect("id" in pinCoverage(data, sroot, x.id, `k${x.at}`)).toBe(true);
    expect(pinCoverage(data, sroot, xs[5]!.id, "six")).toEqual({ error: "At most 5 kept runs per package: unpin one first" });
  });
  test("stale by content: the file found in the snapshot first, then its hash compared", () => {
    deleteCoverage(data, sroot, "all");
    mkdirSync(join(sroot, "p"), { recursive: true });
    writeFileSync(join(sroot, "p/a.ts"), "const a = 1;\n");
    const hash = new Bun.CryptoHasher("sha1").update("const a = 1;\n").digest("hex");
    saveCoverage(data, sroot, info(), [{ ...file, hash }], { "p/a.ts": "const a = 1;\n" });
    expect(fileCoverage(data, sroot, "p/a.ts")!.stale).toBe(false);
    writeFileSync(join(sroot, "p/a.ts"), "const a = 2;\n");
    const fc = fileCoverage(data, sroot, "p/a.ts")!;
    // the changed line can't be placed: nothing of the run lands on it (B1)
    expect([fc.stale, fc.text, fc.staleLines, fc.data.s]).toEqual([true, "const a = 2;\n", [1], []]);
    expect(fileCoverage(data, sroot, "p/none.ts")).toBeUndefined();
  });
  const two = "const a = 1;\nconst b = a + 1;\nexport { b };\n";
  const sha = (t: string) => new Bun.CryptoHasher("sha1").update(t).digest("hex");
  const twoData = { file: "p/b.ts", hash: sha(two), provider: "v8" as const, s: [{ at: [1, 0, 1, 12] as [number, number, number, number], n: 1 }, { at: [2, 0, 2, 16] as [number, number, number, number], n: 0 }], f: [], b: [] };
  test("a file saved since the run: its data comes placed on the file as it is now, the new lines stale (code review B1)", () => {
    deleteCoverage(data, sroot, "all");
    writeFileSync(join(sroot, "p/b.ts"), `// a note\n// another\n${two}`);
    saveCoverage(data, sroot, info(), [twoData], { "p/b.ts": two });
    const fc = fileCoverage(data, sroot, "p/b.ts")!;
    expect(fc.stale).toBe(true);
    expect(fc.staleLines).toEqual([1, 2]);
    expect(fc.data.s.map((x) => [x.at[0], x.n])).toEqual([
      [3, 1],
      [4, 0],
    ]);
    expect(fc.text).toBe(`// a note\n// another\n${two}`);
    // the summary's numbers stay the run's, marked from before your edits
    expect(coverageSummary(data, sroot, listCoverage(data, sroot)[0]!.id)!.files[0]).toMatchObject({ stale: true, statements: { total: 2, covered: 1 } });
  });
  test("raw (F18): the run's own ranges and text, not placed on the file now; the summary row carries the hash", () => {
    deleteCoverage(data, sroot, "all");
    writeFileSync(join(sroot, "p/b.ts"), `// a note\n${two}`);
    const info0 = saveCoverage(data, sroot, info(), [twoData], { "p/b.ts": two });
    const fc = fileCoverage(data, sroot, "p/b.ts", undefined, true)!;
    expect([fc.raw, fc.stale, fc.text, fc.staleLines, fc.data.s.map((x) => x.at[0])]).toEqual([true, true, two, undefined, [1, 2]]);
    expect(coverageSummary(data, sroot, info0.id)!.files[0]!.hash).toBe(sha(two));
    const bare = saveCoverage(data, sroot, info("p", 9), [twoData], {});
    const none = fileCoverage(data, sroot, "p/b.ts", bare.id, true)!;
    expect([none.raw, none.text, none.data.s.length]).toEqual([true, undefined, 2]);
  });
  test("a stale file without the run's text: nothing placed, every line with text stale (B1)", () => {
    deleteCoverage(data, sroot, "all");
    writeFileSync(join(sroot, "p/b.ts"), `// a note\n${two}`);
    saveCoverage(data, sroot, info(), [twoData], {});
    const fc = fileCoverage(data, sroot, "p/b.ts")!;
    expect([fc.stale, fc.data.s.length, fc.staleLines]).toEqual([true, 0, [1, 2, 3, 4]]);
  });
  test("CRLF: a CRLF file changed since the run maps its unchanged lines (code review S2)", () => {
    deleteCoverage(data, sroot, "all");
    const crlf = two.split("\n").join("\r\n");
    writeFileSync(join(sroot, "p/b.ts"), `// a note\r\n${crlf}`);
    saveCoverage(data, sroot, info(), [{ ...twoData, hash: sha(crlf) }], { "p/b.ts": crlf });
    const fc = fileCoverage(data, sroot, "p/b.ts")!;
    expect([fc.staleLines, fc.data.s.map((x) => x.at[0]), fc.text]).toEqual([[1], [2, 3], `// a note\n${two}`]);
  });
  test("a malformed snapshot file on disk is not a 500 (code review N6)", () => {
    deleteCoverage(data, sroot, "all");
    const a = saveCoverage(data, sroot, info(), [twoData], {});
    forgetCoverageMemory();
    writeFileSync(join(coverageDir(data, sroot), `${a.id}.json`), JSON.stringify({ info: a }));
    expect(loadCoverage(data, sroot, a.id)).toBeUndefined();
    expect(fileCoverage(data, sroot, "p/b.ts")).toBeUndefined();
    expect(coverageSummary(data, sroot, a.id)).toBeUndefined();
  });
  test("the root cap counts bytes, not characters (code review N5)", () => {
    deleteCoverage(data, sroot, "all");
    const wide = { "p/a.ts": "ą".repeat(300) };
    const a0 = saveCoverage(data, sroot, info("p", 1), [file], {});
    const b0 = saveCoverage(data, sroot, info("q", 2), [file], wide);
    const sizeA = statSync(join(coverageDir(data, sroot), `${a0.id}.json`)).size;
    const charsB = statSync(join(coverageDir(data, sroot), `${b0.id}.json`)).size - 300;
    deleteCoverage(data, sroot, "all");
    const a = saveCoverage(data, sroot, info("p", 1), [file], {});
    saveCoverage(data, sroot, info("q", 2), [file], wide, { rootMax: sizeA + charsB + 100 });
    expect(listCoverage(data, sroot).some((x) => x.id === a.id)).toBe(false);
  });
  test("a snapshot file the index never got (a crash between the two writes) is collected (N5)", () => {
    deleteCoverage(data, sroot, "all");
    const a = saveCoverage(data, sroot, info(), [file], {});
    const dir = coverageDir(data, sroot);
    const orphan = join(dir, "cov-orphan-0000.json");
    writeFileSync(orphan, "{}");
    const old = new Date(Date.now() - 10 * 60_000);
    utimesSync(orphan, old, old);
    forgetCoverageMemory();
    expect(listCoverage(data, sroot).map((x) => x.id)).toEqual([a.id]);
    expect(existsSync(orphan)).toBe(false);
    expect(existsSync(join(dir, `${a.id}.json`))).toBe(true);
  });
  test("hashes are cached by the file's mtime, size and inode: a save-time summary doesn't re-read unchanged files (code review S11)", () => {
    const f = join(sroot, "p/h.ts");
    writeFileSync(f, "const h = 1;\n");
    const old = new Date(Date.now() - 60_000);
    utimesSync(f, old, old);
    const r0 = hashStats.reads;
    const h = hashOf(f);
    const reads = hashStats.reads;
    expect(reads).toBe(r0 + 1);
    expect(hashOf(f)).toBe(h);
    expect(hashStats.reads).toBe(reads);
    writeFileSync(f, "const h = 2;\n");
    expect(hashOf(f)).not.toBe(h);
  });
  test("Clear user data: every project's coverage goes (code review S6)", () => {
    const other = join(tmp, "store-root-2");
    mkdirSync(other, { recursive: true });
    saveCoverage(data, sroot, info(), [file], {});
    saveCoverage(data, other, { ...info(), root: other }, [file], {});
    clearAllCoverage(data);
    expect(existsSync(join(data, "coverage"))).toBe(false);
    expect(listCoverage(data, sroot)).toEqual([]);
    expect(listCoverage(data, other)).toEqual([]);
  });
});

describe("coverage runs of the fake (F0 AC 6, F8, F11)", () => {
  let all: CoverageSnapshotInfo;
  test("all of shop: Badge.tsx b[3] = [1, 0], the scope label, a coverage event before the exit", async () => {
    // boom.test.ts crashes the fake; as vitest with reportOnFailure, the report of what ran is kept
    const { summary: s2, events: e2 } = await run({ package: "packages/shop" });
    expect(s2.status).toBe("crashed");
    const cov = e2.find((e) => e.type === "coverage");
    expect(cov?.type === "coverage" && cov.seq < e2.at(-1)!.seq).toBe(true);
    all = (cov as { snapshot: CoverageSnapshotInfo }).snapshot;
    expect(s2.coverage).toBe(all.id);
    expect(all.scope).toEqual({ label: "all tests in shop", key: "all" });
    expect(all.provider).toBe("v8");
    expect(all.files).toBe(4);
    expect(all.total.statements).toEqual({ total: 22, covered: 13 });
    expect(all.total.branches).toEqual({ total: 30, covered: 19 });
    const badge = (await get("/coverage", { file: "packages/shop/src/Badge.tsx" })).body as FileCoverage;
    expect(badge.data.b![3]!.arms.map((a) => a.n)).toEqual([1, 0]);
    expect(badge.stale).toBe(false);
    const three = await run({ package: "packages/shop", files: ["packages/shop/src/price.test.ts", "packages/shop/src/Badge.test.tsx", "packages/shop/src/checkout.test.ts"] });
    expect(three.summary.status).toBe("failed");
    expect(listCoverage(dataDir, root)[0]!.scope.label).toBe("from 3 test files");
  });
  test("un-skipping the [cov:admin] test: the next run writes [2, 1] (run B)", async () => {
    const f = join(root, "packages/shop/src/Badge.test.tsx");
    writeFileSync(f, readFileSync(f, "utf8").replace("it.skip(", "it("));
    await get("", { refresh: "1" });
    await run({ package: "packages/shop", files: ["packages/shop/src/Badge.test.tsx"] });
    const badge = (await get("/coverage", { file: "packages/shop/src/Badge.tsx" })).body as FileCoverage;
    expect(badge.data.b![3]!.arms.map((a) => a.n)).toEqual([2, 1]);
  });
  test("price.test.ts alone holds price.ts only; labelled from price.test.ts", async () => {
    const { summary } = await run({ package: "packages/shop", files: ["packages/shop/src/price.test.ts"] });
    const snap = listCoverage(dataDir, root)[0]!;
    expect(snap.id).toBe(summary.coverage!);
    expect(snap.scope.label).toBe("from price.test.ts");
    // Run again runs the same files (code review S7)
    expect(snap.scope.files).toEqual(["packages/shop/src/price.test.ts"]);
    const s = (await get("/coverage/summary", { snapshot: snap.id })).body as CoverageSummary;
    expect(s.files.map((r) => r.file)).toEqual(["packages/shop/src/price.ts"]);
    expect(s.files[0]!.missing).toEqual({ lines: 4, branches: 4, functions: 1 });
    // the newest of the package is what the views use: Badge isn't in it (not measured)
    expect((await get("/coverage", { file: "packages/shop/src/Badge.tsx" })).status).toBe(404);
    expect((await get("/coverage", { file: "packages/shop/src/Badge.tsx", snapshot: all.id })).status).toBe(200);
  });
  test("/state carries the newest summary per package, after a restart too (F11 AC 2)", async () => {
    forgetCoverageMemory();
    const st = (await get("/state", {})).body as TestsState;
    expect(st.coverage?.map((c) => c.snapshot.scope.label)).toEqual(["from price.test.ts"]);
    expect(((await get("/coverage/snapshots", {})).body as CoverageSnapshotInfo[]).length).toBe(4);
  });
  test("a listener that throws doesn't keep the run from ending (code review N8)", async () => {
    const r = await testsRequest("/run", "POST", new URLSearchParams(), "application/json", { path: root, scope: { package: "packages/shop", files: ["packages/shop/src/price.test.ts"] }, mode: "coverage" }, ctx);
    const id = (r.body as TestRunSummary).id;
    followTestRun(id, 0, (e) => {
      if (e.type === "coverage") throw new Error("a closed stream");
    });
    const end = await new Promise<TestRunSummary>((ok) =>
      followTestRun(id, 0, (e) => {
        if (e.type === "exit") ok(e.run);
      }),
    );
    expect(end.status).toBe("failed");
    expect(end.coverage).toBeDefined();
  });
  test("lcov package: lines, no branches", async () => {
    await run({ package: "packages/lcov" });
    const fc = (await get("/coverage", { file: "packages/lcov/src/b.ts" })).body as FileCoverage;
    expect(fc.data.provider).toBe("lcov");
    expect(fc.data.b).toBeNull();
  });
  test("the missing provider: the run ends failed with the note, no snapshot (F8 AC 7)", async () => {
    const before = listCoverage(dataDir, root).length;
    const { summary } = await run({ package: "packages/nocov" });
    expect(summary.status).toBe("failed");
    expect(summary.note).toContain("@vitest/coverage-v8 isn't installed");
    expect(summary.coverage).toBeUndefined();
    expect(listCoverage(dataDir, root).length).toBe(before);
  });
  test("nothing is written into the project (F8 AC 9, F11 AC 9)", () => {
    const walk = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (e.name === "coverage" ? [join(d, e.name)] : walk(join(d, e.name))) : []));
    expect(walk(root)).toEqual([]);
    expect(existsSync(coverageDir(dataDir, root))).toBe(true);
  });
});

describe("coverage routes' gates (F11 AC 8)", () => {
  test("snapshot ids: shape and this root's own", async () => {
    expect((await get("/coverage/summary", { snapshot: "../x" })).status).toBe(400);
    expect((await get("/coverage/summary", { snapshot: "cov-not-mine-123" })).status).toBe(400);
    expect((await get("/coverage", { file: "packages/shop/src/price.ts", snapshot: "a/b" })).status).toBe(400);
    expect((await get("/coverage/summary", {})).status).toBe(400);
  });
  test("files: relative, inside, at most 200", async () => {
    expect((await get("/coverage", { file: "../x.ts" })).status).toBe(400);
    expect((await get("/coverage", { file: "/etc/passwd" })).status).toBe(400);
    expect((await post("/coverage/files", { files: Array.from({ length: 201 }, (_, i) => `f${i}.ts`) })).status).toBe(400);
    const ok = await post("/coverage/files", { files: ["packages/shop/src/price.ts", "packages/shop/src/lonely.ts"] });
    expect(ok.status).toBe(200);
    expect((ok.body as FileCoverage[]).map((f) => f.data.file)).toEqual(["packages/shop/src/price.ts"]);
    expect((await post("/coverage/files", { files: ["packages/shop/src/price.ts"], raw: "yes" })).status).toBe(400);
    const raw = await post("/coverage/files", { files: ["packages/shop/src/price.ts"], raw: true });
    expect((raw.body as FileCoverage[]).map((f) => [f.data.file, f.raw])).toEqual([["packages/shop/src/price.ts", true]]);
  });
  test("pin: a 41-character name 400, a control character 400, null unpins; delete", async () => {
    const id = listCoverage(dataDir, root)[0]!.id;
    expect((await post("/coverage/pin", { snapshot: id, name: "x".repeat(41) })).status).toBe(400);
    expect((await post("/coverage/pin", { snapshot: id, name: "a\u0007b" })).status).toBe(400);
    const pinned = await post("/coverage/pin", { snapshot: id, name: "main" });
    expect((pinned.body as CoverageSnapshotInfo).pinned).toBe("main");
    expect(((await post("/coverage/pin", { snapshot: id, name: null })).body as CoverageSnapshotInfo).pinned).toBeUndefined();
    expect((await post("/coverage/delete", { snapshot: "nope-nope-nope" })).status).toBe(400);
    expect((await post("/coverage/delete", { snapshot: id })).status).toBe(200);
    expect(listCoverage(dataDir, root).some((x) => x.id === id)).toBe(false);
  });
  test("clear-all needs no project path and clears every root (code review S6)", async () => {
    expect(listCoverage(dataDir, root).length).toBeGreaterThan(0);
    const r = await testsRequest("/coverage/clear-all", "POST", new URLSearchParams(), "application/json", {}, ctx);
    expect(r.status).toBe(200);
    expect(listCoverage(dataDir, root)).toEqual([]);
    expect(existsSync(join(dataDir, "coverage"))).toBe(false);
    expect((await testsRequest("/coverage/clear-all", "GET", new URLSearchParams(), "", undefined, ctx)).status).toBe(405);
  });
  test("an unknown root is 403 on GET too", async () => {
    const r = await testsRequest("/coverage/snapshots", "GET", new URLSearchParams({ path: "/nope" }), "", undefined, ctx);
    expect(r.status).toBe(403);
  });
  test("vitest without its provider: 409 with the command, nothing spawned (F8 AC 7)", async () => {
    const vt = join(root, "packages/vt");
    mkdirSync(join(vt, "node_modules/vitest"), { recursive: true });
    writeFileSync(join(vt, "node_modules/vitest/package.json"), JSON.stringify({ name: "vitest", version: "5.1.2", bin: { vitest: "vitest.mjs" } }));
    writeFileSync(join(vt, "node_modules/vitest/vitest.mjs"), "");
    await get("", { refresh: "1" });
    const r = await post("/run", { scope: { package: "packages/vt" }, mode: "coverage" });
    expect(r.status).toBe(409);
    expect(r.body).toMatchObject({ error: "coverage-provider", provider: "@vitest/coverage-v8", package: "packages/vt" });
    expect(String((r.body as { install?: string }).install)).toContain("@vitest/coverage-v8@5.1.2");
    rmSync(join(vt, "node_modules"), { recursive: true, force: true });
    utimesSync(vt, new Date(), new Date());
  });
});

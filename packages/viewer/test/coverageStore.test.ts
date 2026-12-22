import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import type { Snapshot } from "@pervidere/schema";
import type { CoverageSnapshotInfo, CoverageSummary, FileCoverage } from "@pervidere/schema/coverage";
import { againScope, clearAllCoverage, ensureFiles, fileCoverageOf, onCoverageSnapshot, onFilesChanged, rowFor, showSnapshot, useCoverage } from "../src/lib/coverage.ts";
import { useExplorer } from "../src/store.ts";



/*
 * The coverage store's races and requests (code review S1, S6, S7, S8, S11, N4, N11): a fake fetch
 * whose answers come back when the test says.
 */
const ROOT = "/p";
const info = (id: string, at: number, extra: Partial<CoverageSnapshotInfo> = {}): CoverageSnapshotInfo =>
  ({ id, run: "r", root: ROOT, package: "pkg", at, scope: { label: "all tests in pkg", key: "all" }, runner: "fake", provider: "v8", total: {} as never, files: 1, texts: true, ...extra }) as CoverageSnapshotInfo;
const sum = (id: string, at: number): CoverageSummary => ({ snapshot: info(id, at), files: [{ file: "pkg/a.ts", statements: { total: 1, covered: 1 }, lines: { total: 1, covered: 1 }, functions: { total: 0, covered: 0 }, branches: null }] });

interface Call {
  url: string;
  body?: Record<string, unknown>;
  answer: (status: number, body: unknown) => void;
}
let all: Call[] = [];
/** Only the coverage store's requests (other stores react to the project too). */
let calls: Call[] = [];
const realFetch = globalThis.fetch;
// the store's state before these tests, put back after (other test files share this process)
let before: { snapshot: unknown; notify: unknown };
beforeAll(() => {
  const s = useExplorer.getState();
  before = { snapshot: s.snapshot, notify: s.notify };
});
afterAll(() => {
  useExplorer.setState(before as never);
  useCoverage.setState({ summaries: {}, picked: {}, snapshots: [], files: {} });
});
const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  all = [];
  calls = [];
  globalThis.fetch = ((url: string, init?: RequestInit) =>
    new Promise<Response>((ok) => {
      const c = { url, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}), answer: (status: number, body: unknown) => ok(new Response(JSON.stringify(body), { status })) };
      all.push(c);
      if (url.startsWith("/api/tests")) calls.push(c);
      else c.answer(404, { error: "not in this test" });
    })) as unknown as typeof fetch;
  useExplorer.setState({ snapshot: { rootDir: ROOT, nodes: {}, edges: [] } as unknown as Snapshot });
  useCoverage.setState({ summaries: {}, picked: {}, snapshots: [], files: {} });
});
afterEach(() => {
  globalThis.fetch = realFetch;
});
const answerAll = (pred: (c: Call) => boolean, status: number, body: unknown) => {
  for (const c of calls.filter(pred)) c.answer(status, body);
};

describe("which run shows (S8)", () => {
  test("answers out of order: the newest request wins", async () => {
    const older = showSnapshot("cov-old-00000");
    const newer = showSnapshot("cov-new-00000");
    const [a, b] = calls.filter((c) => c.url.includes("/summary"));
    b!.answer(200, sum("cov-new-00000", 2));
    await flush();
    a!.answer(200, sum("cov-old-00000", 1));
    answerAll((c) => c.url.includes("/snapshots"), 200, []);
    await Promise.all([older, newer]);
    expect(useCoverage.getState().summaries.pkg?.snapshot.id).toBe("cov-new-00000");
  });
  test("a save re-reads the old run while a new run's answer is on the way: the new run stays shown", async () => {
    useCoverage.setState({ summaries: { pkg: sum("cov-old-00000", 1) } });
    onCoverageSnapshot(info("cov-new-00000", 2));
    // the save comes after the run ended, its re-read answers last
    const reread = showSnapshot("cov-old-00000", false, true);
    const [n, o] = calls.filter((c) => c.url.includes("/summary"));
    n!.answer(200, sum("cov-new-00000", 2));
    await flush();
    o!.answer(200, sum("cov-old-00000", 1));
    answerAll((c) => c.url.includes("/snapshots"), 200, []);
    await reread;
    await flush();
    expect(useCoverage.getState().summaries.pkg?.snapshot.id).toBe("cov-new-00000");
  });
  test("a replayed coverage event of the run already shown (or an older one) keeps the picked run", async () => {
    useCoverage.setState({ summaries: { pkg: sum("cov-pick-0000", 5) }, picked: { pkg: "cov-pick-0000" } });
    onCoverageSnapshot(info("cov-old-00000", 3));
    onCoverageSnapshot(info("cov-pick-0000", 5));
    await flush();
    expect(calls.filter((c) => c.url.includes("/summary"))).toEqual([]);
    expect(useCoverage.getState().picked.pkg).toBe("cov-pick-0000");
  });
  test("a picked run gone by retention: the package falls back to its newest run, without a toast (N11)", async () => {
    let notes = 0;
    useExplorer.setState({ notify: () => void notes++ } as never);
    useCoverage.setState({ summaries: { pkg: sum("cov-gone-0000", 1) }, picked: { pkg: "cov-gone-0000" } });
    const p = showSnapshot("cov-gone-0000", true, true);
    calls[0]!.answer(400, { error: "Not a coverage run of this project" });
    await flush();
    await flush();
    answerAll((c) => c.url.includes("/snapshots"), 200, [info("cov-newest-00", 9)]);
    await flush();
    await flush();
    answerAll((c) => c.url.includes("/summary") && c.url.includes("cov-newest-00"), 200, sum("cov-newest-00", 9));
    await flush();
    answerAll((c) => c.url.includes("/snapshots"), 200, [info("cov-newest-00", 9)]);
    await p;
    await flush();
    expect(useCoverage.getState().summaries.pkg?.snapshot.id).toBe("cov-newest-00");
    expect(useCoverage.getState().picked.pkg).toBeUndefined();
    expect(notes).toBe(0);
  });
});

describe("file data fetched while the file changes (S1)", () => {
  test("an answer for a file saved while it was in flight is dropped (asked again later)", async () => {
    useCoverage.setState({ summaries: { pkg: sum("cov-a-000000", 1) } });
    const p = ensureFiles(["pkg/a.ts"]);
    onFilesChanged(["pkg/a.ts"]);
    const fc: FileCoverage = { snapshot: "cov-a-000000", data: { file: "pkg/a.ts", hash: "h", provider: "v8", s: [], f: [], b: [] }, stale: false };
    calls.find((c) => c.url.includes("/coverage/files"))!.answer(200, [fc]);
    await p;
    expect(fileCoverageOf("pkg/a.ts")).toBeUndefined();
  });
  test("saves in a burst read the shown run once (S11: debounced)", async () => {
    useCoverage.setState({ summaries: { pkg: sum("cov-a-000000", 1) } });
    onFilesChanged(["pkg/a.ts"]);
    onFilesChanged(["pkg/a.ts"]);
    onFilesChanged(["pkg/a.ts"]);
    await new Promise((r) => setTimeout(r, 400));
    expect(calls.filter((c) => c.url.includes("/summary")).length).toBe(1);
  });
});

describe("requests (S6, S7)", () => {
  test("Clear user data clears every project's coverage, with no project open", async () => {
    useExplorer.setState({ snapshot: undefined });
    const p = clearAllCoverage();
    expect(calls.map((c) => [c.url, c.body])).toEqual([["/api/tests/coverage/clear-all", {}]]);
    calls[0]!.answer(200, { ok: true });
    await p;
  });
  test("Run again runs the shown run's own scope: its files, or the whole package", () => {
    const of = (scope: CoverageSnapshotInfo["scope"]) => againScope({ snapshot: info("cov-x-000000", 1, { scope }), files: [] });
    expect(of({ label: "from price.test.ts", key: "k", files: ["pkg/price.test.ts"] })).toEqual({ package: "pkg", files: ["pkg/price.test.ts"] });
    expect(of({ label: "from 2 tests", key: "k", files: ["pkg/a.test.ts"], tests: ["pkg/a.test.ts > t"] })).toEqual({ package: "pkg", files: ["pkg/a.test.ts"], tests: ["pkg/a.test.ts > t"] });
    expect(of({ label: "all tests in pkg", key: "all" })).toEqual({ package: "pkg" });
  });
  test("rowFor finds a file's row through a per-summary index (N4)", () => {
    const s = sum("cov-a-000000", 1);
    const st = { summaries: { pkg: s } };
    expect(rowFor("pkg/a.ts", st)).toBe(s.files[0]);
    expect(rowFor("pkg/b.ts", st)).toBeUndefined();
  });
});

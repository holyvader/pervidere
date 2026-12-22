import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { GitCommit, GitRefs } from "@pervidere/schema";
import { cancelRefresh, goTo, loadDetails, loadFlow, loadMore, loadToEnd, openGitLog, refresh, requestRefresh, resetGitLog, useGitLog } from "../src/lib/gitLog.ts";

/* The Git panel's store against a fake server (code review B3, S1, S3, S4, N10). */

// a minimal localStorage (bun has none)
const store = new Map<string, string>();
(globalThis as { localStorage?: unknown }).localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, String(v)),
  removeItem: (k: string) => void store.delete(k),
  clear: () => store.clear(),
};

const S = (n: number) => n.toString(16).padStart(40, "0");
const commit = (n: number, parent?: number): GitCommit => ({ sha: S(n), parents: parent === undefined ? [] : [S(parent)], author: "A", email: "a@a", authorDate: "2026-01-01T00:00:00Z", commitDate: "2026-01-01T00:00:00Z", subject: `c${n}` });
/** A straight history, newest first: top … 1. */
const history = (top: number) => Array.from({ length: top }, (_, i) => commit(top - i, top - i - 1 > 0 ? top - i - 1 : undefined));

const refsOf = (fp: string, extra: Partial<GitRefs> = {}): GitRefs =>
  ({
    repo: { root: "/r", head: S(1), branch: "main" },
    head: { sha: S(1), branch: "main" },
    local: [{ name: "main", ref: "refs/heads/main", sha: S(1), remote: false, subject: "", date: "", current: true }],
    remote: [],
    tags: [{ name: "v1", sha: S(1), annotated: false }],
    fingerprint: fp,
    ...extra,
  }) as GitRefs;

type Route = (sp: URLSearchParams) => { status?: number; body: unknown } | Promise<{ status?: number; body: unknown }>;
let routes: Record<string, Route> = {};
let calls: string[] = [];
const realFetch = globalThis.fetch;
const tick = (ms = 0) => new Promise((ok) => setTimeout(ok, ms));
async function until(f: () => boolean, ms = 2000) {
  for (let t = 0; t < ms / 10 && !f(); t++) await tick(10);
}

/** /log answering pages of `list` (skip / limit), with fingerprint `fp`. */
const logOf = (list: () => GitCommit[], fp: () => string): Route => (sp) => {
  const skip = Number(sp.get("skip") ?? 0);
  const limit = Number(sp.get("limit") ?? 200);
  if (sp.get("fp") && sp.get("fp") !== fp() && skip > 0) return { body: { commits: [], more: false, fingerprint: fp(), filtered: false, stale: true } };
  const all = list();
  return { body: { commits: all.slice(skip, skip + limit), more: skip + limit < all.length, fingerprint: fp(), filtered: false } };
};

beforeEach(() => {
  resetGitLog();
  store.clear();
  calls = [];
  routes = {
    tools: () => ({ body: { auto: "git" } }),
    requests: () => ({ body: { requests: [] } }),
  };
  globalThis.fetch = (async (input: string) => {
    const url = new URL(String(input), "http://x");
    const route = url.pathname.replace(/^\/api\/git\//, "");
    calls.push(`${route}?${url.searchParams}`);
    const r = routes[route];
    const a = r ? await r(url.searchParams) : { status: 404, body: { error: "no route" } };
    return new Response(JSON.stringify(a.body), { status: a.status ?? 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
});
afterEach(() => {
  cancelRefresh();
  resetGitLog();
  globalThis.fetch = realFetch;
});

describe("a saved branch filter whose ref is gone (code review B3)", () => {
  const badRef: Route = (sp) => (sp.getAll("ref").includes("refs/heads/gone") ? { body: { commits: [], more: false, fingerprint: "", filtered: false, error: "fatal: bad revision 'refs/heads/gone'", code: "bad_ref", ref: "refs/heads/gone" } } : logOf(() => history(3), () => "f1")(sp));
  test("a ref missing from /refs is dropped before the log is read; the saved filter forgets it", async () => {
    store.set("pervidere.gitLog.filters:/r", JSON.stringify({ refs: ["refs/heads/gone", "refs/heads/main"] }));
    routes.refs = () => ({ body: refsOf("f1") });
    routes.log = badRef;
    openGitLog("/r");
    await until(() => useGitLog.getState().phase === "ready" || useGitLog.getState().phase === "error");
    expect(useGitLog.getState().phase).toBe("ready");
    expect(useGitLog.getState().filters.refs).toEqual(["refs/heads/main"]);
    expect(JSON.parse(store.get("pervidere.gitLog.filters:/r")!)).toEqual({ refs: ["refs/heads/main"] });
    expect(calls.filter((c) => c.startsWith("log?")).every((c) => !c.includes("gone"))).toBe(true);
  });
  test("a sha and HEAD are kept; the server's bad_ref answer drops a ref /refs still listed (a truncated list)", async () => {
    store.set("pervidere.gitLog.filters:/r", JSON.stringify({ refs: ["refs/heads/gone", S(1), "HEAD"] }));
    routes.refs = () => ({ body: refsOf("f1", { truncated: { local: true } }) });
    routes.log = badRef;
    openGitLog("/r");
    await until(() => useGitLog.getState().phase === "ready" || useGitLog.getState().phase === "error");
    expect(useGitLog.getState().phase).toBe("ready");
    expect(useGitLog.getState().filters.refs).toEqual([S(1), "HEAD"]);
    expect(useGitLog.getState().commits.length).toBe(3);
  });
});

describe("a background refresh keeps what is loaded (code review S1)", () => {
  test("600 rows loaded, a new commit arrives: 600 rows again (not 200), the selection deep down kept, 1 new on top", async () => {
    let top = 600;
    let fp = "f1";
    routes.refs = () => ({ body: refsOf(fp) });
    routes.log = logOf(() => history(top), () => fp);
    openGitLog("/r");
    await until(() => useGitLog.getState().phase === "ready");
    await loadMore();
    await loadMore();
    expect(useGitLog.getState().commits.length).toBe(600);
    const deep = useGitLog.getState().commits[450]!.sha;
    useGitLog.setState({ selected: [deep], cursor: deep, anchor: deep });
    top = 601;
    fp = "f2";
    await refresh("focus");
    const s = useGitLog.getState();
    expect(s.commits.length).toBe(600);
    expect(s.commits[451]!.sha).toBe(deep); // one row lower: the table's anchor keeps it in place
    expect(s.selected).toEqual([deep]);
    expect(s.newOnTop).toBe(1);
    expect(s.fingerprint).toBe("f2");
  });
  test("a stale page restarts with as many rows as were loaded", async () => {
    let top = 400;
    let fp = "f1";
    routes.refs = () => ({ body: refsOf(fp) });
    routes.log = logOf(() => history(top), () => fp);
    openGitLog("/r");
    await until(() => useGitLog.getState().phase === "ready");
    await loadMore();
    expect(useGitLog.getState().commits.length).toBe(400);
    top = 450;
    fp = "f2";
    // 400 rows, more: true → the next page is asked at skip 400 with the old fp
    useGitLog.setState({ more: true });
    await loadMore();
    await until(() => !useGitLog.getState().pageLoading && useGitLog.getState().fingerprint === "f2");
    expect(useGitLog.getState().commits.length).toBeGreaterThanOrEqual(400);
  });
});

describe("End loads to the end (test report M1)", () => {
  test("a loadMore while a page is being read waits for that page instead of returning at once", async () => {
    routes.refs = () => ({ body: refsOf("f1") });
    const log = logOf(() => history(1000), () => "f1");
    routes.log = async (sp) => (await tick(40), log(sp));
    openGitLog("/r");
    await until(() => useGitLog.getState().phase === "ready");
    expect(useGitLog.getState().commits.length).toBe(200);
    const first = loadMore(); // the scroll's prefetch
    await loadMore(); // End's loop: must wait for the page above, not spin
    expect(useGitLog.getState().commits.length).toBe(400);
    await first;
  });
  test("loadToEnd reads a 20,000-commit history to its end, one request at a time, in pages of 1,000", async () => {
    routes.refs = () => ({ body: refsOf("f1") });
    const all = history(20_000);
    routes.log = logOf(() => all, () => "f1");
    openGitLog("/r");
    await until(() => useGitLog.getState().phase === "ready");
    const before = calls.filter((c) => c.startsWith("log?")).length;
    let pages = 0;
    await loadToEnd(() => void pages++);
    const s = useGitLog.getState();
    expect(s.commits.length).toBe(20_000);
    expect(s.more).toBe(false);
    expect(s.commits.at(-1)!.sha).toBe(S(1));
    const asked = calls.filter((c) => c.startsWith("log?")).length - before;
    expect(asked).toBeLessThanOrEqual(21);
    expect(pages).toBe(asked);
  });
  test("loadToEnd stops when onPage says so (the user moved away)", async () => {
    routes.refs = () => ({ body: refsOf("f1") });
    routes.log = logOf(() => history(5000), () => "f1");
    openGitLog("/r");
    await until(() => useGitLog.getState().phase === "ready");
    await loadToEnd(() => false);
    expect(useGitLog.getState().commits.length).toBe(1200);
  });
});

describe("the branch flow cache (code review S3)", () => {
  test("cleared when the refs move; an error is asked again; an answer for another project is dropped", async () => {
    let fp = "f1";
    let mergedBy: string | undefined;
    routes.refs = () => ({ body: refsOf(fp) });
    routes.log = logOf(() => history(3), () => fp);
    let flowCalls = 0;
    routes["branch-flow"] = () => (++flowCalls === 1 ? { status: 500, body: { error: "boom" } } : { body: { base: "main", ...(mergedBy ? { mergedBy: commit(3, 2) } : {}) } });
    openGitLog("/r");
    await until(() => useGitLog.getState().phase === "ready");
    await loadFlow("refs/heads/feat");
    expect(useGitLog.getState().flow["refs/heads/feat"]?.error).toBe("boom");
    await loadFlow("refs/heads/feat");
    expect(flowCalls).toBe(2);
    expect(useGitLog.getState().flow["refs/heads/feat"]?.mergedBy).toBeUndefined();
    mergedBy = "yes";
    fp = "f2";
    await refresh("button");
    expect(useGitLog.getState().flow["refs/heads/feat"]).toBeUndefined();
    await loadFlow("refs/heads/feat");
    expect(useGitLog.getState().flow["refs/heads/feat"]?.mergedBy?.sha).toBe(S(3));
    // project A's answer arrives after project B is open
    let release!: () => void;
    routes["branch-flow"] = () => new Promise((ok) => (release = () => ok({ body: { base: "main", mergedBy: commit(3, 2) } })));
    const slow = loadFlow("refs/heads/other");
    await until(() => !!release);
    openGitLog("/b");
    release();
    await slow;
    expect(useGitLog.getState().dir).toBe("/b");
    expect(useGitLog.getState().flow["refs/heads/other"]).toBeUndefined();
  });
});

describe("answers from the previous project (code review S4)", () => {
  test("commit details asked in A don't land in B", async () => {
    routes.refs = () => ({ body: refsOf("f1") });
    routes.log = logOf(() => history(3), () => "f1");
    openGitLog("/a");
    await until(() => useGitLog.getState().phase === "ready");
    let release!: () => void;
    routes.commit = () => new Promise((ok) => (release = () => ok({ body: { files: [{ path: "a-relative.ts", status: "modified", additions: 1, deletions: 0 }], branches: [] } })));
    const slow = loadDetails(S(2));
    await until(() => !!release);
    openGitLog("/b");
    release();
    await slow;
    expect(useGitLog.getState().details[S(2)]).toBeUndefined();
  });
  test("a Go to resolving in A doesn't jump in B", async () => {
    routes.refs = () => ({ body: refsOf("f1") });
    routes.log = logOf(() => history(3), () => "f1");
    openGitLog("/a");
    await until(() => useGitLog.getState().phase === "ready");
    let release!: () => void;
    routes.resolve = () => new Promise((ok) => (release = () => ok({ body: { matches: [{ kind: "commit", commit: commit(2, 1) }] } })));
    const going = goTo("0000002");
    await until(() => !!release);
    openGitLog("/b");
    await until(() => useGitLog.getState().phase === "ready");
    release();
    await going;
    const s = useGitLog.getState();
    expect([s.selected, s.jump, s.goto.state]).toEqual([[], undefined, "idle"]);
  });
});

describe("the throttled refresh (code review N10)", () => {
  test("cancelRefresh (the panel hidden) drops the one waiting", async () => {
    // (the throttle's wait: up to 2 s)
    routes.refs = () => ({ body: refsOf("f1") });
    routes.log = logOf(() => history(3), () => "f1");
    openGitLog("/r");
    await until(() => useGitLog.getState().phase === "ready");
    const before = calls.length;
    requestRefresh("focus"); // debounced, and throttled to one per 2 s
    cancelRefresh();
    await tick(2300);
    expect(calls.length).toBe(before);
  });
});

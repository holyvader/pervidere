import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gitCommitRequests, gitLogRequest, refreshTools } from "../src/gitRoutes.ts";
import { ghState, glabState, hostProjectPath } from "../src/hostCli.ts";
import { makeGitFixture } from "./gitFixture.ts";

/* The requests that brought a commit in (spec F9.4, F9.5, F9.6, F9.8; review A11). */
const tmp = mkdtempSync(join(tmpdir(), "pv-commitreq-"));
const fx = makeGitFixture(join(tmp, "fx"), { bulk: false });
const gl = makeGitFixture(join(tmp, "gl"), { provider: "gitlab", bulk: false });
const none = makeGitFixture(join(tmp, "none"), { provider: "none", bulk: false });
const logFile = join(tmp, "calls.log");
const saved = { on: process.env.PERVIDERE_FAKE_HOST, file: process.env.PERVIDERE_FAKE_HOST_FILE };
afterAll(() => {
  process.env.PERVIDERE_FAKE_HOST = saved.on;
  process.env.PERVIDERE_FAKE_HOST_FILE = saved.file;
  if (saved.on === undefined) delete process.env.PERVIDERE_FAKE_HOST;
  if (saved.file === undefined) delete process.env.PERVIDERE_FAKE_HOST_FILE;
  refreshTools();
  rmSync(tmp, { recursive: true, force: true });
});
afterEach(() => refreshTools());

function world(file: string, patch: Record<string, unknown>) {
  const w = JSON.parse(readFileSync(file, "utf8"));
  writeFileSync(file, JSON.stringify({ ...w, log: logFile, ...patch }));
  writeFileSync(logFile, "");
  process.env.PERVIDERE_FAKE_HOST = "1";
  process.env.PERVIDERE_FAKE_HOST_FILE = file;
  refreshTools();
}
const apiCalls = () =>
  (existsSync(logFile) ? readFileSync(logFile, "utf8") : "")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as string[])
    .filter((c) => c[1] === "api");

describe("pure parts", () => {
  test("A11 the remote path is checked before it goes into an endpoint", () => {
    expect(hostProjectPath("gh", "acme/demo")).toBe("acme/demo");
    expect(hostProjectPath("gh", "acme/demo/extra")).toBeUndefined();
    expect(hostProjectPath("gh", "acme")).toBeUndefined();
    expect(hostProjectPath("gh", "acme/de mo")).toBeUndefined();
    expect(hostProjectPath("gh", "../demo")).toBeUndefined();
    expect(hostProjectPath("glab", "group/sub/project")).toBe("group/sub/project");
    expect(hostProjectPath("glab", "a?b/c")).toBeUndefined();
    expect(hostProjectPath("glab", Array.from({ length: 21 }, () => "x").join("/"))).toBeUndefined();
  });
  test("A11 states map to open / merged / closed", () => {
    expect([ghState("open", null), ghState("closed", "2026-01-01"), ghState("closed", null)]).toEqual(["open", "merged", "closed"]);
    expect([glabState("opened"), glabState("merged"), glabState("closed"), glabState("locked")]).toEqual(["open", "merged", "closed", "closed"]);
  });
});

describe("/api/git/commit-requests", () => {
  test("F9.4 gh: D was brought in by merged PR #7, asked with GET and no field", async () => {
    world(fx.worldFile, { gh: "ok" });
    const r = await gitCommitRequests(fx.root, fx.shas.D!);
    expect(r.source).toBe("gh");
    expect(r.requests.map((x) => [x.number, x.state, x.title, x.headBranch, x.baseBranch, x.url])).toEqual([[7, "merged", "Add login", "feat/login", "main", "https://github.com/acme/demo/pull/7"]]);
    const calls = apiCalls();
    expect(calls).toEqual([["gh", "api", "--method", "GET", "--hostname", "github.com", `repos/acme/demo/commits/${fx.shas.D}/pulls`]]);
    expect(calls.flat().some((a) => a === "-f" || a === "-F" || a === "--input")).toBe(false);
  });
  test("glab: the project path is encoded, opened maps to open", async () => {
    world(gl.worldFile, { glab: "ok" });
    const r = await gitCommitRequests(gl.root, gl.shas.D!);
    expect(r.source).toBe("glab");
    expect(r.requests.map((x) => [x.number, x.provider, x.state, x.ref])).toEqual([[7, "gitlab", "merged", "refs/merge-requests/7/head"]]);
    const call = apiCalls()[0]!;
    expect(call.slice(0, 6)).toEqual(["glab", "api", "--method", "GET", "--hostname", "gitlab.com"]);
    expect(call[6]).toBe(`projects/${encodeURIComponent("acme/demo")}/repository/commits/${gl.shas.D}/merge_requests`);
  });
  test("a commit no request brought in: an empty list", async () => {
    world(fx.worldFile, { gh: "ok" });
    expect((await gitCommitRequests(fx.root, fx.shas.T!)).requests).toEqual([]);
  });
  test("F9.5 missing / unauthed: no host call, the reason in fallback", async () => {
    world(fx.worldFile, { gh: "missing" });
    let r = await gitCommitRequests(fx.root, fx.shas.D!);
    expect([r.source, r.requests.length, r.fallback]).toEqual(["git", 0, "gh isn't installed"]);
    world(fx.worldFile, { gh: "unauthed" });
    r = await gitCommitRequests(fx.root, fx.shas.D!);
    expect(r.fallback).toContain("gh auth login");
    expect(apiCalls()).toEqual([]);
  });
  test("F9.5 offline, rate-limited, garbage: an error in the answer, nothing thrown", async () => {
    for (const [mode, re] of [
      ["offline", /error connecting/],
      ["rate-limited", /rate limit/],
      ["garbage", /unexpected/],
    ] as const) {
      world(fx.worldFile, { gh: mode });
      // the tools' status is read with auth status, which the mode lets through (logged in)
      const r = await gitCommitRequests(fx.root, fx.shas.D!);
      expect(r.requests).toEqual([]);
      expect(r.error ?? r.fallback ?? "").toMatch(re);
    }
  });
  test("F9.6 no host remote: no call at all", async () => {
    world(none.worldFile, { gh: "ok", glab: "ok" });
    const r = await gitCommitRequests(none.root, none.shas.D!);
    expect([r.requests.length, r.fallback]).toEqual([0, "git.example.test isn't a known GitHub or GitLab host. Log in with glab/gh, or set the provider."]);
    expect(apiCalls()).toEqual([]);
  });
  test("F9.8 a non-sha is refused before any tool runs; user text is never an option", async () => {
    world(fx.worldFile, { gh: "ok" });
    for (const sha of ["", "--help", "HEAD", "abc", `${fx.shas.D}x`, "-f=1"]) {
      const r = await gitLogRequest("/commit-requests", "GET", new URLSearchParams({ path: fx.root, sha }));
      expect(r?.status).toBe(400);
    }
    expect((await gitLogRequest("/commit-requests", "POST", new URLSearchParams({ path: fx.root, sha: fx.shas.D! })))?.status).toBe(405);
    expect(apiCalls()).toEqual([]);
    const ok = await gitLogRequest("/commit-requests", "GET", new URLSearchParams({ path: fx.root, sha: fx.shas.D! }));
    expect(ok?.status).toBe(200);
    expect(apiCalls().length).toBe(1);
  });
});

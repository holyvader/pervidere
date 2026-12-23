import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { refreshTools } from "../src/gitApi.ts";
import { gitLogRequest } from "../src/gitLog.ts";
import { diffCounts, ghCheckState, gitBranchRequests, gitHostRequest, gitHostRequests, glabCiState, resetMe, rollup } from "../src/gitMrs.ts";
import { makeGitFixture } from "./gitFixture.ts";

/* The Git workspace's Merge requests pane (GT3): GET /api/git/mrs and /api/git/mr through the fake gh / glab. */

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-mrs-")));
const gh = makeGitFixture(join(tmp, "gh"), { provider: "github", bulk: false });
const sh = makeGitFixture(join(tmp, "sh"), { provider: "selfhosted", bulk: false });
const saved = { on: process.env.PERVIDERE_FAKE_HOST, file: process.env.PERVIDERE_FAKE_HOST_FILE };
afterAll(() => {
  if (saved.on === undefined) delete process.env.PERVIDERE_FAKE_HOST;
  else process.env.PERVIDERE_FAKE_HOST = saved.on;
  if (saved.file === undefined) delete process.env.PERVIDERE_FAKE_HOST_FILE;
  else process.env.PERVIDERE_FAKE_HOST_FILE = saved.file;
  refreshTools();
  resetMe();
  rmSync(tmp, { recursive: true, force: true });
});
const use = (worldFile: string) => {
  process.env.PERVIDERE_FAKE_HOST = "1";
  process.env.PERVIDERE_FAKE_HOST_FILE = worldFile;
  refreshTools();
  resetMe();
};

describe("CI words", () => {
  test("gh checks, GitLab statuses, the rollup", () => {
    expect(ghCheckState({ status: "COMPLETED", conclusion: "SUCCESS" })).toBe("passed");
    expect(ghCheckState({ status: "COMPLETED", conclusion: "FAILURE" })).toBe("failed");
    expect(ghCheckState({ status: "IN_PROGRESS", conclusion: null })).toBe("running");
    expect(ghCheckState({ state: "PENDING" })).toBe("pending");
    expect(ghCheckState({ state: "SUCCESS" })).toBe("passed");
    expect(glabCiState("success")).toBe("passed");
    expect(glabCiState("manual")).toBe("skipped");
    expect(glabCiState("nope")).toBeUndefined();
    expect(rollup(["passed", "failed", "running"])).toBe("failed");
    expect(rollup(["passed", "running"])).toBe("running");
    expect(rollup(["passed", "skipped"])).toBe("passed");
    expect(rollup([])).toBeUndefined();
    expect(diffCounts("@@ -1 +1 @@\n-a\n+b\n+c\n--- x\n+++ y")).toEqual({ additions: 2, deletions: 1 });
  });
});

describe("GitHub through gh", () => {
  test("the list: reviewers, CI, comments, who's logged in", async () => {
    use(gh.worldFile);
    const r = await gitHostRequests(gh.root);
    expect(r).toMatchObject({ provider: "github", source: "gh", host: "github.com", me: "eve", fake: true });
    expect(r.requests.map((x) => x.number)).toEqual([12]);
    expect(r.requests[0]).toMatchObject({ title: "Search the list", author: "bob", headBranch: "feat/search", baseBranch: "main", reviewers: ["eve"], ci: "failed", comments: 1, draft: false });
  });
  test("one request: description, files, checks, comments; an unknown number fails in words", async () => {
    use(gh.worldFile);
    const d = await gitHostRequest(gh.root, 12);
    expect(d.request?.body).toContain("**search field**");
    expect(d.files).toEqual([
      { path: "src/Search.tsx", status: "added", additions: 24, deletions: 0 },
      { path: "src/App.tsx", status: "modified", additions: 3, deletions: 1 },
    ]);
    expect(d.checks.map((c) => `${c.name}:${c.state}`)).toEqual(["build:passed", "test:failed"]);
    expect(d.comments).toHaveLength(1);
    expect((await gitHostRequest(gh.root, 99)).error).toMatch(/^gh: /);
    expect((await gitHostRequest(gh.root, -1)).error).toBe("Invalid request number");
  });
  test("gh missing: unavailable, with why", async () => {
    const w = JSON.parse(readFileSync(gh.worldFile, "utf8"));
    const f = join(tmp, "missing.json");
    writeFileSync(f, JSON.stringify({ ...w, gh: "missing" }));
    use(f);
    const r = await gitHostRequests(gh.root);
    expect(r.requests).toEqual([]);
    expect(r.unavailable).toMatch(/gh isn't installed/);
  });
  test("the routes: /mrs and /mr through the shared router", async () => {
    use(gh.worldFile);
    const list = await gitLogRequest("/mrs", "GET", new URLSearchParams({ path: gh.root }));
    expect(list?.status).toBe(200);
    expect((list!.body as { requests: unknown[] }).requests).toHaveLength(1);
    expect((await gitLogRequest("/mr", "GET", new URLSearchParams({ path: gh.root, number: "x" })))?.status).toBe(400);
    expect((await gitLogRequest("/mr", "POST", new URLSearchParams({ path: gh.root, number: "12" })))?.status).toBe(405);
  });
});

describe("self-hosted GitLab through glab", () => {
  test("the list and one request: notes without system ones, jobs as checks, counts from the diffs", async () => {
    use(sh.worldFile);
    const r = await gitHostRequests(sh.root);
    expect(r).toMatchObject({ provider: "gitlab", source: "glab", host: "repo.example.test", me: "eve" });
    expect(r.requests[0]).toMatchObject({ number: 12, reviewers: ["eve"], comments: 1, url: "https://repo.example.test/qt/ca/demo/-/merge_requests/12" });
    const d = await gitHostRequest(sh.root, 12);
    expect(d.request).toMatchObject({ ci: "failed", additions: 27, deletions: 1 });
    expect(d.files.map((f) => `${f.status} ${f.path} +${f.additions} -${f.deletions}`)).toEqual(["added src/Search.tsx +24 -0", "modified src/App.tsx +3 -1"]);
    expect(d.checks.map((c) => `${c.name}:${c.state}`)).toEqual(["build:passed", "test:failed"]);
    expect(d.comments.map((c) => c.author)).toEqual(["alice"]);
  });
});

describe("the branches' requests (GET /api/git/branch-requests)", () => {
  const withMore = (from: string, name: string, over: object = {}) => {
    const w = JSON.parse(readFileSync(from, "utf8"));
    const f = join(tmp, name);
    const r = (number: number, headBranch: string, state: string, more: object = {}) => ({ number, title: `R${number}`, author: "eve", sha: String(number).repeat(20), headBranch, baseBranch: "main", state, ...more });
    writeFileSync(f, JSON.stringify({ ...w, requests: [...w.requests.filter((x: { number: number }) => x.number === 12), r(20, "fix/typo", "open", { draft: true }), r(21, "main", "open", { fork: true }), r(10, "old", "merged"), r(11, "gone", "closed")], ...over }));
    return f;
  };
  for (const [name, fx, url] of [["gh", gh, "https://github.com/acme/demo/pull/20"], ["glab", sh, "https://repo.example.test/qt/ca/demo/-/merge_requests/20"]] as const)
    test(`${name}: open and merged ones with their branch and link, never a fork's or a closed one`, async () => {
      use(withMore(fx.worldFile, `${name}-more.json`));
      const r = await gitBranchRequests(fx.root);
      expect(r.error).toBeUndefined();
      expect(r.requests.map((x) => `${x.number} ${x.headBranch} ${x.state}${x.draft ? " draft" : ""}`)).toEqual(["12 feat/search open", "20 fix/typo open draft", "10 old merged"]);
      expect(r.requests[1]!.url).toBe(url);
      expect(r.requests[0]).not.toHaveProperty("comments");
    });
  test("the route; a logged-out gh says why and lists nothing", async () => {
    use(withMore(gh.worldFile, "unauthed.json", { gh: "unauthed" }));
    const a = await gitLogRequest("/branch-requests", "GET", new URLSearchParams({ path: gh.root }));
    expect(a?.status).toBe(200);
    expect(a!.body).toMatchObject({ requests: [], provider: "github" });
    expect((a!.body as { unavailable?: string }).unavailable).toBeTruthy();
  });
});

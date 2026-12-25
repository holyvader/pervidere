import { afterAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { refreshTools } from "../src/gitApi.ts";
import { gitCommitRequest } from "../src/gitCommit.ts";
import { titleOfBranch } from "../src/gitRequestOpen.ts";
import type { GitWriteCtx } from "../src/gitWrite.ts";
import { makeGitFixture } from "./gitFixture.ts";

/* POST /api/git/open-request: a pull / merge request for the checked-out branch, through the fake gh / glab. */

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-open-")));
const saved = { on: process.env.PERVIDERE_FAKE_HOST, file: process.env.PERVIDERE_FAKE_HOST_FILE };
afterAll(() => {
  for (const [k, v] of [["PERVIDERE_FAKE_HOST", saved.on], ["PERVIDERE_FAKE_HOST_FILE", saved.file]] as const) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  refreshTools();
  rmSync(tmp, { recursive: true, force: true });
});
const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };

for (const [provider, tool, mark] of [["github", "gh", "/pull/"], ["selfhosted", "glab", "/-/merge_requests/"]] as const)
  describe(tool, () => {
    const fx = makeGitFixture(join(tmp, tool), { provider, bulk: false });
    const git = (...a: string[]) => execFileSync("git", a, { cwd: fx.root, encoding: "utf8", env, stdio: "pipe" }).trim();
    const ctx: GitWriteCtx = { threadsRoot: join(tmp, "threads"), dataDir: tmp, knownRoot: (d) => d === fx.root };
    const ask = async (body: object) => {
      process.env.PERVIDERE_FAKE_HOST = "1";
      process.env.PERVIDERE_FAKE_HOST_FILE = fx.worldFile;
      refreshTools();
      return (await gitCommitRequest("/open-request", "POST", "application/json", { path: fx.root, ...body }, ctx))! as { status: number; body: Record<string, unknown> };
    };
    const world = () => JSON.parse(readFileSync(fx.worldFile, "utf8")) as { requests: { number: number; title: string; body?: string; headBranch: string; baseBranch: string }[] };

    test("not from main, not before the push; the plan says what it would hold and writes nothing", async () => {
      git("checkout", "-qf", "main");
      expect((await ask({ check: true })).body).toMatchObject({ code: "on_base" });
      git("checkout", "-q", "-b", "fix/pay-now", "origin/main", "--no-track");
      writeFileSync(join(fx.root, "one.txt"), "1");
      git("add", "one.txt");
      git("commit", "-qm", "Pay at once", "-m", "Because waiting is slow.");
      expect((await ask({ check: true })).body).toMatchObject({ code: "not_pushed" });
      git("push", "-q", "origin", "fix/pay-now");
      const before = world().requests.length;
      expect((await ask({ check: true })).body).toEqual({ provider: tool === "gh" ? "github" : "gitlab", head: "fix/pay-now", base: "main", title: "Pay at once", body: "Because waiting is slow.", commits: 1 });
      git("commit", "-q", "--allow-empty", "-m", "Then thank");
      expect((await ask({ check: true })).body).toMatchObject({ code: "not_pushed" });
      git("push", "-q", "origin", "fix/pay-now");
      expect((await ask({ check: true })).body).toMatchObject({ title: "Fix: pay now", body: "- Pay at once\n- Then thank", commits: 2 });
      expect(world().requests).toHaveLength(before);
    });
    test("opened as agreed, its text only ever data; a second time it's the one that is open", async () => {
      const agreed = { head: "fix/pay-now", base: "main" };
      expect((await ask({ ...agreed, title: "a\nb" })).status).toBe(400);
      expect((await ask({ ...agreed, head: "other", title: "x" })).body).toMatchObject({ code: "changed" });
      const r = await ask({ ...agreed, title: "--web $(id)", body: "- one\n@file" });
      expect(r.status).toBe(200);
      expect(String(r.body.url)).toContain(`${mark}${r.body.number}`);
      expect(world().requests.at(-1)).toMatchObject({ number: r.body.number, title: "--web $(id)", body: "- one\n@file", headBranch: "fix/pay-now", baseBranch: "main" });
      expect((await ask({ check: true })).body).toMatchObject({ open: { number: r.body.number } });
      const count = world().requests.length;
      expect((await ask({ ...agreed, title: "again" })).body).toMatchObject({ existed: true, number: r.body.number });
      expect(world().requests).toHaveLength(count);
    });
    test("a host that can't be asked says why", async () => {
      const w = readFileSync(fx.worldFile, "utf8");
      writeFileSync(fx.worldFile, JSON.stringify({ ...JSON.parse(w), [tool]: "missing" }));
      const r = await ask({ check: true });
      writeFileSync(fx.worldFile, w);
      expect(r.status).toBe(400);
      expect(String(r.body.error)).toContain(tool);
    });
  });

test("a title from a branch's name", () => {
  expect(titleOfBranch("fix/pay-now")).toBe("Fix: pay now");
  expect(titleOfBranch("new_checkout")).toBe("New checkout");
});

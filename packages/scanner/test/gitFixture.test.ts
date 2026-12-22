import { afterAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gitFetch, gitOverview } from "../src/gitApi.ts";
import { resetGitPath } from "../src/git.ts";
import { CLEAN_ENV, makeGitFixture } from "./gitFixture.ts";

/* The Git panel's harness (spec F0.1–F0.3, F0.7, F0.8). */
const tmp = mkdtempSync(join(tmpdir(), "pv-gitfx-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, ...CLEAN_ENV } }).trim();

describe("the fixture repository", () => {
  const a = makeGitFixture(join(tmp, "a"));
  test("F0.1 two runs in different folders give the same shas", () => {
    const b = makeGitFixture(join(tmp, "b"), { bulk: true });
    expect(b.shas).toEqual(a.shas);
  });
  test("F0.2 clean, fsck-strict, exactly the refs of the diagram", () => {
    expect(git(a.root, "status", "--porcelain")).toBe("");
    git(a.root, "fsck", "--strict");
    const branches = git(a.root, "branch", "-a", "--format=%(refname:short)").split("\n").sort();
    expect(branches).toEqual(["exp/x", "feat/login", "feat/search", "fix/typo", "main", "old/skew", "orphan/docs", "origin", "origin/feat/login", "origin/feat/search", "origin/main", "origin/release/1.0"].sort());
    expect(git(a.root, "tag").split("\n")).toEqual(["v0.1", "v1.0"]);
    expect(git(a.root, "rev-parse", "origin/feat/search")).toBe(a.shas.G!);
    expect(git(a.root, "rev-parse", "feat/search")).toBe(a.shas.G2!);
    expect(git(a.root, "log", "-1", "--format=%P", a.shas.M2!).split(" ")).toEqual([a.shas.H, a.shas.R1, a.shas.X1]);
    expect(git(a.root, "for-each-ref", "--format=%(upstream:track)", "refs/heads/exp/x")).toBe("[gone]");
    expect(git(a.root, "cat-file", "-t", "v1.0")).toBe("tag");
    // K is dated before its parent B (clock skew)
    expect(Number(git(a.root, "log", "-1", "--format=%ct", a.shas.K!)) < Number(git(a.root, "log", "-1", "--format=%ct", a.shas.B!))).toBe(true);
  });
  test("F0.3 origin reads as GitHub, and fetch works offline", async () => {
    const o = await gitOverview(a.root);
    expect(o.repo?.remote).toEqual({ name: "origin", url: "https://github.com/acme/demo.git", provider: "github", providerFrom: "url" });
    const proxy = { HTTPS_PROXY: process.env.HTTPS_PROXY, https_proxy: process.env.https_proxy };
    process.env.HTTPS_PROXY = process.env.https_proxy = "http://127.0.0.1:9";
    try {
      const f = await gitFetch(a.root);
      expect(f.error).toBeUndefined();
    } finally {
      process.env.HTTPS_PROXY = proxy.HTTPS_PROXY;
      process.env.https_proxy = proxy.https_proxy;
    }
  });
  test("GitLab and no-host variants", async () => {
    const gl = makeGitFixture(join(tmp, "gl"), { provider: "gitlab", bulk: false });
    expect((await gitOverview(gl.root)).repo?.remote?.provider).toBe("gitlab");
    expect(git(gl.origin, "rev-parse", "refs/merge-requests/12/head")).toBe(gl.shas.G!);
    expect(git(gl.root, "log", "-1", "--format=%b", gl.shas.M1!)).toContain("See merge request acme/demo!7");
    const none = makeGitFixture(join(tmp, "none"), { provider: "none", bulk: false });
    expect((await gitOverview(none.root)).repo?.remote?.provider).toBeUndefined();
  });
  test("--template works with a template that lacks the files the history edits (next-app, test report m8)", () => {
    const next = makeGitFixture(join(tmp, "next"), { template: join(import.meta.dir, "../../fixtures/next-app"), bulk: false });
    expect(Object.keys(next.shas)).toEqual(Object.keys(a.shas).filter((k) => k !== "BIG")); // BIG is the bulk commit
    expect(git(next.root, "status", "--porcelain")).toBe("");
    // the template's own files are there, with the history's
    expect(git(next.root, "ls-tree", "-r", "--name-only", "HEAD").split("\n")).toEqual(expect.arrayContaining(["app/page.tsx", "src/App.tsx", "src/components/Button.tsx"]));
  });
  test("F0.7 PERVIDERE_FAKE_NO_GIT=1 hides git; any other value doesn't", async () => {
    for (const [v, missing] of [["1", true], ["true", false], ["0", false], [" 1 ", false]] as const) {
      process.env.PERVIDERE_FAKE_NO_GIT = v;
      resetGitPath();
      const o = await gitOverview(a.root);
      expect([v, o.repo === null && !!o.error]).toEqual([v, missing]);
    }
    delete process.env.PERVIDERE_FAKE_NO_GIT;
    resetGitPath();
  });
  test("F0.8 --big 20000 builds quickly", () => {
    const t = Date.now();
    const big = makeGitFixture(join(tmp, "big"), { big: 20000, bulk: false });
    const ms = Date.now() - t;
    expect(Number(git(big.root, "rev-list", "--count", "--all"))).toBeGreaterThanOrEqual(20000);
    console.log(`  (F0.8 --big 20000: ${ms} ms, bound 20 s)`);
    expect(ms).toBeLessThan(60_000); // A16: hard-fail only at 3× the bound
  }, 90_000);
});

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gitRequests, gitTools, refreshTools } from "../src/gitApi.ts";
import { run, toolPath } from "../src/hostCli.ts";
import { fakeHostOn } from "../src/fakeHost.ts";
import { makeGitFixture } from "./gitFixture.ts";

/* The fake gh / glab (spec F0.4–F0.6, F0.9; A15). */
const tmp = mkdtempSync(join(tmpdir(), "pv-fakehost-"));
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
  writeFileSync(file, JSON.stringify({ ...w, ...patch }));
  process.env.PERVIDERE_FAKE_HOST = "1";
  process.env.PERVIDERE_FAKE_HOST_FILE = file;
  refreshTools();
}
const calls = () => readFileSync(logFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as string[]);

describe("the fake host CLIs", () => {
  test("F9.6 --provider none: Auto lists no requests (the origin's refs/pull/* aren't a host's), an explicit git source still does (test report m5)", async () => {
    world(none.worldFile, {});
    const auto = await gitRequests(none.root);
    expect([auto.source, auto.requests.length, auto.fallback]).toEqual(["git", 0, "git.example.test isn't a known GitHub or GitLab host. Log in with glab/gh, or set the provider."]);
    const explicit = await gitRequests(none.root, "git");
    expect(explicit.requests.map((r) => r.number)).toEqual([12]);
  });
  test("F0.4 gh ok: logged in, Auto picks gh, the open PR #12", async () => {
    world(fx.worldFile, { gh: "ok", log: undefined });
    const t = await gitTools(fx.root);
    expect([t.gh.installed, t.gh.authed, t.auto, t.fake]).toEqual([true, true, "gh", true]);
    const list = await gitRequests(fx.root);
    expect(list.source).toBe("gh");
    expect(list.requests.map((r) => [r.number, r.headBranch, r.source])).toEqual([[12, "feat/search", "gh"]]);
  });
  test("glab ok on the GitLab fixture", async () => {
    world(gl.worldFile, { glab: "ok" });
    const list = await gitRequests(gl.root);
    expect([list.source, list.requests[0]?.number, list.requests[0]?.ref]).toEqual(["glab", 12, "refs/merge-requests/12/head"]);
  });
  test("F0.5 every mode gives its outcome", async () => {
    world(fx.worldFile, { gh: "missing" });
    let t = await gitTools(fx.root);
    expect(t.auto).toBe("git");
    let l = await gitRequests(fx.root);
    expect([l.source, l.fallback]).toEqual(["git", "gh isn't installed"]);
    expect(l.requests.map((r) => r.number)).toEqual([12]); // the git listing (ls-remote on the bare origin)
    world(fx.worldFile, { gh: "unauthed" });
    l = await gitRequests(fx.root);
    expect(l.fallback).toContain("gh auth login");
    for (const mode of ["offline", "timeout", "garbage", "rate-limited"]) {
      world(fx.worldFile, { gh: mode, delayMs: 50 });
      const started = Date.now();
      const auto = await gitRequests(fx.root, "auto");
      expect([mode, auto.source, !!auto.fallback]).toEqual([mode, "git", true]);
      const explicit = await gitRequests(fx.root, "gh");
      expect([mode, !!explicit.error]).toEqual([mode, true]);
      if (mode === "timeout") {
        expect(auto.fallback).toContain("timed out");
        expect(Date.now() - started).toBeLessThan(1000);
      }
    }
    t = await gitTools(fx.root);
    expect(t.fake).toBe(true);
  });
  test("F0.6 only exactly \"1\" turns it on", () => {
    for (const v of ["true", "0", " 1 ", "", undefined]) {
      if (v === undefined) delete process.env.PERVIDERE_FAKE_HOST;
      else process.env.PERVIDERE_FAKE_HOST = v;
      expect(fakeHostOn()).toBe(false);
      refreshTools();
      expect(toolPath("gh") ?? "").not.toStartWith("(fake)");
    }
    process.env.PERVIDERE_FAKE_HOST = "1";
    expect(fakeHostOn()).toBe(true);
  });
  test("A15 PERVIDERE_FAKE_HOST_FILE missing or unreadable: every tool missing, no throw", async () => {
    process.env.PERVIDERE_FAKE_HOST = "1";
    for (const f of [undefined, join(tmp, "nope.json")]) {
      if (f) process.env.PERVIDERE_FAKE_HOST_FILE = f;
      else delete process.env.PERVIDERE_FAKE_HOST_FILE;
      refreshTools();
      expect([toolPath("gh"), toolPath("glab")]).toEqual([null, null]);
      const t = await gitTools(fx.root);
      expect([t.gh.installed, t.glab.installed, t.auto]).toEqual([false, false, "git"]);
    }
  });
  test("F0.9 an unknown call rejects, and the log holds exactly the calls made", async () => {
    writeFileSync(logFile, "");
    world(fx.worldFile, { gh: "ok", delayMs: 0, log: logFile });
    await expect(run("gh", ["repo", "delete", "acme/demo"], fx.root)).rejects.toThrow(/unknown command/);
    await expect(run("gh", ["api", "--method", "GET", "-f", "x=1", "repos/acme/demo/commits/" + "a".repeat(40) + "/pulls"], fx.root)).rejects.toThrow(/POST/);
    expect(await run("gh", ["--version"], fx.root)).toContain("fake");
    expect(calls()).toEqual([
      ["gh", "repo", "delete", "acme/demo"],
      ["gh", "api", "--method", "GET", "-f", "x=1", `repos/acme/demo/commits/${"a".repeat(40)}/pulls`],
      ["gh", "--version"],
    ]);
  });
});

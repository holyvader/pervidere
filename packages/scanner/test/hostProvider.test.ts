import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gitCommitRequests, gitOverview, gitRequests, gitTools, isRequestUrl, loginProvider, refreshTools, unknownHostMessage } from "../src/gitApi.ts";
import { gitSetProvider, isRemoteName } from "../src/gitBranch.ts";
import { remoteProvider } from "../src/git.ts";
import { fakeCallHost, fakeLoggedIn } from "../src/fakeHost.ts";
import { gitBranchRequest } from "../src/gitBranchRoutes.ts";
import { failureLine, hostEnv, namesHost } from "../src/hostCli.ts";
import { writeReview } from "../src/reviewWrite.ts";
import type { ThreadsCtx } from "../src/threads.ts";
import { makeGitFixture, SELF_HOST } from "./gitFixture.ts";

/*
 * Self-hosted GitLab / GitHub Enterprise (Bart, 2026-12-16): the provider of a remote — the setting,
 * the URL, the CLI logged in to its host — and that host handed to gh / glab (args and env).
 */
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-hostprov-")));
const sh = makeGitFixture(join(tmp, "sh"), { provider: "selfhosted", bulk: false });
const gl = makeGitFixture(join(tmp, "gl"), { provider: "gitlab", bulk: false });
const ghe = makeGitFixture(join(tmp, "ghe"), { provider: "none", bulk: false });
const GHE = "ghe.example.test";
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" } }).trim();
git(ghe.root, "remote", "set-url", "origin", `https://${GHE}/acme/demo.git`);
git(ghe.root, "config", `url.${ghe.origin}.insteadOf`, `https://${GHE}/acme/demo.git`);

const logFile = join(tmp, "calls.log");
const hostLog = join(tmp, "hosts.log");
const saved = { on: process.env.PERVIDERE_FAKE_HOST, file: process.env.PERVIDERE_FAKE_HOST_FILE, hosts: process.env.PERVIDERE_FAKE_HOST_HOSTS };
afterAll(() => {
  for (const [k, v] of [
    ["PERVIDERE_FAKE_HOST", saved.on],
    ["PERVIDERE_FAKE_HOST_FILE", saved.file],
    ["PERVIDERE_FAKE_HOST_HOSTS", saved.hosts],
  ] as const) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  refreshTools();
  rmSync(tmp, { recursive: true, force: true });
});
afterEach(() => {
  delete process.env.PERVIDERE_FAKE_HOST_HOSTS;
  refreshTools();
});

function world(file: string, patch: Record<string, unknown>) {
  const w = JSON.parse(readFileSync(file, "utf8"));
  writeFileSync(file, JSON.stringify({ ...w, log: logFile, hostLog, ...patch }));
  writeFileSync(logFile, "");
  writeFileSync(hostLog, "");
  process.env.PERVIDERE_FAKE_HOST = "1";
  process.env.PERVIDERE_FAKE_HOST_FILE = file;
  refreshTools();
}
type HostCall = { tool: string; host: string; env: Record<string, string>; args: string[] };
const hostCalls = (): HostCall[] =>
  (existsSync(hostLog) ? readFileSync(hostLog, "utf8") : "")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as HostCall);
const setting = (root: string, v?: string) => (v ? git(root, "config", "--local", "remote.origin.pervidereprovider", v) : void execFileSync("git", ["config", "--local", "--unset-all", "remote.origin.pervidereprovider"], { cwd: root, stdio: "ignore" }));
const unset = (root: string) => {
  try {
    setting(root);
  } catch {
    /* not set */
  }
};

describe("detection order: setting > URL > a CLI logged in to the host > unknown", () => {
  test("remoteProvider: the setting wins over the URL; none names no provider; junk is ignored", () => {
    expect(remoteProvider("https://github.com/a/b.git", undefined)).toEqual({ provider: "github", providerFrom: "url" });
    expect(remoteProvider("https://gitlab.com/a/b.git", "github")).toEqual({ provider: "github", setting: "github", providerFrom: "setting" });
    expect(remoteProvider("https://github.com/a/b.git", "none")).toEqual({ setting: "none" });
    expect(remoteProvider(`https://${SELF_HOST}/qt/ca/demo.git`, "")).toEqual({});
    expect(remoteProvider(`https://${SELF_HOST}/qt/ca/demo.git`, "bitbucket")).toEqual({});
    expect(remoteProvider(`git@${SELF_HOST}:qt/ca/demo.git`, "gitlab")).toEqual({ provider: "gitlab", setting: "gitlab", providerFrom: "setting" });
  });
  test("loginProvider: glab logged in first, then gh, then a host only in a CLI's config", () => {
    const off = { installed: true, authed: false };
    const on = { installed: true, authed: true };
    expect(loginProvider({ gh: off, glab: on })).toBe("gitlab");
    expect(loginProvider({ gh: on, glab: off })).toBe("github");
    expect(loginProvider({ gh: on, glab: on })).toBe("gitlab");
    expect(loginProvider({ gh: off, glab: { ...off, configured: true } })).toBe("gitlab");
    expect(loginProvider({ gh: { ...off, configured: true }, glab: off })).toBe("github");
    expect(loginProvider({ gh: on, glab: { ...off, configured: true } })).toBe("github");
    expect(loginProvider({ gh: { installed: false }, glab: { installed: false } })).toBeUndefined();
  });
  test("a self-hosted GitLab that glab is logged in to: GitLab via glab", async () => {
    world(sh.worldFile, {});
    const t = await gitTools(sh.root);
    expect(t).toMatchObject({ host: SELF_HOST, remote: "origin", provider: "gitlab", providerFrom: "login", auto: "glab", glab: { authed: true } });
    expect(t.setting).toBeUndefined();
    // the repo itself (refs, overview) doesn't know it from the URL
    expect((await gitOverview(sh.root)).repo?.remote?.provider).toBeUndefined();
  });
  test("PERVIDERE_FAKE_HOST_HOSTS logs the fake in too (glab by default, gh: for gh)", async () => {
    world(sh.worldFile, { hosts: {} });
    expect((await gitTools(sh.root)).provider).toBeUndefined();
    process.env.PERVIDERE_FAKE_HOST_HOSTS = SELF_HOST;
    refreshTools();
    expect(await gitTools(sh.root)).toMatchObject({ provider: "gitlab", providerFrom: "login", auto: "glab" });
    expect(fakeLoggedIn("gh", undefined, { PERVIDERE_FAKE_HOST_HOSTS: `a.test, gh:${GHE}, glab:b.test` })).toEqual(["github.com", GHE]);
    expect(fakeLoggedIn("glab", undefined, { PERVIDERE_FAKE_HOST_HOSTS: `a.test, gh:${GHE}, glab:b.test` })).toEqual(["gitlab.com", "a.test", "b.test"]);
  });
  test("no CLI logged in to the host: unknown, the honest message, no host call", async () => {
    world(sh.worldFile, { hosts: {}, gh: "ok" });
    const t = await gitTools(sh.root);
    expect([t.provider, t.auto, t.glab.authed, t.gh.authed]).toEqual([undefined, "git", false, false]);
    const list = await gitRequests(sh.root);
    expect([list.source, list.requests.length, list.fallback]).toEqual(["git", 0, `${SELF_HOST} isn't a known GitHub or GitLab host. Log in with glab/gh, or set the provider.`]);
    const c = await gitCommitRequests(sh.root, sh.shas.D!);
    expect(c.fallback).toBe(unknownHostMessage(SELF_HOST));
    expect(hostCalls().filter((x) => x.args[0] !== "auth" && x.args[0] !== "--version")).toEqual([]);
  });
  test("a host in glab's config that can't log in: still GitLab, git only with glab's reason", async () => {
    world(sh.worldFile, { hosts: {}, configured: { glab: [SELF_HOST] } });
    const t = await gitTools(sh.root);
    expect(t).toMatchObject({ provider: "gitlab", providerFrom: "login", auto: "git", glab: { authed: false, configured: true } });
    expect(t.glab.error).toContain(`glab couldn't log in to ${SELF_HOST}`);
    const list = await gitRequests(sh.root);
    // a GitLab host: Auto lists the merge request refs with git, and says why
    expect(list.source).toBe("git");
    expect(list.requests.map((r) => r.ref)).toEqual(["refs/merge-requests/12/head"]);
    expect(list.fallback).toContain("couldn't log in");
  });
  test("the setting: GitLab without any login, GitHub over a gitlab URL, None asks nothing", async () => {
    world(sh.worldFile, { hosts: {} });
    setting(sh.root, "gitlab");
    try {
      expect(await gitTools(sh.root)).toMatchObject({ provider: "gitlab", providerFrom: "setting", setting: "gitlab", auto: "git" });
      // logged in later: glab is used
      world(sh.worldFile, { hosts: { glab: [SELF_HOST] } });
      expect((await gitTools(sh.root)).auto).toBe("glab");
      setting(sh.root, "none");
      const t = await gitTools(sh.root);
      expect([t.provider, t.setting, t.auto]).toEqual([undefined, "none", "git"]);
      writeFileSync(hostLog, "");
      for (const source of ["auto", "git", "glab", "gh"] as const) {
        const r = await gitRequests(sh.root, source);
        expect([source, r.requests.length, r.fallback]).toEqual([source, 0, "This remote's provider is set to None: no pull or merge requests are asked for"]);
      }
      expect((await gitCommitRequests(sh.root, sh.shas.D!)).requests).toEqual([]);
      // not even auth status: None asks the host nothing
      expect(hostCalls().filter((x) => x.args[0] !== "--version")).toEqual([]);
      expect(await writeReview({ path: sh.root, provider: "gitlab", number: 12 }, { action: "general", body: "x" })).toMatchObject({ status: 400 });
    } finally {
      unset(sh.root);
    }
    world(gl.worldFile, { gh: "ok", hosts: { gh: ["gitlab.com"] } });
    setting(gl.root, "github");
    try {
      expect(await gitTools(gl.root)).toMatchObject({ provider: "github", providerFrom: "setting", auto: "gh" });
    } finally {
      unset(gl.root);
    }
  });
  test("the URL beats a login: gitlab.com stays GitLab even when gh says it's logged in there", async () => {
    world(gl.worldFile, { gh: "ok", hosts: { gh: ["gitlab.com"] } });
    expect(await gitTools(gl.root)).toMatchObject({ provider: "gitlab", providerFrom: "url", auto: "glab" });
  });
});

describe("the host goes to the CLIs", () => {
  test("hostEnv: GH_HOST for gh, GITLAB_HOST for glab; nothing odd passes", () => {
    expect(hostEnv("gh", GHE)).toEqual({ GH_HOST: GHE });
    expect(hostEnv("glab", SELF_HOST)).toEqual({ GITLAB_HOST: SELF_HOST });
    expect(hostEnv("glab", "git.acme.test:8443")).toEqual({ GITLAB_HOST: "git.acme.test:8443" });
    for (const bad of [undefined, "", "a b", "x;rm", "host/path", "h\nx"]) expect([bad, hostEnv("glab", bad), hostEnv("gh", bad)]).toEqual([bad, {}, {}]);
  });
  test("the fake picks the host as the CLIs do: --hostname, -R, the env, the public host", () => {
    expect(fakeCallHost("glab", ["api", "--hostname", SELF_HOST, "x"])).toBe(SELF_HOST);
    expect(fakeCallHost("glab", ["mr", "list", "-R", `https://${SELF_HOST}/qt/ca/demo`])).toBe(SELF_HOST);
    expect(fakeCallHost("gh", ["pr", "list", "-R", `${GHE}/acme/demo`])).toBe(GHE);
    expect(fakeCallHost("glab", ["api", "x"], { GITLAB_HOST: SELF_HOST })).toBe(SELF_HOST);
    expect(fakeCallHost("gh", ["api", "x"])).toBe("github.com");
  });
  test("glab: MR list, the commit's MRs and review threads ask the self-hosted host (args and GITLAB_HOST)", async () => {
    world(sh.worldFile, {});
    const list = await gitRequests(sh.root);
    expect(list.source).toBe("glab");
    expect(list.requests.map((r) => [r.number, r.provider, r.url])).toEqual([[12, "gitlab", `https://${SELF_HOST}/qt/ca/demo/-/merge_requests/12`]]);
    const c = await gitCommitRequests(sh.root, sh.shas.D!);
    expect(c.requests.map((r) => [r.number, r.state, r.url])).toEqual([[7, "merged", `https://${SELF_HOST}/qt/ca/demo/-/merge_requests/7`]]);
    const calls = hostCalls().filter((x) => x.args[0] !== "--version");
    expect(calls.length).toBeGreaterThanOrEqual(3);
    for (const x of calls) expect([x.tool, x.args.join(" "), x.host, x.env]).toEqual([x.tool, x.args.join(" "), SELF_HOST, x.tool === "gh" ? { GH_HOST: SELF_HOST } : { GITLAB_HOST: SELF_HOST }]);
    const glab = calls.filter((x) => x.tool === "glab").map((x) => x.args);
    expect(glab).toContainEqual(["auth", "status", "--hostname", SELF_HOST]);
    expect(glab).toContainEqual(["mr", "list", "-R", `https://${SELF_HOST}/qt/ca/demo`, "--per-page", "100", "--output", "json"]);
    expect(glab).toContainEqual(["api", "--method", "GET", "--hostname", SELF_HOST, `projects/${encodeURIComponent("qt/ca/demo")}/repository/commits/${sh.shas.D}/merge_requests`]);
  });
  test("review comments are written to the same host", async () => {
    world(sh.worldFile, {});
    const r = await writeReview({ path: sh.root, provider: "gitlab", number: 12 }, { action: "general", body: "Looks good" });
    // the fake answers no writes; what matters is where it went
    expect(r.status).toBe(502);
    const write = hostCalls().find((x) => x.args.includes("--input"))!;
    expect(write).toMatchObject({ tool: "glab", host: SELF_HOST, env: { GITLAB_HOST: SELF_HOST } });
    expect(write.args.slice(0, 5)).toEqual(["api", "--hostname", SELF_HOST, "-X", "POST"]);
  });
  test("GitHub Enterprise: gh logged in to the host → gh pr list -R host/owner/repo with GH_HOST", async () => {
    world(ghe.worldFile, { gh: "ok", hosts: { gh: [GHE] } });
    const t = await gitTools(ghe.root);
    expect(t).toMatchObject({ host: GHE, provider: "github", providerFrom: "login", auto: "gh" });
    const list = await gitRequests(ghe.root);
    expect(list.requests.map((r) => r.url)).toEqual([`https://${GHE}/acme/demo/pull/12`]);
    const pr = hostCalls().find((x) => x.args[0] === "pr")!;
    expect(pr).toMatchObject({ tool: "gh", host: GHE, env: { GH_HOST: GHE } });
    expect(pr.args.slice(0, 4)).toEqual(["pr", "list", "-R", `${GHE}/acme/demo`]);
    const c = await gitCommitRequests(ghe.root, ghe.shas.D!);
    expect(c.requests.map((r) => r.url)).toEqual([`https://${GHE}/acme/demo/pull/7`]);
    expect(hostCalls().find((x) => x.args[0] === "api")!.args.slice(0, 5)).toEqual(["api", "--method", "GET", "--hostname", GHE]);
  });
  test("real CLI output: the failure line skips glab's banner and warnings; a configured host is named alone", () => {
    const glabErr = "DEPRECATION WARNING: The environment variable NO_PROMPT has been deprecated.\n          \n   ERROR  \n          \n  x repo.example.test has not been authenticated with glab; run `glab auth login --hostname repo.example.test` to\n";
    expect(failureLine("glab", glabErr)).toBe("x repo.example.test has not been authenticated with glab; run `glab auth login --hostname repo.example.test` to");
    expect(failureLine("gh", "\n\n")).toBe("gh failed");
    expect(namesHost(glabErr, SELF_HOST)).toBe(false);
    expect(namesHost("repo.example.test\n  x repo.example.test: API call failed: Get \"https://repo.example.test/api/v4/user\"\n", SELF_HOST)).toBe(true);
    expect(namesHost(`${GHE}\n  X Failed to log in to ${GHE} account bart (/x/hosts.yml)\n`, GHE)).toBe(true);
    expect(namesHost("You are not logged into any GitHub hosts. To log in, run: gh auth login\n", GHE)).toBe(false);
  });
});

describe("request links on a self-hosted host", () => {
  test("isRequestUrl with the project: its host, its project, its provider's path only", () => {
    const only = { host: SELF_HOST, provider: "gitlab" as const, path: "qt/ca/demo" };
    expect(isRequestUrl(`https://${SELF_HOST}/qt/ca/demo/-/merge_requests/7`, only)).toBe(true);
    expect(isRequestUrl(`https://${SELF_HOST.toUpperCase()}/qt/ca/demo/-/merge_requests/7`, only)).toBe(true);
    for (const bad of [
      "https://evil.example/qt/ca/demo/-/merge_requests/7",
      `https://${SELF_HOST}.evil.example/qt/ca/demo/-/merge_requests/7`,
      `https://${SELF_HOST}:8443/qt/ca/demo/-/merge_requests/7`,
      `https://${SELF_HOST}/other/project/-/merge_requests/7`,
      `https://${SELF_HOST}/qt/ca/demo/pull/7`,
      `http://${SELF_HOST}/qt/ca/demo/-/merge_requests/7`,
      `https://u:p@${SELF_HOST}/qt/ca/demo/-/merge_requests/7`,
    ])
      expect([bad, isRequestUrl(bad, only)]).toEqual([bad, false]);
    expect(isRequestUrl(`https://${GHE}/acme/demo/pull/3`, { host: GHE, provider: "github", path: "acme/demo" })).toBe(true);
  });
});

describe("POST /api/git/provider (gitBranch.ts gitSetProvider)", () => {
  const ctx = (over: Partial<ThreadsCtx> = {}): ThreadsCtx => ({ threadsRoot: join(tmp, "threads"), dataDir: tmp, knownRoot: () => true, ...over });
  const post = (body: unknown, c = ctx(), type = "application/json", method = "POST") => gitBranchRequest("/provider", method, type, body, c);
  const read = () => {
    try {
      return git(sh.root, "config", "--local", "--get", "remote.origin.pervidereprovider");
    } catch {
      return "";
    }
  };
  test("writes remote.<name>.pervidereprovider; auto removes it; gitTools follows", async () => {
    world(sh.worldFile, { hosts: {} });
    expect(await post({ path: sh.root, remote: "origin", provider: "gitlab" })).toEqual({ status: 200, body: { remote: "origin", provider: "gitlab" } });
    expect(read()).toBe("gitlab");
    expect(await gitTools(sh.root)).toMatchObject({ provider: "gitlab", providerFrom: "setting", setting: "gitlab" });
    expect((await post({ path: sh.root, remote: "origin", provider: "none" })).status).toBe(200);
    expect(read()).toBe("none");
    expect((await post({ path: sh.root, remote: "origin", provider: "auto" })).status).toBe(200);
    expect(read()).toBe("");
    // auto again: nothing to remove is fine
    expect((await post({ path: sh.root, remote: "origin", provider: "auto" })).status).toBe(200);
    expect((await gitTools(sh.root)).setting).toBeUndefined();
  });
  test("refused before git writes: method, type, values, remote names, unknown remotes, unread projects", async () => {
    const before = git(sh.root, "config", "--local", "--list");
    expect((await post({ path: sh.root, remote: "origin", provider: "gitlab" }, ctx(), "application/json", "GET")).status).toBe(405);
    expect((await post({ path: sh.root, remote: "origin", provider: "gitlab" }, ctx(), "text/plain")).status).toBe(415);
    expect((await post(undefined)).status).toBe(400);
    for (const provider of ["bitbucket", "GITLAB", "", null, 1, ["gitlab"], "gitlab\n", "auto;rm"]) expect([provider, (await post({ path: sh.root, remote: "origin", provider })).status]).toEqual([provider, 400]);
    for (const remote of ["", "-x", "--add", "a..b", "a b", "a/b", "a\nb", "x.", "x.lock", ".x", "a".repeat(101), 3, null]) expect([remote, (await post({ path: sh.root, remote, provider: "gitlab" })).status]).toEqual([remote, 400]);
    expect(await post({ path: sh.root, remote: "upstream", provider: "gitlab" })).toMatchObject({ status: 404, body: { code: "no_remote" } });
    expect((await post({ path: sh.root, remote: "origin", provider: "gitlab" }, ctx({ knownRoot: () => false }))).body).toMatchObject({ error: expect.stringContaining("Not a project the app has read") });
    const plain = join(tmp, "plain");
    mkdirSync(plain, { recursive: true });
    expect((await gitSetProvider(ctx(), plain, "origin", "gitlab")).body).toMatchObject({ code: "not_repo" });
    expect(git(sh.root, "config", "--local", "--list")).toBe(before);
    expect(["origin", "upstream", "my-remote", "a.b", "_x"].every(isRemoteName)).toBe(true);
  });
});

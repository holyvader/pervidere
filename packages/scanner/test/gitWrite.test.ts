import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { branchNameProblem } from "@pervidere/schema/plugins";
import { readOnlyRefusal } from "../src/git.ts";
import { gitBranchAt, gitSwitch, gitSwitchCheck, gitWriteRequest, switchDiff, type GitWriteCtx } from "../src/gitWrite.ts";
import { withRepoLock } from "../src/repoLock.ts";
import { markFinishing, NOHOOKS } from "../src/threads.ts";
import { CLEAN_ENV, makeGitFixture } from "./gitFixture.ts";

/* The Git panel's safe writes (spec F11, review A21–A23): new branch at a commit, switch branch. */

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-gitwrite-")));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const fx = makeGitFixture(join(tmp, "fx"), { bulk: false });
const S = fx.shas;
const root = fx.root;
const g = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8", env: { ...process.env, ...CLEAN_ENV, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } }).trim();
const ctx = (over: Partial<GitWriteCtx> = {}): GitWriteCtx => ({ threadsRoot: join(tmp, "threads"), dataDir: tmp, knownRoot: (d) => d === root, ...over });
const hasRef = (r: string) => { try { g("rev-parse", "--verify", "--quiet", r); return true; } catch { return false; } };
const refs = () => g("for-each-ref", "--format=%(refname) %(objectname)");
const where = () => [g("rev-parse", "HEAD"), g("symbolic-ref", "-q", "HEAD")].join(" ");
const mtimes = () => g("ls-files").split("\n").map((f) => `${f}:${existsSync(join(root, f)) ? statSync(join(root, f)).mtimeMs : "-"}`).join("\n");
const indexBytes = () => readFileSync(join(root, ".git", "index")).toString("base64");
const baseRefs = refs();

afterEach(() => {
  // back to the fixture's state: main checked out, clean, no branch made by a test
  g("reset", "-q", "--hard");
  g("switch", "-q", "main");
  for (const line of refs().split("\n")) {
    const name = line.split(" ")[0]!;
    if (name.startsWith("refs/heads/") && !baseRefs.includes(`${name} `)) g("update-ref", "-d", name);
  }
  rmSync(join(root, ".env"), { force: true });
});

describe("POST /branch-at", () => {
  test("F11.1 a new branch at D without switching: only the ref changes", async () => {
    const before = { where: where(), status: g("status", "--porcelain=v2"), index: indexBytes(), mtimes: mtimes() };
    const r = await gitBranchAt(ctx(), root, "try/x", S.D, false);
    expect(r).toEqual({ status: 200, body: { branch: "try/x", sha: S.D, switched: false } });
    expect(g("rev-parse", "refs/heads/try/x")).toBe(S.D!);
    expect(() => g("config", "--get", "branch.try/x.merge")).toThrow(); // --no-track
    expect({ where: where(), status: g("status", "--porcelain=v2"), index: indexBytes(), mtimes: mtimes() }).toEqual(before);
  }, 20000);

  test("a new branch with its ticket; one the app can't keep makes no branch", async () => {
    const issue = { plugin: "jira", view: "issues", row: "ACME-12", kicker: "ACME-12", title: "Hide sold out seats" };
    expect((await gitBranchAt(ctx(), root, "try/ticket", S.D, false, { ...issue, plugin: "../x" })).status).toBe(400);
    expect(() => g("rev-parse", "--verify", "refs/heads/try/ticket")).toThrow();
    expect((await gitBranchAt(ctx(), root, "try/ticket", S.D, false, issue)).body).toMatchObject({ branch: "try/ticket", linked: true });
    expect(JSON.parse(g("config", "--get", "branch.try/ticket.pervidereissue"))).toEqual(issue);
    g("branch", "-D", "try/ticket");
  }, 20000);

  test("F11.2 bad and taken names are refused (400 / 409), with the dialog's reason", async () => {
    const s0 = refs();
    const cases: [string, number, string][] = [
      ["-x", 400, "Can't start with “-”"],
      ["a..b", 400, "Can't contain “..”"],
      ["a b", 400, "Spaces aren't allowed"],
      ["x.lock", 400, "Can't end with “/” or “.lock”"],
      ["@", 400, "Not a valid branch name"],
      ["feat/", 400, "Can't end with “/” or “.lock”"],
      ["a".repeat(251), 400, "Too long (250 characters at most)"],
      ["HEAD", 400, "Not a valid branch name"],
      ["pervidere/x", 400, "Branches under pervidere/ belong to assistant threads"],
      ["feat/login", 409, "That name is taken"],
    ];
    for (const [name, status, why] of cases) {
      const r = await gitBranchAt(ctx(), root, name, S.D, false);
      expect([name.slice(0, 12), r.status, (r.body as { error: string }).error]).toEqual([name.slice(0, 12), status, why]);
      if (status === 400) expect(branchNameProblem(name)).toBe(why);
    }
    expect(branchNameProblem("feature/my-change")).toBeUndefined();
    expect(branchNameProblem("ünïcode+#1")).toBeUndefined();
    expect(refs()).toBe(s0);
  });

  test("F11.3 a sha that isn't a full commit hash → 400, nothing written", async () => {
    const s0 = refs();
    const tree = g("rev-parse", `${S.D}^{tree}`);
    for (const sha of ["HEAD", "main", "--all", S.D!.slice(0, 39), tree, "f".repeat(40)]) {
      const r = await gitBranchAt(ctx(), root, "ok-name", sha, false);
      expect([sha, r.status]).toEqual([sha, 400]);
    }
    expect(refs()).toBe(s0);
  });

  test("A21 'Switch to it' runs every switch guard before the branch is made", async () => {
    writeFileSync(join(root, "README.md"), "dirty\n");
    const r = await gitBranchAt(ctx(), root, "try/y", S.D, true);
    expect(r.status).toBe(409);
    expect(r.body).toMatchObject({ code: "dirty", files: ["README.md"] });
    expect(hasRef("refs/heads/try/y")).toBe(false);
  });

  test("A21 with 'Switch to it' on a clean tree: made and checked out", async () => {
    const r = await gitBranchAt(ctx(), root, "try/z", S.D, true);
    expect(r).toEqual({ status: 200, body: { branch: "try/z", sha: S.D, switched: true, from: "main" } });
    expect(g("symbolic-ref", "--short", "HEAD")).toBe("try/z");
    expect(g("rev-parse", "HEAD")).toBe(S.D!);
  });
});

describe("POST /switch", () => {
  test("F11.4 a clean tree: HEAD moves to the branch", async () => {
    const r = await gitSwitch(ctx(), root, "feat/login");
    expect(r).toEqual({ status: 200, body: { branch: "feat/login", from: "main", head: S.D } });
    expect(g("symbolic-ref", "--short", "HEAD")).toBe("feat/login");
    expect(g("status", "--porcelain", "--untracked-files=no")).toBe("");
  });

  test("GIT-4 F11.5 a modified tracked file → 409 dirty; its content, mtime and HEAD unchanged", async () => {
    const f = join(root, "README.md");
    writeFileSync(f, "my unsaved work\n");
    const m = statSync(f).mtimeMs;
    const w = where();
    const r = await gitSwitch(ctx(), root, "feat/login");
    expect(r).toMatchObject({ status: 409, body: { code: "dirty", error: "There are uncommitted changes: commit or stash them first.", files: ["README.md"] } });
    expect(readFileSync(f, "utf8")).toBe("my unsaved work\n");
    expect(statSync(f).mtimeMs).toBe(m);
    expect(where()).toBe(w);
  });

  test("GIT-4 A22 an ignored .env that the branch tracks → 409 clobber; content and mtime unchanged", async () => {
    g("switch", "-q", "-c", "env/tracked");
    writeFileSync(join(root, ".env"), "TRACKED=1\n");
    g("add", "-f", ".env");
    g("commit", "-qm", "track .env");
    g("switch", "-q", "main");
    expect(existsSync(join(root, ".env"))).toBe(false);
    writeFileSync(join(root, ".env"), "SECRET=mine\n");
    const m = statSync(join(root, ".env")).mtimeMs;
    const check = await gitSwitchCheck(root, "env/tracked", null);
    expect(check.clobber).toEqual([".env"]);
    expect(check.dirty).toEqual([]);
    const r = await gitSwitch(ctx(), root, "env/tracked");
    expect(r).toMatchObject({ status: 409, body: { code: "clobber", files: [".env"] } });
    expect(readFileSync(join(root, ".env"), "utf8")).toBe("SECRET=mine\n");
    expect(statSync(join(root, ".env")).mtimeMs).toBe(m);
    expect(g("symbolic-ref", "--short", "HEAD")).toBe("main");
    // the same guard on New branch + Switch to it
    const r2 = await gitBranchAt(ctx(), root, "env/again", g("rev-parse", "env/tracked"), true);
    expect(r2.body).toMatchObject({ code: "clobber" });
    expect(hasRef("refs/heads/env/again")).toBe(false);
  });

  test("GIT-4 A22 an ignored file where the branch needs a folder → 409 clobber; the file survives (code review B2)", async () => {
    g("switch", "-q", "-c", "build/tracked");
    mkdirSync(join(root, "out"), { recursive: true });
    writeFileSync(join(root, "out", "x.js"), "built\n");
    g("add", "-f", "out/x.js");
    g("commit", "-qm", "track out/x.js");
    g("switch", "-q", "main");
    writeFileSync(join(root, ".git", "info", "exclude"), "out\n");
    try {
      writeFileSync(join(root, "out"), "precious\n");
      const check = await gitSwitchCheck(root, "build/tracked", null);
      expect(check.clobber).toEqual(["out"]);
      const r = await gitSwitch(ctx(), root, "build/tracked");
      expect(r).toMatchObject({ status: 409, body: { code: "clobber", files: ["out"] } });
      expect(readFileSync(join(root, "out"), "utf8")).toBe("precious\n");
      expect(g("symbolic-ref", "--short", "HEAD")).toBe("main");
      // a deeper path under the same file is reported once
      expect((await gitBranchAt(ctx(), root, "build/again", g("rev-parse", "build/tracked"), true)).body).toMatchObject({ code: "clobber", files: ["out"] });
    } finally {
      rmSync(join(root, "out"), { force: true, recursive: true });
      writeFileSync(join(root, ".git", "info", "exclude"), "");
    }
  });

  test("a Claude thread's pervidere/ branch can't be switched to (code review S6)", async () => {
    g("branch", "pervidere/par-abc123", "feat/search");
    const w = where();
    const r = await gitSwitch(ctx(), root, "pervidere/par-abc123");
    expect(r).toMatchObject({ status: 400, body: { code: "thread_branch", error: "Branches under pervidere/ belong to assistant threads: switching to one isn't offered." } });
    expect(where()).toBe(w);
  });

  test("not a local branch, the current one, a remote name → 400", async () => {
    for (const b of ["nope", "origin/main", "origin/HEAD", "release/1.0", "main", "--force", "a..b"]) {
      expect([b, (await gitSwitch(ctx(), root, b)).status]).toEqual([b, 400]);
    }
  });

  test("a remote branch with no local twin: a tracking branch is made at its commit and checked out", async () => {
    const r = await gitSwitch(ctx(), root, "origin/release/1.0");
    expect(r).toEqual({ status: 200, body: { branch: "release/1.0", from: "main", head: S.R1, created: true, tracking: "origin/release/1.0" } });
    expect(g("symbolic-ref", "--short", "HEAD")).toBe("release/1.0");
    expect(g("rev-parse", "HEAD")).toBe(S.R1!);
    expect(g("config", "--get", "branch.release/1.0.merge")).toBe("refs/heads/release/1.0");
  });

  test("a remote branch with a local twin: the local one is checked out (its own commits kept)", async () => {
    const r = await gitSwitch(ctx(), root, "origin/feat/search");
    expect(r).toEqual({ status: 200, body: { branch: "feat/search", from: "main", head: S.G2 } });
    expect(g("symbolic-ref", "--short", "HEAD")).toBe("feat/search");
    expect(g("rev-parse", "HEAD")).toBe(S.G2!);
  });

  test("GIT-4 stash: true with uncommitted changes: stashed, then checked out; the stash holds the work", async () => {
    const f = join(root, "README.md");
    writeFileSync(f, "my unsaved work\n");
    const r = await gitSwitch(ctx(), root, "origin/release/1.0", true);
    expect(r).toMatchObject({ status: 200, body: { branch: "release/1.0", stashed: "Pervidere: changes on main before checking out release/1.0" } });
    expect(g("status", "--porcelain", "--untracked-files=no")).toBe("");
    expect(g("stash", "list", "--format=%s")).toContain("Pervidere: changes on main before checking out release/1.0");
    g("switch", "-q", "main");
    g("stash", "pop", "-q");
    expect(readFileSync(f, "utf8")).toBe("my unsaved work\n");
  });

  test("GIT-4 stash: true but the switch fails: the changes are popped back as they were", async () => {
    const f = join(root, "README.md");
    writeFileSync(f, "my unsaved work\n");
    const wt = join(tmp, "wt-stash");
    g("worktree", "add", "-q", wt, "feat/login");
    try {
      const r = await gitSwitch(ctx(), root, "feat/login", true);
      expect(r).toMatchObject({ status: 409, body: { code: "busy" } });
      expect((r.body as { error: string }).error).toContain("Your changes are back as they were.");
      expect(readFileSync(f, "utf8")).toBe("my unsaved work\n");
      expect(g("stash", "list")).toBe("");
      expect(g("symbolic-ref", "--short", "HEAD")).toBe("main");
    } finally {
      g("worktree", "remove", "--force", wt);
    }
  });

  test("a stash flag that isn't a boolean → 400", async () => {
    expect((await gitSwitch(ctx(), root, "feat/login", "yes")).status).toBe(400);
  });

  test("A21 a branch checked out in another worktree → 409 busy with git's reason", async () => {
    const wt = join(tmp, "wt");
    g("worktree", "add", "-q", wt, "fix/typo");
    try {
      const r = await gitSwitch(ctx(), root, "fix/typo");
      expect(r.status).toBe(409);
      expect(r.body).toMatchObject({ code: "busy" });
      expect((r.body as { error: string }).error).toMatch(/^fix\/typo is checked out in another worktree: .*already used by worktree/);
    } finally {
      g("worktree", "remove", "--force", wt);
    }
  });

  test("F11.9 hooks don't run: a post-checkout hook leaves no marker", async () => {
    const hook = join(root, ".git", "hooks", "post-checkout");
    mkdirSync(join(root, ".git", "hooks"), { recursive: true });
    writeFileSync(hook, `#!/bin/sh\ntouch "${join(tmp, "HOOK_RAN")}"\n`);
    chmodSync(hook, 0o755);
    try {
      expect((await gitSwitch(ctx(), root, "feat/search")).status).toBe(200);
      expect((await gitBranchAt(ctx(), root, "hooked", S.T, true)).status).toBe(200);
      expect(existsSync(join(tmp, "HOOK_RAN"))).toBe(false);
      // the hook itself works (so the test means something)
      g("switch", "-q", "main");
      expect(existsSync(join(tmp, "HOOK_RAN"))).toBe(true);
    } finally {
      rmSync(hook, { force: true });
      rmSync(join(tmp, "HOOK_RAN"), { force: true });
    }
  });
});

describe("guards shared by both writes", () => {
  test("F11.7 busy (Claude, a scan, a merge), a thread's copy, a path the app hasn't read", async () => {
    const s0 = refs();
    const w = where();
    const both = (c: GitWriteCtx, path = root) => Promise.all([gitBranchAt(c, path, "ok-name", S.D, false), gitSwitch(c, path, "feat/login")]);
    for (const r of await both(ctx({ workingIn: () => true }))) expect(r).toMatchObject({ status: 409, body: { code: "busy", error: "An assistant is working in this project: try again when it's done." } });
    for (const r of await both(ctx({ scanning: () => true }))) expect(r).toMatchObject({ status: 409, body: { code: "busy", error: "A read is running: try again in a moment." } });
    writeFileSync(join(root, ".git", "MERGE_HEAD"), S.D!);
    try {
      for (const r of await both(ctx())) expect(r).toMatchObject({ status: 409, body: { code: "busy" } });
    } finally {
      rmSync(join(root, ".git", "MERGE_HEAD"));
    }
    for (const r of await both(ctx({ knownRoot: () => false }))) expect(r.status).toBe(400);
    const threadsRoot = join(tmp, "tr");
    const folder = join(threadsRoot, "grp", "abcd1234");
    mkdirSync(join(folder, "tree"), { recursive: true });
    writeFileSync(join(folder, ".pervidere-thread"), JSON.stringify({ dataDir: tmp, commonDir: "x", repo: root, rootDir: root, branch: "pervidere/x-abcd12", base: "x", id: "abcd1234" }));
    for (const r of await both(ctx({ threadsRoot, knownRoot: () => true }), join(folder, "tree"))) expect(r).toMatchObject({ status: 400, body: { code: "thread" } });
    expect(refs()).toBe(s0);
    expect(where()).toBe(w);
  });

  test("Claude working anywhere in the repository counts, not only in the project folder (code review S5)", async () => {
    const inside = (a: string, b: string) => a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
    // the monorepo opened as two projects: Claude runs in root/docs, the switch comes from root/src
    const c = ctx({ knownRoot: (d) => d === join(root, "src"), workingIn: (d) => inside(d, join(root, "docs")) });
    const w = where();
    for (const r of await Promise.all([gitSwitch(c, join(root, "src"), "feat/login"), gitBranchAt(c, join(root, "src"), "ok-name", S.D, false)])) expect(r).toMatchObject({ status: 409, body: { code: "busy" } });
    expect(where()).toBe(w);
    expect(hasRef("refs/heads/ok-name")).toBe(false);
  });

  test("writes to one repository never interleave: a write waits for the one running (code review S7)", async () => {
    const order: string[] = [];
    let release!: () => void;
    const held = withRepoLock(root, async () => {
      order.push("other:start");
      await new Promise<void>((r) => (release = r));
      order.push("other:end");
    });
    const sw = gitSwitch(ctx(), root, "feat/search").then((r) => (order.push(`switch:${r.status}`), r));
    await Bun.sleep(150);
    expect(order).toEqual(["other:start"]);
    expect(g("symbolic-ref", "--short", "HEAD")).toBe("main");
    release();
    await held;
    expect((await sw).status).toBe(200);
    expect(order).toEqual(["other:start", "other:end", "switch:200"]);
  });

  test("a switch is refused while a thread of the project is being finished (code review S7)", async () => {
    const w = where();
    markFinishing(root, "abcd1234", true);
    try {
      expect(await gitSwitch(ctx(), root, "feat/search")).toMatchObject({ status: 409, body: { code: "busy" } });
    } finally {
      markFinishing(root, "abcd1234", false);
    }
    expect(where()).toBe(w);
  });

  test("F11.8 the router's gates: method, content type, body shape", async () => {
    const sp = new URLSearchParams();
    for (const sub of ["/branch-at", "/switch"]) {
      expect((await gitWriteRequest(sub, "GET", "", undefined, sp, ctx()))?.status).toBe(405);
      expect((await gitWriteRequest(sub, "POST", "text/plain", { path: root }, sp, ctx()))?.status).toBe(415);
      expect((await gitWriteRequest(sub, "POST", "application/json", undefined, sp, ctx()))?.status).toBe(400);
      expect((await gitWriteRequest(sub, "POST", "application/json", [1], sp, ctx()))?.status).toBe(400);
    }
    expect(await gitWriteRequest("/log", "GET", "", undefined, sp, ctx())).toBeNull();
    expect((await gitWriteRequest("/switch-check", "POST", "application/json", {}, sp, ctx()))?.status).toBe(405);
    expect((await gitWriteRequest("/switch-check", "GET", "", undefined, new URLSearchParams({ path: root, branch: "--x" }), ctx()))?.status).toBe(400);
    expect((await gitWriteRequest("/switch-check", "GET", "", undefined, new URLSearchParams({ path: root }), ctx()))?.status).toBe(400);
    expect((await gitWriteRequest("/branch-at", "POST", "application/json", { path: root, name: "ok", sha: S.D, switch: "yes" }, sp, ctx()))?.status).toBe(400);
  });

  test("F11.10 / A23 readOnlyRefusal refuses the real argument arrays and the plain forms", () => {
    for (const args of [
      [...NOHOOKS, "branch", "--no-track", "--", "try/x", S.D!],
      [...NOHOOKS, "switch", "--no-guess", "--", "feat/login"],
      ["branch", "--no-track", "--", "try/x", S.D!],
      ["switch", "--no-guess", "--", "feat/login"],
      ["branch", "try/x"],
      ["switch", "feat/login"],
    ])
      expect([args.join(" "), typeof readOnlyRefusal(root, args)]).toEqual([args.join(" "), "string"]);
  });
});

describe("GET /switch-check", () => {
  test("A22 the confirmation's counts: files that differ, dirty files, nothing in the way", async () => {
    const differ = g("diff", "--name-only", "--no-renames", "HEAD", "feat/login").split("\n").filter(Boolean).length;
    const c = await gitSwitchCheck(root, "feat/login", null);
    expect(c).toEqual({ files: differ, dirty: [], clobber: [] });
    writeFileSync(join(root, "README.md"), "dirty\n");
    expect((await gitSwitchCheck(root, "feat/login", null)).dirty).toEqual(["README.md"]);
    expect((await gitSwitchCheck(root, null, S.T!)).files).toBe(g("diff", "--name-only", "--no-renames", "HEAD", S.T!).split("\n").filter(Boolean).length);
    expect((await gitSwitchCheck(root, "nope", null)).error).toContain("no branch named nope");
    const r = await gitWriteRequest("/switch-check", "GET", "", undefined, new URLSearchParams({ path: root, branch: "feat/login" }), ctx());
    expect(r?.status).toBe(200);
    expect(r?.body).toMatchObject({ files: differ, dirty: ["README.md"], clobber: [] });
  });

  test("a remote branch: the check names the local branch, whether it's made, and how far behind it is", async () => {
    expect(await gitSwitchCheck(root, "origin/release/1.0", null)).toMatchObject({ local: "release/1.0", create: true, dirty: [], clobber: [] });
    g("branch", "-f", "release/1.0", S.M1!);
    expect(await gitSwitchCheck(root, "origin/release/1.0", null)).toMatchObject({ local: "release/1.0", behind: 1 });
    const local = await gitSwitchCheck(root, "feat/login", null);
    expect(local.local).toBeUndefined();
    expect(local.create).toBeUndefined();
  });

  test("a case-insensitive disk: the check reads core.ignorecase like the switch does (impl review S1)", async () => {
    // macOS: HEAD tracks README.md and the branch adds readme.md, the same file on that disk
    g("switch", "-q", "-c", "case/lower");
    writeFileSync(join(root, "readme.md"), "lower\n");
    g("add", "readme.md");
    g("commit", "-qm", "add readme.md");
    g("switch", "-q", "main");
    writeFileSync(join(root, "readme.md"), "on disk\n"); // stands for README.md seen through a folding disk
    g("config", "core.ignorecase", "true");
    try {
      const check = await gitSwitchCheck(root, "case/lower", null);
      const post = await switchDiff(root, g("rev-parse", "case/lower")); // what POST /switch's guard runs, not read only
      expect(check.error).toBeUndefined();
      expect(check.clobber).toEqual(post.clobber);
      expect(check.clobber).toEqual([]);
    } finally {
      g("config", "--unset", "core.ignorecase");
      rmSync(join(root, "readme.md"), { force: true });
    }
  });
});

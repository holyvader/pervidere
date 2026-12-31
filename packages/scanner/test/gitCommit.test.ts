import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { git } from "../src/git.ts";
import { changesText, cleanMessage, commitFailure, commitFilesOf, COMMIT_PROMPT, fakeMessage, gitCommit, gitCommitMessage, gitCommitRequest, gitPush, messageProblem, pathProblem, pathspecs, pushFailure } from "../src/gitCommit.ts";
import type { GitWriteCtx } from "../src/gitWrite.ts";
import { userPath } from "../src/userPath.ts";
import { createThread } from "../src/threads.ts";

/* The Changes panel's Commit dialog: commit only the ticked files, push, Claude's message. */

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-gitcommit-")));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const ID = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
// the server's git calls read process.env: an identity and no global config for them too
Object.assign(process.env, ID);
const run = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "init.defaultBranch=main", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8", env: { ...process.env, ...ID } }).trim();

let n = 0;
let root = "";
let remote = "";
const ctx = (over: Partial<GitWriteCtx> = {}): GitWriteCtx => ({ threadsRoot: join(tmp, "threads"), dataDir: tmp, knownRoot: (d) => d === root, ...over });

beforeEach(() => {
  n++;
  remote = join(tmp, `remote${n}.git`);
  root = join(tmp, `repo${n}`);
  run(tmp, "init", "-q", "--bare", remote);
  mkdirSync(join(root, "src"), { recursive: true });
  run(root, "init", "-q");
  run(root, "config", "commit.gpgsign", "false");
  writeFileSync(join(root, "a.ts"), "export const a = 1;\n");
  writeFileSync(join(root, "b.ts"), "export const b = 1;\n");
  writeFileSync(join(root, "src", "c.ts"), "export const c = 1;\n");
  run(root, "add", "-A");
  run(root, "commit", "-q", "-m", "init");
  run(root, "remote", "add", "origin", remote);
});

describe("input checks", () => {
  test("FILE-2 paths stay inside the project and out of .git", () => {
    expect(pathProblem("src/a.ts")).toBeUndefined();
    expect(pathProblem("/etc/passwd")).toContain("relative");
    expect(pathProblem("../x")).toContain("outside");
    expect(pathProblem("a/../../x")).toContain("outside");
    expect(pathProblem(".git/config")).toContain(".git");
    expect(pathProblem("")).toBeDefined();
    expect(commitFilesOf([])).toBe("Pick at least one file to commit");
    expect(commitFilesOf([{ file: "a.ts", from: "../b" }])).toContain("outside");
    expect(commitFilesOf([{ file: "a.ts" }, { file: "n.ts", from: "o.ts" }])).toEqual([{ file: "a.ts" }, { file: "n.ts", from: "o.ts" }]);
    expect(pathspecs([{ file: "n.ts", from: "o.ts" }, { file: "*.ts" }])).toEqual([":(literal)n.ts", ":(literal)o.ts", ":(literal)*.ts"]);
  });
  test("a message is required, kept as written", () => {
    expect(messageProblem("  ")).toBe("Write a commit message");
    expect(messageProblem("Fix #12")).toBeUndefined();
  });
  test("routes: POST JSON only; GET /commit stays the Git log's", async () => {
    expect(await gitCommitRequest("/commit", "POST", "application/json", {}, ctx())).toBeNull();
    expect((await gitCommitRequest("/push", "GET", "", undefined, ctx()))!.status).toBe(405);
    expect((await gitCommitRequest("/push", "POST", "text/plain", {}, ctx()))!.status).toBe(415);
  });
});

describe("commit", () => {
  test("GIT-2 only the ticked files go in; another staged file stays staged and out", async () => {
    writeFileSync(join(root, "a.ts"), "export const a = 2;\n");
    writeFileSync(join(root, "b.ts"), "export const b = 2;\n");
    writeFileSync(join(root, "src", "new.ts"), "export const n = 1;\n");
    rmSync(join(root, "src", "c.ts"));
    run(root, "add", "b.ts"); // staged before, not ticked
    const r = await gitCommit(ctx(), root, [{ file: "a.ts" }, { file: "src/new.ts" }, { file: "src/c.ts" }], "Change a, add new, drop c\n\nFix #12", true);
    expect(r.status).toBe(200);
    const body = r.body as { sha: string; branch: string; files: number };
    expect(body).toMatchObject({ branch: "main", files: 3 });
    expect(run(root, "rev-parse", "HEAD")).toBe(body.sha);
    expect(run(root, "log", "-1", "--format=%B")).toBe("Change a, add new, drop c\n\nFix #12");
    expect(run(root, "show", "--name-status", "--format=", "HEAD")).toBe("M\ta.ts\nD\tsrc/c.ts\nA\tsrc/new.ts");
    // b.ts: still staged, still changed
    expect(run(root, "status", "--porcelain")).toBe("M  b.ts");
  });

  test("a path that matches nothing is refused in words; nothing is committed", async () => {
    const head = run(root, "rev-parse", "HEAD");
    const r = await gitCommit(ctx(), root, [{ file: "gone.ts" }], "x", true);
    expect(r.status).toBe(400);
    expect((r.body as { error: string }).error).toMatch(/gone|no changes/);
    expect(run(root, "rev-parse", "HEAD")).toBe(head);
  });

  test("a failing pre-commit hook stops it (its words shown); hooks off commits", async () => {
    writeFileSync(join(root, ".git", "hooks", "pre-commit"), "#!/bin/sh\necho 'prettier: payments.json is broken' >&2\nexit 1\n");
    chmodSync(join(root, ".git", "hooks", "pre-commit"), 0o755);
    writeFileSync(join(root, "a.ts"), "export const a = 3;\n");
    const r = await gitCommit(ctx(), root, [{ file: "a.ts" }], "with hooks", true);
    expect(r.status).toBe(400);
    expect((r.body as { error: string }).error).toContain("payments.json is broken");
    const off = await gitCommit(ctx(), root, [{ file: "a.ts" }], "without hooks", false);
    expect(off.status).toBe(200);
    expect(run(root, "log", "-1", "--format=%s")).toBe("without hooks");
  });

  test("IDE-125 of a hook's long output its end is kept, without colours", () => {
    const said = commitFailure(`.husky/pre-commit\n${"ok some/file.ts\n".repeat(2000)}\x1b[31m✖ no-unused-vars in cookie.ts\x1b[0m\nhusky - pre-commit script failed`);
    expect(said).toStartWith("A git hook stopped the commit:\n…\nok some/file.ts\n");
    expect(said).toEndWith("✖ no-unused-vars in cookie.ts\nhusky - pre-commit script failed");
    expect(said.length).toBeLessThan(4100);
  });

  test("IDE-125 hooks run with the terminal's PATH, not only the app's", async () => {
    const yours = await userPath();
    writeFileSync(join(root, ".git", "hooks", "pre-commit"), `#!/bin/sh\necho "$PATH" > "${join(root, ".git", "seen")}"\n`);
    chmodSync(join(root, ".git", "hooks", "pre-commit"), 0o755);
    writeFileSync(join(root, "a.ts"), "export const a = 9;\n");
    // as opened from the Finder
    const path = process.env.PATH;
    process.env.PATH = "/usr/bin:/bin";
    try {
      expect((await gitCommit(ctx(), root, [{ file: "a.ts" }], "path", true)).status).toBe(200);
    } finally {
      process.env.PATH = path;
    }
    expect(yours).toContain("/.volta/bin");
    expect(readFileSync(join(root, ".git", "seen"), "utf8")).toContain("/.volta/bin");
  });

  test("a git that ends without reading its input is no crash: its own answer counts", async () => {
    const input = "x".repeat(8 * 1024 * 1024);
    expect((await git(root, ["rev-parse", "--is-inside-work-tree"], undefined, undefined, input)).trim()).toBe("true");
    await expect(git(root, ["rev-parse", "--verify", "nope"], undefined, undefined, input)).rejects.toThrow(/nope|single revision/);
  });

  test("guards: a project the app hasn't read, Claude working there", async () => {
    writeFileSync(join(root, "a.ts"), "export const a = 4;\n");
    expect((await gitCommit(ctx({ knownRoot: () => false }), root, [{ file: "a.ts" }], "x", true)).status).toBe(400);
    expect((await gitCommit(ctx({ workingIn: () => true }), root, [{ file: "a.ts" }], "x", true)).status).toBe(409);
    expect(run(root, "log", "-1", "--format=%s")).toBe("init");
  });
});

describe("push", () => {
  test("a branch without upstream is published with -u; then a plain push", async () => {
    const r = await gitPush(ctx(), root, true);
    expect(r).toEqual({ status: 200, body: { branch: "main", remote: "origin", upstream: "origin/main", created: true } });
    expect(run(remote, "rev-parse", "main")).toBe(run(root, "rev-parse", "HEAD"));
    writeFileSync(join(root, "a.ts"), "export const a = 5;\n");
    expect((await gitCommit(ctx(), root, [{ file: "a.ts" }], "five", true)).status).toBe(200);
    const again = await gitPush(ctx(), root, true);
    expect(again.body).toMatchObject({ created: false, upstream: "origin/main" });
    expect(run(remote, "log", "-1", "--format=%s", "main")).toBe("five");
  });

  test("GIT-3 a rejected push says to pull first; it never forces", async () => {
    await gitPush(ctx(), root, true);
    // someone else pushed meanwhile
    const other = join(tmp, `other${n}`);
    run(tmp, "clone", "-q", remote, other);
    writeFileSync(join(other, "b.ts"), "export const b = 9;\n");
    run(other, "commit", "-qam", "theirs");
    run(other, "push", "-q");
    writeFileSync(join(root, "a.ts"), "export const a = 6;\n");
    await gitCommit(ctx(), root, [{ file: "a.ts" }], "mine", true);
    const r = await gitPush(ctx(), root, true);
    expect(r.status).toBe(400);
    expect((r.body as { error: string }).error).toBe("origin has commits you don't have yet. Pull first, then push again.");
    expect(run(remote, "log", "-1", "--format=%s", "main")).toBe("theirs");
  });

  test("no remote, detached HEAD", async () => {
    run(root, "remote", "remove", "origin");
    expect((await gitPush(ctx(), root, true)).body).toMatchObject({ code: "no_remote" });
    run(root, "checkout", "-q", "--detach");
    expect((await gitPush(ctx(), root, true)).body).toMatchObject({ code: "detached" });
  });
});

describe("commit message", () => {
  test("the changes Claude reads: the diff and new files' text", async () => {
    writeFileSync(join(root, "a.ts"), "export const a = 7;\n");
    writeFileSync(join(root, "src", "fresh.ts"), "export const fresh = true;\n");
    const t = await changesText(root, [{ file: "a.ts" }, { file: "src/fresh.ts" }]);
    expect(t).toContain("-export const a = 1;");
    expect(t).toContain("+export const a = 7;");
    expect(t).toContain("--- new file src/fresh.ts\nexport const fresh = true;");
    expect(COMMIT_PROMPT("feat: x", t)).toContain("Match the style of this repository's recent subjects:\nfeat: x");
  });
  test("Claude's answer is cleaned: fences, quotes, a lead", () => {
    expect(cleanMessage("```\nFix a\n\nBody\n```")).toBe("Fix a\n\nBody");
    expect(cleanMessage('"Fix a"')).toBe("Fix a");
    expect(cleanMessage("Commit message:\nFix a")).toBe("Fix a");
  });
  test("the fake agent's message (tests)", async () => {
    process.env.PERVIDERE_FAKE_AGENT = "1";
    try {
      const r = await gitCommitMessage(ctx(), root, [{ file: "src/a.ts" }, { file: "b.ts" }], undefined);
      expect(r).toEqual({ status: 200, body: { message: fakeMessage([{ file: "src/a.ts" }, { file: "b.ts" }]) } });
      expect(fakeMessage([{ file: "src/a.ts" }])).toBe("Update a.ts\n\n- src/a.ts");
    } finally {
      delete process.env.PERVIDERE_FAKE_AGENT;
    }
  });
  test("failures in words", () => {
    expect(commitFailure("Author identity unknown\n*** Please tell me who you are.")).toContain("user.name");
    expect(pushFailure("fatal: could not read Username for 'https://github.com': terminal prompts disabled", "origin")).toContain("couldn't sign in to origin");
  });
});

describe("a flow's run in its own copy", () => {
  test("its steps commit and push there, on its own branch; a thread of yours, or a finished run, is refused", async () => {
    run(root, "push", "-q", "-u", "origin", "main");
    const t = await createThread(ctx(), root, "nightly", true, true);
    writeFileSync(join(t.dir!, "a.ts"), "export const a = 9;\n");
    const c = await gitCommit(ctx(), t.dir!, [{ file: "a.ts" }], "By the flow", true);
    expect(c.body).toMatchObject({ branch: t.branch!, files: 1 });
    const p = await gitPush(ctx(), t.dir!, true);
    expect(p.body).toMatchObject({ branch: t.branch!, created: true });
    expect(run(remote, "log", "-1", "--format=%s", t.branch!)).toBe("By the flow");
    // your checkout is as it was
    expect(run(root, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
    expect(run(root, "status", "--porcelain")).toBe("");
    const mine = await createThread(ctx(), root, "mine", true);
    writeFileSync(join(mine.dir!, "a.ts"), "export const a = 8;\n");
    expect((await gitCommit(ctx(), mine.dir!, [{ file: "a.ts" }], "x", true)).body).toMatchObject({ error: "Threads have their own branch: switch to Main first." });
    // a project the app hasn't read
    expect((await gitPush(ctx({ knownRoot: () => false }), t.dir!, true)).status).toBe(400);
  });
});

import { afterAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gitInit, gitWriteRequest, type GitWriteCtx } from "../src/gitWrite.ts";
import { withRepoLock } from "../src/repoLock.ts";
import { markFinishing } from "../src/threads.ts";

/* POST /api/git/init (owner feedback OF2): a new repository in a read project that isn't in git. */

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "rae-gitinit-")));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
// git's own default branch for these tests (a global config of its own: never the machine's)
const config = join(tmp, "gitconfig");
writeFileSync(config, "[init]\n\tdefaultBranch = trunk\n");
const saved = { global: process.env.GIT_CONFIG_GLOBAL, nosystem: process.env.GIT_CONFIG_NOSYSTEM };
process.env.GIT_CONFIG_GLOBAL = config;
process.env.GIT_CONFIG_NOSYSTEM = "1";
afterAll(() => {
  if (saved.global === undefined) delete process.env.GIT_CONFIG_GLOBAL;
  else process.env.GIT_CONFIG_GLOBAL = saved.global;
  if (saved.nosystem === undefined) delete process.env.GIT_CONFIG_NOSYSTEM;
  else process.env.GIT_CONFIG_NOSYSTEM = saved.nosystem;
});

let n = 0;
/** A fresh project folder outside any repository, with a file in it. */
const folder = () => {
  const d = join(tmp, `p${++n}`);
  mkdirSync(join(d, "src"), { recursive: true });
  writeFileSync(join(d, "src/a.ts"), "export const a = 1;\n");
  return d;
};
const ctx = (known: string[], over: Partial<GitWriteCtx> = {}): GitWriteCtx => ({ threadsRoot: join(tmp, "threads"), dataDir: tmp, knownRoot: (d) => known.includes(d), ...over });
const g = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, LC_ALL: "C" } }).trim();
const code = (r: { body: unknown }) => (r.body as { code?: string }).code;

describe("POST /init", () => {
  test("a read project outside git becomes a repository on git's default branch; nothing else changes", async () => {
    const d = folder();
    const r = await gitInit(ctx([d]), d);
    expect(r).toEqual({ status: 200, body: { root: d, branch: "trunk" } });
    expect(g(d, "rev-parse", "--show-toplevel")).toBe(d);
    expect(g(d, "symbolic-ref", "--short", "HEAD")).toBe("trunk");
    // no commit, the file untracked (nothing staged for the person)
    expect(() => g(d, "rev-parse", "--verify", "--quiet", "HEAD")).toThrow();
    expect(g(d, "status", "--porcelain")).toBe("?? src/");
  });

  test("a second init, a folder inside a repository, a .git entry: refused (409)", async () => {
    const d = folder();
    expect((await gitInit(ctx([d]), d)).status).toBe(200);
    const again = await gitInit(ctx([d]), d);
    expect([again.status, code(again)]).toEqual([409, "exists"]);
    // a subfolder of a repository opened as its own project
    const inner = join(d, "src");
    const sub = await gitInit(ctx([inner]), inner);
    expect([sub.status, code(sub)]).toEqual([409, "exists"]);
    expect(existsSync(join(inner, ".git"))).toBe(false);
    // a .git file (a worktree link, or junk) is never replaced
    const f = folder();
    writeFileSync(join(f, ".git"), "gitdir: /nowhere\n");
    const dotgit = await gitInit(ctx([f]), f);
    expect([dotgit.status, code(dotgit)]).toEqual([409, "exists"]);
  });

  test("only absolute paths to real folders the app has read; never a symbolic link", async () => {
    const d = folder();
    const link = join(tmp, `link${n}`);
    symlinkSync(d, link);
    const cases: [unknown, string[], number][] = [
      [undefined, [d], 400],
      [42, [d], 400],
      ["", [d], 400],
      ["relative/path", [d], 400],
      [`${d}\0x`, [d], 400],
      [join(d, "src/a.ts"), [join(d, "src/a.ts")], 400],
      [join(tmp, "missing"), [join(tmp, "missing")], 400],
      [link, [d, link], 400],
      // a folder the app hasn't read
      [d, [], 400],
    ];
    for (const [path, known, status] of cases) {
      const r = await gitInit(ctx(known), path);
      expect([path, r.status]).toEqual([path, status]);
    }
    expect(existsSync(join(d, ".git"))).toBe(false);
  });

  test("busy: Claude working there, a scan, a thread being finished (409)", async () => {
    const d = folder();
    for (const over of [{ workingIn: (x: string) => x === d }, { scanning: () => true }] as Partial<GitWriteCtx>[]) {
      const r = await gitInit(ctx([d], over), d);
      expect([r.status, code(r)]).toEqual([409, "busy"]);
    }
    markFinishing(d, "abcd1234", true);
    try {
      const r = await gitInit(ctx([d]), d);
      expect([r.status, code(r)]).toEqual([409, "busy"]);
    } finally {
      markFinishing(d, "abcd1234", false);
    }
    expect(existsSync(join(d, ".git"))).toBe(false);
  });

  test("serialised with the folder's other writes (repoLock): it waits for one that runs", async () => {
    const d = folder();
    const order: string[] = [];
    let release!: () => void;
    const held = withRepoLock(d, () => new Promise<void>((r) => (release = () => (order.push("other"), r()))));
    const init = gitInit(ctx([d]), d).then((r) => (order.push("init"), r));
    await Bun.sleep(50);
    expect(order).toEqual([]);
    expect(existsSync(join(d, ".git"))).toBe(false);
    release();
    await held;
    expect((await init).status).toBe(200);
    expect(order).toEqual(["other", "init"]);
  });

  test("the router: POST + JSON only, the body's path", async () => {
    const d = folder();
    const sp = new URLSearchParams();
    expect((await gitWriteRequest("/init", "GET", "application/json", { path: d }, sp, ctx([d])))?.status).toBe(405);
    expect((await gitWriteRequest("/init", "POST", "text/plain", { path: d }, sp, ctx([d])))?.status).toBe(415);
    expect((await gitWriteRequest("/init", "POST", "application/json", [d], sp, ctx([d])))?.status).toBe(400);
    const r = await gitWriteRequest("/init", "POST", "application/json", { path: d }, sp, ctx([d]));
    expect(r).toEqual({ status: 200, body: { root: d, branch: "trunk" } });
  });
});

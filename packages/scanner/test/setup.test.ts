import { afterAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SetupInfo } from "@pervidere/schema";
import { gitBranchRequest } from "../src/gitBranchRoutes.ts";
import { remoteWords, runCommand } from "../src/setup.ts";
import type { ThreadsCtx } from "../src/threads.ts";
import { gitCreateWorktree } from "../src/worktrees.ts";

/* What a fresh checkout needs before it runs (the Welcome tab): read, and the environment files copied. */

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-setup-")));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const g = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } }).trim();
const ctx = (over: Partial<ThreadsCtx> = {}): ThreadsCtx => ({ threadsRoot: join(tmp, "threads"), worktreesRoot: join(tmp, "wts"), dataDir: tmp, knownRoot: () => true, ...over });
let n = 0;
function repo(files: Record<string, string> = {}) {
  const dir = join(tmp, `r${n++}`);
  mkdirSync(dir);
  g(dir, "init", "-q", "-b", "main");
  const pkg = { name: "web-app", scripts: { dev: "next dev", build: "next build" }, dependencies: { next: "^15.1.0", react: "19.0.0" } };
  for (const [f, text] of Object.entries({ "package.json": JSON.stringify(pkg), "pnpm-lock.yaml": "", ".gitignore": "node_modules\n.env*\n!.env.example\n", "README.md": "# Hi\n", ...files })) writeFileSync(join(dir, f), text);
  g(dir, "add", ".");
  g(dir, "commit", "-qm", "first");
  return dir;
}
const call = (sub: string, path: string, c = ctx()) => gitBranchRequest(sub, "POST", "application/json", { path }, c);
const info = async (path: string) => (await call("/setup", path)).body as SetupInfo;
const tree = async (dir: string, branch: string) => ((await gitCreateWorktree(ctx(), dir, branch, undefined, undefined)).body as { dir: string }).dir;

describe("what a checkout needs", () => {
  test("a new worktree: packages, the main checkout's .env files, the dev script", async () => {
    const main = repo();
    writeFileSync(join(main, ".env.local"), "KEY=1\n");
    mkdirSync(join(main, "node_modules"));
    const wt = await tree(main, "acme-7");
    expect(await info(wt)).toEqual({
      dir: wt,
      kind: "worktree",
      mainDir: main,
      branch: "acme-7",
      base: "main",
      behind: 0,
      stack: ["Next.js 15", "React 19"],
      install: { command: "pnpm install", done: false },
      env: { from: "main", files: [".env.local"], done: false },
      dev: { script: "dev", command: "pnpm dev" },
      readme: "README.md",
    });
    expect((await info(main)).install?.done).toBe(true);
    expect((await info(main)).kind).toBe("main");
  });
  test("a clone: its example file; a folder with nothing to do has no steps", async () => {
    const clone = repo({ ".env.example": "KEY=\n" });
    expect((await info(clone)).env).toEqual({ from: "example", example: ".env.example", files: [".env.local"], done: false });
    const plain = join(tmp, "plain");
    mkdirSync(plain);
    expect(await info(plain)).toEqual({ dir: plain, kind: "folder", stack: [] });
  });
  test("the remote in words, no sign-in in it", () => {
    expect(remoteWords("git@github.com:acme/web-app.git")).toBe("github.com/acme/web-app");
    expect(remoteWords("https://me:secret@github.com/acme/web-app.git")).toBe("github.com/acme/web-app");
    expect(remoteWords("ssh://git@git.corp.test:2222/qt/demo.git")).toBe("git.corp.test/qt/demo");
  });
});

describe("copying the environment files", () => {
  test("from the main checkout, kept private, never over a file; asked again, nothing", async () => {
    const main = repo();
    writeFileSync(join(main, ".env.local"), "KEY=1\n");
    chmodSync(join(main, ".env.local"), 0o600);
    writeFileSync(join(main, ".env"), "A=main\n");
    const wt = await tree(main, "envs");
    writeFileSync(join(wt, ".env"), "A=mine\n");
    expect((await call("/setup-env", wt)).body).toEqual({ copied: [".env.local"] });
    expect(readFileSync(join(wt, ".env.local"), "utf8")).toBe("KEY=1\n");
    expect(statSync(join(wt, ".env.local")).mode & 0o777).toBe(0o600);
    expect(readFileSync(join(wt, ".env"), "utf8")).toBe("A=mine\n");
    expect((await info(wt)).env).toEqual({ from: "here", files: [".env", ".env.local"], done: true });
    expect((await call("/setup-env", wt)).body).toEqual({ copied: [] });
  });
  test("a link is neither read nor written through", async () => {
    const main = repo({ ".env.example": "KEY=\n" });
    const outside = join(tmp, "outside.txt");
    symlinkSync(outside, join(main, ".env.local"));
    const r = await call("/setup-env", main);
    expect(r.body).toEqual({ copied: [] });
    expect(existsSync(outside)).toBe(false);
    expect(lstatSync(join(main, ".env.local")).isSymbolicLink()).toBe(true);
    const wt = await tree(main, "links");
    writeFileSync(outside, "secret");
    expect((await info(wt)).env?.from).toBe("example");
  });
  test("only a project the app has read; POST only", async () => {
    const main = repo({ ".env.example": "KEY=\n" });
    expect((await call("/setup-env", main, ctx({ knownRoot: () => false }))).status).toBe(400);
    expect((await call("/setup", main, ctx({ knownRoot: () => false }))).status).toBe(400);
    expect((await gitBranchRequest("/setup-env", "GET", "application/json", { path: main }, ctx())).status).toBe(405);
    expect(existsSync(join(main, ".env.local"))).toBe(false);
  });
});

test("npm runs a script with run, the others by name", () => {
  expect(runCommand("npm", "dev")).toBe("npm run dev");
  expect(runCommand("pnpm", "dev")).toBe("pnpm dev");
});

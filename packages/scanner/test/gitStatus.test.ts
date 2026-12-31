import { afterAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gitStatus } from "../src/gitApi.ts";
import { revertFile } from "../src/revert.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "pv-status-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });
const put = (file: string, text: string) => {
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, text);
};
/** What a test must never change in the user's repo by reading it. */
const state = (repo: string) => ({
  head: sh(repo, "rev-parse", "HEAD"),
  branch: sh(repo, "branch", "--show-current"),
  status: sh(repo, "status", "--porcelain=v2", "--untracked-files=all"),
  stash: sh(repo, "stash", "list"),
  index: readFileSync(join(repo, ".git/index")).toString("base64"),
});

describe("Changes view: git status", () => {
  const repo = join(root, "mono");
  const web = join(repo, "web");
  put(join(web, "src/App.tsx"), "export const App = 1;\n");
  put(join(web, "src/Old.tsx"), "old\n");
  put(join(web, "src/Space.tsx"), "a\n");
  put(join(repo, "api/server.ts"), "api v1\n");
  sh(repo, "init", "-q", "-b", "main");
  sh(repo, "add", "-A");
  sh(repo, "commit", "-qm", "init");
  sh(repo, "checkout", "-qb", "feat/x");
  put(join(web, "src/Feature.tsx"), "feature\n");
  sh(repo, "add", "-A");
  sh(repo, "commit", "-qm", "feature");

  put(join(web, "src/App.tsx"), "export const App = 2;\nexport const B = 3;\n"); // modified
  rmSync(join(web, "src/Old.tsx")); // deleted
  put(join(web, "src/New.tsx"), "new\n"); // untracked
  put(join(web, "src/Space.tsx"), "a  \n"); // whitespace only: still a change
  put(join(web, ".explorer/cache/x.json"), "{}"); // the scanner's cache: never listed
  put(join(repo, "api/server.ts"), "api v2\n"); // outside the project folder

  test("the project folder's files against HEAD, whitespace changes and untracked files included, nothing written", async () => {
    const before = state(repo);
    const s = await gitStatus(web);
    expect(state(repo)).toEqual(before);
    expect(s.compared?.ref).toBe("HEAD");
    expect(s.files.map((f) => `${f.status} ${f.path}`)).toEqual(["modified src/App.tsx", "untracked src/New.tsx", "deleted src/Old.tsx", "modified src/Space.tsx"]);
    expect(s.files[0]).toMatchObject({ additions: 2, deletions: 1 });
  });

  test("GIT-8 what changed elsewhere in the repository comes apart; the repository opened itself has it among its own", async () => {
    const s = await gitStatus(web);
    expect(s.outside).toEqual([{ path: "../api/server.ts", status: "modified", additions: 1, deletions: 1 }]);
    const whole = await gitStatus(repo);
    expect(whole.outside).toBeUndefined();
    expect(whole.files.map((f) => f.path)).toContain("api/server.ts");
  });

  test("the branch is the repository's", async () => {
    const s = await gitStatus(web);
    expect(s.repo?.branch).toBe("feat/x");
  });

  test("against the base branch: from the merge-base, so the branch's commits are in it too", async () => {
    const s = await gitStatus(web, "base");
    expect(s.compared?.ref).toBe("main");
    expect(s.files.map((f) => `${f.status} ${f.path}`)).toContain("added src/Feature.tsx");
  });

  test("not a repository: no files, no error", async () => {
    const plain = join(root, "plain");
    mkdirSync(plain, { recursive: true });
    const s = await gitStatus(plain);
    expect(s.repo).toBeNull();
    expect(s.files).toEqual([]);
  });

  test("revert one file: back as committed, the others untouched; a new file goes; a backup is kept", async () => {
    const r = await revertFile(web, "src/App.tsx");
    expect(r.backup).toMatch(/^[0-9a-f]{40}$/);
    expect(readFileSync(join(web, "src/App.tsx"), "utf8")).toBe("export const App = 1;\n");
    expect(existsSync(join(web, "src/New.tsx"))).toBe(true);
    await revertFile(web, "src/New.tsx");
    expect(existsSync(join(web, "src/New.tsx"))).toBe(false);
    await revertFile(web, "src/Old.tsx");
    expect(readFileSync(join(web, "src/Old.tsx"), "utf8")).toBe("old\n");
    expect((await gitStatus(web)).files.map((f) => f.path)).toEqual(["src/Space.tsx"]);
    // the backup has the edit
    expect(sh(repo, "show", `${r.backup}:web/src/App.tsx`)).toContain("App = 2");
  });

  test("revert refuses paths outside the project folder", async () => {
    await expect(revertFile(web, "../api/server.ts")).rejects.toThrow(/Not a project file/);
    expect(readFileSync(join(repo, "api/server.ts"), "utf8")).toBe("api v2\n");
  });
});

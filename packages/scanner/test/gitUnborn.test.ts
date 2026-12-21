import { afterAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EMPTY_TREE, gitOverview, gitSource, gitStatus } from "../src/gitApi.ts";
import { changesText, gitCommit } from "../src/gitCommit.ts";
import type { GitWriteCtx } from "../src/gitWrite.ts";

/*
 * Code review #3: right after Git → Initialize the repository has no commit (an unborn HEAD). The
 * Changes view lists every file as new and its Commit dialog makes the first commit; afterwards the
 * repository reads as any other.
 */

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "rae-unborn-")));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const ID = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
Object.assign(process.env, ID);
const run = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "init.defaultBranch=main", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8", env: { ...process.env, ...ID } }).trim();
let n = 0;
/** A fresh `git init` with files and no commit; `sub`: the project is a folder inside it. */
function fresh(objectFormat?: "sha256") {
  const root = join(tmp, `repo${++n}`);
  mkdirSync(join(root, "web", "src"), { recursive: true });
  run(root, "init", "-q", ...(objectFormat ? [`--object-format=${objectFormat}`] : []));
  run(root, "config", "commit.gpgsign", "false");
  writeFileSync(join(root, "web", "package.json"), "{}\n");
  writeFileSync(join(root, "web", "src", "App.tsx"), "export const App = 1;\nexport const B = 2;\n");
  writeFileSync(join(root, "README.md"), "outside the project\n");
  return root;
}
const ctx = (root: string): GitWriteCtx => ({ threadsRoot: join(tmp, "threads"), dataDir: tmp, knownRoot: (d) => d === root || d === join(root, "web") });

describe("an unborn HEAD (no commit yet)", () => {
  test("the Changes view lists every file as new, against git's empty tree; nothing is written", async () => {
    const root = fresh();
    const s = await gitStatus(join(root, "web"));
    expect(s.error).toBeUndefined();
    expect(s.compared).toEqual({ ref: "HEAD", sha: EMPTY_TREE.sha1, unborn: true });
    expect(s.files.map((f) => `${f.status} ${f.path}`)).toEqual(["untracked package.json", "untracked src/App.tsx"]);
    expect(s.files[1]).toMatchObject({ additions: 2, deletions: 0 });
    expect(s.repo?.dirty).toBe(true);
    expect(run(root, "status", "--porcelain")).toBe("?? README.md\n?? web/");
  });
  test("a file's text at the compared side is missing (all of it added), so the diffs show it as new", async () => {
    const root = fresh();
    expect(await gitSource(join(root, "web"), EMPTY_TREE.sha1, "src/App.tsx")).toEqual({ text: "", missing: true });
  });
  test("a file staged before is listed as added", async () => {
    const root = fresh();
    run(root, "add", "web/package.json");
    const s = await gitStatus(join(root, "web"));
    expect(s.files.map((f) => `${f.status} ${f.path}`)).toEqual(["added package.json", "untracked src/App.tsx"]);
  });
  test("a SHA-256 repository compares with its own empty tree", async () => {
    const root = fresh("sha256");
    const s = await gitStatus(root);
    expect(s.compared?.sha).toBe(EMPTY_TREE.sha256);
    expect(s.files.map((f) => f.path)).toEqual(["README.md", "web/package.json", "web/src/App.tsx"]);
  });
  test("against the base branch there's nothing to compare with yet", async () => {
    const s = await gitStatus(fresh(), "base");
    expect(s.error).toContain("no commit yet");
    expect(s.files).toEqual([]);
  });
  test("Claude's message reads the new files", async () => {
    const root = fresh();
    const text = await changesText(join(root, "web"), [{ file: "src/App.tsx" }]);
    expect(text).toContain("export const App = 1;");
  });
  test("the first commit takes the ticked files only; then the repository reads as any other", async () => {
    const root = fresh();
    const web = join(root, "web");
    const r = await gitCommit(ctx(root), web, [{ file: "package.json" }, { file: "src/App.tsx" }], "First commit", true);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ branch: "main", files: 2 });
    expect(run(root, "rev-parse", "HEAD")).toBe((r.body as { sha: string }).sha);
    expect(run(root, "show", "--name-status", "--format=", "HEAD")).toBe("A\tweb/package.json\nA\tweb/src/App.tsx");
    expect(run(root, "status", "--porcelain")).toBe("?? README.md");
    const s = await gitStatus(web);
    expect(s.compared).toEqual({ ref: "HEAD", sha: (r.body as { sha: string }).sha });
    expect(s.files).toEqual([]);
    expect((await gitOverview(web)).repo?.head).toBe((r.body as { sha: string }).sha);
  });
});

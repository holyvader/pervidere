import { afterAll, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gitLogRequest } from "../src/gitLog.ts";
import { gitMoves } from "../src/gitMoves.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "pv-moves-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));
const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
const run = (dir: string) => (...a: string[]) => execFileSync("git", a, { cwd: dir, encoding: "utf8", env, stdio: "pipe" });

test("git's own notes tell a commit, a push, a fetch, a pull and a merge apart", async () => {
  run(base)("init", "-q", "--bare", "-b", "main", "hub.git");
  const dir = join(base, "a");
  run(base)("init", "-q", "-b", "main", "a");
  const git = run(dir);
  expect(await gitMoves(dir)).toMatchObject({ head: [], remote: [], branches: [] });
  git("remote", "add", "origin", join(base, "hub.git"));
  writeFileSync(join(dir, "x"), "1");
  git("add", ".");
  git("commit", "-qm", "First: a line");
  git("push", "-q", "-u", "origin", "main");
  let m = await gitMoves(dir);
  expect(m).toMatchObject({ branch: "main", remoteName: "origin", branches: ["main"] });
  expect(m.head[0]).toMatchObject({ what: "commit (initial): First: a line", subject: "First: a line", sha: git("rev-parse", "HEAD").trim() });
  expect(Math.abs(m.head[0]!.at - Date.now() / 1000)).toBeLessThan(60);
  expect(m.remote.map((x) => x.what)).toEqual(["update by push"]);
  // someone else's push, pulled here
  run(base)("clone", "-q", "hub.git", "b");
  const other = run(join(base, "b"));
  other("commit", "-q", "--allow-empty", "-m", "theirs");
  other("push", "-q");
  git("pull", "-q", "--ff-only");
  m = await gitMoves(dir);
  expect(m.head[0]!.what).toStartWith("pull");
  expect(m.remote[0]!.what).not.toBe("update by push");
  // a merge here
  git("switch", "-q", "-c", "feature");
  git("commit", "-q", "--allow-empty", "-m", "f");
  git("switch", "-q", "main");
  git("merge", "-q", "--no-ff", "feature");
  m = await gitMoves(dir);
  expect(m.head[0]!.what).toStartWith("merge feature: ");
  expect(m.branches).toEqual(["feature", "main"]);
});

test("the route: a folder is needed, and one without git says so", async () => {
  expect((await gitLogRequest("/moves", "GET", new URLSearchParams()))!.status).toBe(400);
  expect((await gitLogRequest("/moves", "GET", new URLSearchParams({ path: base })))!.body).toMatchObject({ error: "Not in a git repository", head: [] });
});

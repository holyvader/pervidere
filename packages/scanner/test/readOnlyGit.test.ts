import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scanDiff } from "../src/diffScan.ts";
import { exportCommit, git, readOnlyGit, readOnlyRefusal, removeTrees } from "../src/git.ts";
import { latestTree } from "../src/latestScan.ts";
import { prepareBranchRun, removeBranchRun } from "../src/branchRun.ts";

const ENV = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
let tmp: string;
let repo: string;
let trees: string;
const sh = (args: string[]) => git(repo, args, ENV);

/** Everything about the repository a comparison must leave alone. */
const fingerprint = async () =>
  [
    await sh(["rev-parse", "HEAD"]),
    await sh(["symbolic-ref", "HEAD"]),
    await sh(["status", "--porcelain=v1", "--untracked-files=all"]),
    await sh(["for-each-ref"]),
    await sh(["stash", "list"]),
    await sh(["diff"]),
    await sh(["diff", "--cached"]),
  ].join("\n--\n");

beforeAll(async () => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-ro-")));
  repo = join(tmp, "repo");
  trees = join(tmp, "trees");
  mkdirSync(join(repo, "src"), { recursive: true });
  await sh(["init", "-q", "-b", "main"]);
  writeFileSync(join(repo, "package.json"), `{ "name": "demo" }`);
  writeFileSync(join(repo, "src/App.tsx"), `export function App() {\n  return <div />;\n}\n`);
  await sh(["add", "-A"]);
  await sh(["commit", "-q", "-m", "base"]);
  await sh(["checkout", "-q", "-b", "feature"]);
  writeFileSync(join(repo, "src/Footer.tsx"), `export function Footer() {\n  return <footer />;\n}\n`);
  await sh(["add", "-A"]);
  await sh(["commit", "-q", "-m", "footer"]);
  await sh(["checkout", "-q", "main"]);
  // the user's uncommitted work: an edit, a staged file, an untracked file
  writeFileSync(join(repo, "src/App.tsx"), `export function App() {\n  return <main />;\n}\n`);
  writeFileSync(join(repo, "src/Staged.tsx"), `export const Staged = 1;\n`);
  await sh(["add", "src/Staged.tsx"]);
  writeFileSync(join(repo, "src/Untracked.tsx"), `export const U = 1;\n`);
});
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe("the read-only git guard", () => {
  test("reads pass; anything that writes the repository is refused", () => {
    const ok = (args: string[], env?: Record<string, string>) => expect(readOnlyRefusal(repo, args, env)).toBeUndefined();
    const no = (args: string[], env?: Record<string, string>) => expect(readOnlyRefusal(repo, args, env)).toBeString();
    ok(["rev-parse", "HEAD"]);
    ok(["diff", "-z", "--name-status", "a", "b"]);
    ok(["config", "--get", "remote.origin.url"]);
    ok(["symbolic-ref", "--quiet", "--short", "HEAD"]);
    ok(["read-tree", "abc"], { GIT_INDEX_FILE: join(trees, "x", "index") });
    ok(["checkout-index", "--all", `--prefix=${trees}/x/files/`], { GIT_INDEX_FILE: join(trees, "x", "index") });
    ok(["fetch", "--quiet", "origin", "+refs/pull/1/head:refs/pervidere/fetch/1-1"]);
    ok(["update-ref", "-d", "refs/pervidere/fetch/1-1"]);
    no(["checkout", "feature"]);
    no(["switch", "feature"]);
    no(["commit", "-m", "x"]);
    no(["stash"]);
    no(["reset", "--hard"]);
    no(["clean", "-fd"]);
    no(["add", "-A"]);
    no(["config", "user.name", "x"]);
    no(["symbolic-ref", "HEAD", "refs/heads/feature"]);
    no(["read-tree", "abc"]); // the repository's own index
    no(["read-tree", "abc"], { GIT_INDEX_FILE: join(repo, ".git", "index") });
    no(["checkout-index", "--all", "--prefix=x/"], { GIT_INDEX_FILE: join(trees, "x", "index") }); // into the checkout
    no(["checkout-index", "--all", `--prefix=${repo}/src/`], { GIT_INDEX_FILE: join(trees, "x", "index") });
    no(["fetch", "origin"]);
    no(["fetch", "origin", "main:main"]);
    no(["fetch", "origin", "+refs/heads/main:refs/remotes/origin/main"]);
    no(["update-ref", "refs/heads/main", "abc"]);
    no(["update-ref", "-d", "refs/heads/main"]);
  });

  test("a refused command never runs, and says the repository was left alone", async () => {
    const before = await fingerprint();
    const err = await readOnlyGit("a comparison", () => git(repo, ["checkout", "-q", "feature"])).catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toContain("Refused while reading a comparison: git checkout");
    expect(await fingerprint()).toBe(before);
    // outside the guard the same call isn't held back (the guard is scoped, not global)
    expect((await git(repo, ["rev-parse", "--abbrev-ref", "HEAD"])).trim()).toBe("main");
  });

  test("GIT-1 a comparison and a branch view run under it and leave the repository exactly as it was", async () => {
    const before = await fingerprint();
    const diff = await scanDiff(repo, { base: "main", head: "feature", treesDir: trees });
    expect(diff.diff?.files.map((f) => f.path)).toContain("src/Footer.tsx");
    const latest = await latestTree(repo, { branch: "feature", treesDir: trees });
    expect(latest.path.startsWith(trees)).toBe(true);
    // a branch view's files come from its export, never the checkout
    const snap = latest.finish({ rootDir: latest.path, entry: join(latest.path, "src/App.tsx"), nodes: {} } as never);
    expect(snap.rootDir).toBe(repo);
    expect(await fingerprint()).toBe(before);
  });

  test("run this branch: a shared clone at the commit, the checkout untouched; removed after", async () => {
    writeFileSync(join(repo, ".env"), "SECRET=1\n");
    const before = await fingerprint();
    const sha = (await sh(["rev-parse", "feature"])).trim();
    const runs = join(tmp, "runs");
    const run = await prepareBranchRun(repo, sha, runs);
    expect(run.dir.startsWith(realpathSync(runs))).toBe(true);
    expect(existsSync(join(run.dir, "src/Footer.tsx"))).toBe(true);
    // the commit as it is: not the user's edits
    expect(readFileSync(join(run.dir, "src/App.tsx"), "utf8")).toContain("<div />");
    expect(existsSync(join(run.dir, "src/Untracked.tsx"))).toBe(false);
    expect(run.copied).toEqual([".env"]);
    expect((await git(run.dir, ["rev-parse", "HEAD"])).trim()).toBe(sha);
    // reused when asked again
    expect((await prepareBranchRun(repo, sha, runs)).clone).toBe(run.clone);
    expect(await fingerprint()).toBe(before);
    expect(await removeBranchRun(run.dir, runs)).toEqual({ ok: true });
    expect(existsSync(run.clone)).toBe(false);
    expect(await removeBranchRun(repo, runs)).toEqual({ error: "Not a branch run's folder" });
    expect(existsSync(repo)).toBe(true);
    rmSync(join(repo, ".env"));
  });

  test("a closed comparison's exports are deleted: only exports of ours, by sha", async () => {
    const sha = (await sh(["rev-parse", "main"])).trim();
    const cache = join(tmp, "trees-rm");
    const tree = await exportCommit(repo, sha, cache);
    mkdirSync(join(cache, "f".repeat(40)), { recursive: true }); // not an export (no marker)
    expect(removeTrees([sha, sha, "../repo", "f".repeat(40)], cache)).toEqual([sha]);
    expect(existsSync(tree)).toBe(false);
    expect(existsSync(join(cache, "f".repeat(40)))).toBe(true);
    expect(existsSync(repo)).toBe(true);
  });
});

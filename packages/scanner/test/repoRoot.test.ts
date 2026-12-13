import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { repoRootOf } from "../src/git.ts";

describe("repoRootOf (the Code view's file reads: no git process)", () => {
  const top = realpathSync(mkdtempSync(join(tmpdir(), "rae-root-")));
  const repo = join(top, "repo");
  mkdirSync(join(repo, "src/deep"), { recursive: true });
  execFileSync("git", ["init", "-q", repo]);

  test("finds the repo's top folder from inside it, as git does", () => {
    expect(repoRootOf(repo)).toBe(repo);
    expect(repoRootOf(join(repo, "src/deep"))).toBe(execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd: join(repo, "src/deep") }).toString().trim());
  });

  test("a `.git` file (worktree, submodule) marks a top folder too", () => {
    const wt = join(top, "wt");
    mkdirSync(join(wt, "a"), { recursive: true });
    writeFileSync(join(wt, ".git"), `gitdir: ${join(repo, ".git")}\n`);
    expect(repoRootOf(join(wt, "a"))).toBe(wt);
  });

  test("a stray `.git` folder without HEAD isn't a repo; outside any repo: undefined", () => {
    const loose = join(top, "loose");
    mkdirSync(join(loose, ".git"), { recursive: true });
    expect(repoRootOf(loose)).toBeUndefined();
    expect(repoRootOf(join(top, "missing"))).toBeUndefined();
  });
});

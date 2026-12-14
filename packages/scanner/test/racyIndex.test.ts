import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { worktreeCommit } from "../src/sessionDiff.ts";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

// Tester B1: a same-size edit made in the same second as the index was written is "racily clean". Git
// re-checks such entries only while the index's mtime is not newer than the file's, so the index copy
// worktreeCommit takes must keep the original's mtime, or the edit is missed.
test("worktreeCommit sees a same-size edit made in the second the index was written", async () => {
  const dir = mkdtempSync(join(tmpdir(), "rae-racy-"));
  try {
    git(dir, "init", "-q");
    git(dir, "config", "user.email", "t@t");
    git(dir, "config", "user.name", "t");
    const f = join(dir, "notes.txt");
    writeFileSync(f, "L1\nL2\nL3\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "base");
    const t = new Date((Math.floor(Date.now() / 1000) - 5) * 1000);
    // the file's recorded stat and the index share one second (as when a fork's copy is made and edited at once)
    utimesSync(f, t, t);
    git(dir, "update-index", "--refresh");
    const index = join(dir, ".git", "index");
    utimesSync(index, t, t);
    writeFileSync(f, "L1\nL2\nA3\n");
    utimesSync(f, t, t);
    expect(statSync(f).size).toBe(9);
    const c = await worktreeCommit(dir, "snap");
    expect(git(dir, "show", `${c}:notes.txt`)).toBe("L1\nL2\nA3");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

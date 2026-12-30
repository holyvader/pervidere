import { afterAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { GitSynced } from "@pervidere/schema";
import { gitLogRequest, madeHere, parseSynced } from "../src/gitLog.ts";
import { CLEAN_ENV } from "./gitFixture.ts";

/* What changed (GET /api/git/synced): the commits a sync brought in from the target branch. */
const tmp = mkdtempSync(join(tmpdir(), "pv-synced-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const root = join(tmp, "repo");
mkdirSync(root);
const env = { ...process.env, ...CLEAN_ENV, GIT_AUTHOR_NAME: "Ann", GIT_AUTHOR_EMAIL: "ann@x.test", GIT_COMMITTER_NAME: "Ann", GIT_COMMITTER_EMAIL: "ann@x.test" };
const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8", env }).trim();
const commit = (file: string, text: string, message: string) => {
  writeFileSync(join(root, file), text);
  git("add", "-A");
  git("commit", "-q", "-m", message);
  return git("rev-parse", "HEAD");
};

git("init", "-q", "-b", "master");
commit("a.ts", "export const a = 1;\n", "Start");
git("checkout", "-q", "-b", "feat");
const mine = commit("b.ts", "export const b = 1;\n", "Mine");
git("checkout", "-q", "master");
const m1 = commit("c.ts", "export const c = 1;\n", "Orders page\n\nAdds the orders list.\nTwo lines.");
const m2 = commit("a.ts", "export const a = 2;\nexport const z = 0;\n", "Fix a");
git("checkout", "-q", "feat");
const before = mine;
git("merge", "-q", "--no-edit", "master");
const after = git("rev-parse", "HEAD");

async function synced(params: Record<string, string>): Promise<{ status: number; body: GitSynced }> {
  const sp = new URLSearchParams({ path: root, ...params });
  return (await gitLogRequest("/synced", "GET", sp)) as { status: number; body: GitSynced };
}

describe("/synced", () => {
  test("a merge of master lists master's new commits, newest first, with bodies and file counts", async () => {
    const r = await synced({ from: before, to: after });
    expect(r.status).toBe(200);
    expect(r.body.target).toBe("master");
    expect(r.body.commits.map((c) => c.sha)).toEqual([m2, m1]);
    const [fix, orders] = r.body.commits;
    expect(orders!.subject).toBe("Orders page");
    expect(orders!.body).toBe("Adds the orders list.\nTwo lines.");
    expect(orders!.files).toEqual([{ path: "c.ts", additions: 1, deletions: 0 }]);
    expect(fix).toMatchObject({ fileCount: 1, additions: 2, deletions: 1, author: "Ann" });
    expect(r.body.more).toBe(false);
  });

  test("the branch's own new commit is not a sync", async () => {
    const own = commit("b.ts", "export const b = 2;\n", "Mine again");
    const r = await synced({ from: after, to: own });
    expect(r.body.commits).toEqual([]);
  });

  test("a rebase onto master lists master's commits, not the rewritten ones", async () => {
    git("checkout", "-q", "-b", "other", m1);
    const old = commit("d.ts", "export const d = 1;\n", "Other");
    git("rebase", "-q", "master");
    const now = git("rev-parse", "HEAD");
    const r = await synced({ from: old, to: now });
    expect(r.body.commits.map((c) => c.subject)).toEqual(["Fix a"]);
  });

  test("an explicit target, and bad input refused before git runs", async () => {
    expect((await synced({ from: before, to: after, target: "nope" })).body.error).toBe("No branch nope");
    expect((await synced({ from: "x", to: after })).status).toBe(400);
    expect((await synced({ from: before, to: after, target: "--output=/tmp/x" })).status).toBe(400);
  });

  test("IDE-130 your own commit, pushed from the target branch itself, is not news; what a pull brought beside it is", async () => {
    const origin = join(tmp, "origin.git");
    const mate = join(tmp, "mate");
    git("init", "-q", "--bare", "-b", "master", origin);
    git("checkout", "-q", "master");
    git("remote", "add", "origin", origin);
    git("push", "-q", "-u", "origin", "master");
    const start = git("rev-parse", "HEAD");
    const own = commit("own.ts", "export const own = 1;\n", "My own");
    git("push", "-q", "origin", "master");
    expect((await synced({ from: start, to: own, target: "master" })).body).toMatchObject({ target: "origin/master", commits: [] });

    // someone else pushes; another commit of yours is replayed on theirs by the pull, then pushed
    git("clone", "-q", origin, mate);
    writeFileSync(join(mate, "theirs.ts"), "export const t = 1;\n");
    git("-C", mate, "add", "-A");
    git("-C", mate, "commit", "-q", "-m", "Theirs");
    git("-C", mate, "push", "-q", "origin", "master");
    commit("own2.ts", "export const own2 = 1;\n", "My second");
    git("pull", "-q", "--rebase", "origin", "master");
    git("push", "-q", "origin", "master");
    const r = await synced({ from: own, to: git("rev-parse", "HEAD"), target: "master" });
    expect(r.body.commits.map((c) => c.subject)).toEqual(["Theirs"]);
  });

  test("madeHere: only since HEAD was at `from`, and only what was made here", () => {
    const log = ["a\0commit: Mine", "b\0pull: Fast-forward", "c\0rebase (pick): Mine too", "d\0rebase (start): checkout origin/main", "e\0merge x: Merge made by the 'ort' strategy.", "f\0checkout: moving from x to main", "g\0commit: Before"].join("\n");
    expect([...madeHere(log, "f")]).toEqual(["a", "c", "e"]);
  });

  test("parseSynced: records with numstat, binary files count zero", () => {
    const out = "\x1e" + ["a".repeat(40), "b".repeat(40), "Ann", "a@x", "2026-01-01T00:00:00Z", "2026-01-01T00:00:00Z", "Title", "Body\n", "\n3\t1\tx.ts\n-\t-\timg.png\n"].join("\0");
    expect(parseSynced(out)).toEqual([
      { sha: "a".repeat(40), parents: ["b".repeat(40)], author: "Ann", email: "a@x", authorDate: "2026-01-01T00:00:00Z", commitDate: "2026-01-01T00:00:00Z", subject: "Title", body: "Body", files: [{ path: "x.ts", additions: 3, deletions: 1 }, { path: "img.png", additions: 0, deletions: 0 }], fileCount: 2, additions: 3, deletions: 1 },
    ]);
  });
});

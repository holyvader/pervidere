import type { GitMove, GitMoves } from "@pervidere/schema";
import { git, GIT_MISSING, gitPath, readOnlyGit, repoOf } from "./git.ts";

/*
 * GET /api/git/moves: what git itself noted about HEAD and the branch's copy on the remote (their
 * reflogs), newest first. A flow's event steps read it (viewer/src/lib/flowEvents.ts): the reflog says
 * whether HEAD moved by a commit, a merge, a pull or a rebase, and whether the remote's branch moved by a
 * push, whoever ran it (the app, a terminal, an assistant). Read only.
 */

const MOVES_MAX = 40;

/** `git log -g` with `--date=unix` and NUL between fields: `HEAD@{1700000000}` carries the entry's own time. */
export function parseMoves(out: string): GitMove[] {
  return out.split("\n").flatMap((l): GitMove[] => {
    const [sha, at, what, subject] = l.split("\0");
    const t = Number(/@\{(\d+)\}$/.exec(at ?? "")?.[1]);
    return sha && Number.isFinite(t) ? [{ sha, at: t, what: what ?? "", subject: (subject ?? "").slice(0, 200) }] : [];
  });
}

export async function gitMoves(path: string): Promise<GitMoves> {
  const none = (error: string): GitMoves => ({ now: Math.floor(Date.now() / 1000), branches: [], head: [], remote: [], error });
  if (!gitPath()) return none(GIT_MISSING);
  return readOnlyGit("what moved", async () => {
    const repo = await repoOf(path);
    if (!repo) return none("Not in a git repository");
    // before the reads: an entry written while they run is newer than this
    const now = Math.floor(Date.now() / 1000);
    // a ref with no reflog (no commit yet, never pushed) has no moves
    const moves = (ref: string) => git(repo.root, ["log", "-g", "--no-show-signature", "--date=unix", `--max-count=${MOVES_MAX}`, "--format=%H%x00%gd%x00%gs%x00%s", "--end-of-options", ref, "--"]).then(parseMoves, () => []);
    const name = repo.remote?.name ?? "origin";
    const [head, remote, branches] = await Promise.all([
      moves("HEAD"),
      repo.branch ? moves(`refs/remotes/${name}/${repo.branch}`) : [],
      git(repo.root, ["for-each-ref", "--format=%(refname:lstrip=2)", "refs/heads"]).then((o) => o.split("\n").filter(Boolean), () => []),
    ]);
    return { now, ...(repo.branch ? { branch: repo.branch } : {}), ...(repo.defaultBranch ? { defaultBranch: repo.defaultBranch } : {}), remoteName: name, branches, head, remote };
  });
}

import { realpathSync } from "node:fs";
import { relative, sep } from "node:path";
import type { ProjectChange } from "@pervidere/schema";
import { git, repoOf } from "./git.ts";
import { withRepoLock } from "./repoLock.ts";
import { worktreeCommit } from "./sessionDiff.ts";

/*
 * Revert all changes: the project folder put back to its last commit — edits undone, deleted files
 * back, new files (not ignored) removed. git does the work (reset, checkout, clean), so symlinks,
 * modes and submodules are handled as git handles them. Only the project's folder, never the rest of
 * a monorepo, and never the scanner's `.explorer/` cache.
 *
 * First the working tree is saved as a commit no ref points to (untracked files too): the backup,
 * whose sha comes back, so `git checkout <sha> -- <folder>` brings everything back.
 */

const EXCLUDE_CACHE = ":(exclude,glob)**/.explorer/**";

const real = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
};

async function scopeOf(dir: string) {
  const repo = await repoOf(real(dir)).catch(() => undefined);
  if (!repo) throw new Error("This project isn't in a git repository: there's no last commit to go back to");
  const sub = relative(repo.root, real(dir)).split(sep).join("/");
  return { root: repo.root, scope: sub || ".", prefix: sub ? `${sub}/` : "" };
}

const STATUS: Record<string, ProjectChange["status"]> = { M: "modified", A: "added", D: "deleted", R: "renamed", C: "added", T: "modified", U: "modified" };

/** What reverting would undo: every uncommitted change in the project folder, new files included. */
export async function projectChanges(dir: string): Promise<ProjectChange[]> {
  const { root, scope, prefix } = await scopeOf(dir);
  const out = await git(root, ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--", scope, EXCLUDE_CACHE]);
  const parts = out.split("\0");
  const changes: ProjectChange[] = [];
  for (let i = 0; i < parts.length && parts[i]; ) {
    const entry = parts[i++]!;
    const xy = entry.slice(0, 2);
    const path = entry.slice(3);
    if (xy[0] === "R" || xy[0] === "C") i++; // the original path follows
    const code = xy === "??" ? "?" : xy[0] !== " " ? xy[0]! : xy[1]!;
    changes.push({ path: path.startsWith(prefix) ? path.slice(prefix.length) : path, status: code === "?" ? "new" : (STATUS[code] ?? "modified") });
  }
  return changes;
}

/** Reverts the project folder to its last commit, after saving a backup. */
export async function revertProject(dir: string): Promise<{ reverted: number; backup: string | null }> {
  const { root, scope } = await scopeOf(dir);
  // one write at a time in the checkout (code review S7)
  return withRepoLock(root, () => revertAll(dir, root, scope));
}

async function revertAll(dir: string, root: string, scope: string): Promise<{ reverted: number; backup: string | null }> {
  const head = (await git(root, ["rev-parse", "--verify", "--quiet", "HEAD"]).catch(() => "")).trim();
  if (!head) throw new Error("This repository has no commit yet: there's nothing to go back to");
  const changes = await projectChanges(dir);
  if (!changes.length) return { reverted: 0, backup: null };
  const backup = await worktreeCommit(root, `React App Explorer: backup before reverting all changes in ${scope} (${new Date().toISOString()})`);
  // staged changes unstaged, tracked files back to the last commit, new files (not ignored) removed
  await git(root, ["reset", "--quiet", "--", scope]);
  await git(root, ["checkout", "--quiet", "--", scope]);
  await git(root, ["clean", "-fdq", "-e", ".explorer", "--", scope]);
  return { reverted: changes.length, backup };
}

/** Reverts one file of the project to its last commit (see `revertFiles`). */
export function revertFile(dir: string, file: string, from?: string): Promise<{ reverted: number; backup: string | null }> {
  return revertFiles(dir, [{ file, from }]);
}

/**
 * Reverts files of the project to their last commit, after saving one backup (as `revertProject`):
 * an edited or deleted file comes back as committed (staged changes to it dropped), a new file
 * (untracked, or added to the index only) is removed. A renamed file: give its new path; the old
 * one comes back too when `from` is given. Paths are relative to the project folder; all are
 * checked before anything is touched.
 */
export async function revertFiles(dir: string, files: readonly { file: string; from?: string }[]): Promise<{ reverted: number; backup: string | null }> {
  const { root, prefix } = await scopeOf(dir);
  // one write at a time in the checkout (code review S7)
  return withRepoLock(root, () => revertSome(root, prefix, files));
}

async function revertSome(root: string, prefix: string, files: readonly { file: string; from?: string }[]): Promise<{ reverted: number; backup: string | null }> {
  const head = (await git(root, ["rev-parse", "--verify", "--quiet", "HEAD"]).catch(() => "")).trim();
  if (!head) throw new Error("This repository has no commit yet: there's nothing to go back to");
  if (!files.length) return { reverted: 0, backup: null };
  const paths = [...new Set(files.flatMap((f) => [f.file, ...(f.from ? [f.from] : [])]))].map((p) => {
    const rel = `${prefix}${p}`.split(sep).join("/");
    if (!p || p.includes("\0") || p.startsWith("/") || rel.split("/").some((part) => part === "..") || /(^|\/)\.explorer\//.test(rel)) throw new Error(`Not a project file: ${p}`);
    return rel;
  });
  const what = paths.length > 3 ? `${paths.length} files` : paths.join(", ");
  const backup = await worktreeCommit(root, `React App Explorer: backup before reverting ${what} (${new Date().toISOString()})`);
  for (const rel of paths) {
    const inHead = await git(root, ["cat-file", "-e", `${head}:${rel}`]).then(() => true, () => false);
    // its staged change dropped (an index entry only for a new file), then the committed text back
    await git(root, ["reset", "--quiet", "--", rel]).catch(() => {});
    if (inHead) await git(root, ["checkout", "--quiet", head, "--", rel]);
    else await git(root, ["clean", "-fq", "--", rel]);
  }
  return { reverted: files.length, backup };
}

import { copyFileSync, existsSync, mkdirSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { git, GitError, ownGitDir, readOnlyGit, repoOf } from "./git.ts";
import { listRuns, stopRun } from "./scripts.ts";

/*
 * "Run this branch": the compared commit checked out in a throwaway clone of the app's own, so its
 * dev server can run while the user's checkout, branch and uncommitted changes stay as they are.
 * `git clone --shared` borrows the repository's objects (nothing copied, nothing written to it), in
 * a folder under `runsDir` (the app's data; the dev server: the temp folder). The viewer then installs
 * and starts it through the Scripts API, and removes it when the comparison is closed.
 */

export const defaultRunsDir = () => join(tmpdir(), "pv-runs");
const MARK = "pv-run";
/** The project's own files a dev server usually needs that git doesn't have (ignored): copied over when the clone has none. */
export const LOCAL_FILES = [".env", ".env.local", ".env.development", ".env.development.local", ".npmrc"];

export interface BranchRun {
  /** The scanned folder inside the clone (where its package.json is). */
  dir: string;
  /** The clone's root. */
  clone: string;
  sha: string;
  /** Local files copied from the project (.env…). */
  copied: string[];
}

/** Checks the commit out in a clone of its own (reused when it's there); the project folder inside it. */
export async function prepareBranchRun(input: string, sha: string, runsDir = defaultRunsDir()): Promise<BranchRun> {
  if (!/^[0-9a-f]{40,64}$/.test(sha)) throw new GitError(`Not a commit sha: ${sha}`);
  const project = realpathSync(input);
  const repo = await repoOf(project);
  if (!repo) throw new GitError(`Not in a git repository: ${project}`);
  mkdirSync(runsDir, { recursive: true });
  const root = realpathSync(runsDir);
  ownGitDir(root);
  const clone = join(root, sha.slice(0, 12));
  // one branch runs at a time: an earlier one (left by a reload, a quit or a crash) is stopped and removed
  await pruneBranchRuns(root, clone);
  if (!existsSync(join(clone, ".git", MARK))) {
    rmSync(clone, { recursive: true, force: true });
    await readOnlyGit("a branch run", async () => {
      // reads the repository; writes only the clone (its objects are borrowed through alternates)
      await git(root, ["clone", "--shared", "--no-checkout", "--quiet", repo.root, clone], undefined, 300_000);
      await git(clone, ["-c", "advice.detachedHead=false", "checkout", "--quiet", "--detach", sha], undefined, 300_000);
    });
    writeFileSync(join(clone, ".git", MARK), `${sha}\n${repo.root}\n`);
  }
  const sub = relative(repo.root, project).split(sep).join("/");
  const dir = sub ? join(clone, sub) : clone;
  const copied: string[] = [];
  for (const name of LOCAL_FILES) {
    const from = join(project, name);
    if (existsSync(from) && !existsSync(join(dir, name)) && statSync(from).isFile()) {
      copyFileSync(from, join(dir, name));
      copied.push(name);
    }
  }
  return { dir, clone, sha, copied };
}

/** Stops what runs in a clone and deletes it. Only folders under `runsDir` holding a clone of ours. */
export async function removeBranchRun(dir: string, runsDir = defaultRunsDir()): Promise<{ ok: true } | { error: string }> {
  if (!existsSync(runsDir)) return { ok: true };
  const root = realpathSync(runsDir);
  const at = existsSync(dir) ? realpathSync(dir) : dir;
  const rel = relative(root, at);
  if (!rel || rel.startsWith("..") || rel.includes(":")) return { error: "Not a branch run's folder" };
  const clone = join(root, rel.split(sep)[0]!);
  if (!existsSync(join(clone, ".git", MARK))) return { ok: true };
  await stopRunsIn(clone);
  rmSync(clone, { recursive: true, force: true });
  return { ok: true };
}

const busy = (clone: string) => listRuns().some((r) => r.status === "running" && (r.dir === clone || r.dir.startsWith(clone + sep)));

export async function stopRunsIn(clone: string) {
  const mine = listRuns().filter((r) => r.status === "running" && (r.dir === clone || r.dir.startsWith(clone + sep)));
  for (const r of mine) stopRun(r.id);
  // give them a moment to let go of their files
  for (let i = 0; i < 30 && busy(clone); i++) await new Promise((r) => setTimeout(r, 100));
}

/** Every clone of ours but `keep`: what runs in it stopped, then removed. */
export async function pruneBranchRuns(runsDir: string, keep?: string) {
  for (const name of existsSync(runsDir) ? readdirSync(runsDir) : []) {
    const clone = join(runsDir, name);
    if (clone === keep || !existsSync(join(clone, ".git", MARK))) continue;
    await stopRunsIn(clone);
    rmSync(clone, { recursive: true, force: true });
  }
}

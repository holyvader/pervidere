import { appSent } from "@pervidere/schema/say";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { closeSync, constants as fsc, copyFileSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, rmdirSync, rmSync, statSync, symlinkSync, unlinkSync, utimesSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import type { Snapshot, SnapshotDiff } from "@pervidere/schema";
import { diffSnapshots } from "./diff.ts";
import { changedFiles, git, gitPath, repoOf } from "./git.ts";

/*
 * Claude's changes in a conversation, as a comparison: the project as it was when the conversation
 * started (its baseline) against the working tree now. The viewer shows it like any comparison (the
 * overlay, the Changes panel, code diffs).
 *
 * The baseline is the project read afresh at the start (the graph: the open snapshot read again, so
 * the user's own edits since it was read aren't taken for Claude's), and, in a git repository, a commit of
 * the working tree as it was (untracked files too), written through a temporary index: the checkout,
 * its index and its branches are never touched, the commit is only an object no ref points to. Code
 * diffs read the "before" side from it.
 */

export interface Baseline {
  id: string;
  /** The project folder (real path). */
  dir: string;
  /** When it was taken (ISO). */
  at: string;
  /** The project's graph then. */
  base: Snapshot;
  /** The working tree then, as a commit; absent outside a git repository (no code diffs then). */
  sha?: string;
  repoRoot?: string;
}

/** Baselines by id, newest last: a conversation continues on the same one; a few are kept. */
const baselines = new Map<string, Baseline>();
const KEPT = 8;

export const getBaseline = (id: string, dir: string): Baseline | undefined => {
  const b = baselines.get(id);
  return b && b.dir === real(dir) ? b : undefined;
};

const real = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
};

/** Who the baseline commits say wrote them (git refuses a commit without one; the user's config may have none). */
const AUTHOR = { GIT_AUTHOR_NAME: "Pervidere", GIT_AUTHOR_EMAIL: "pervidere@localhost", GIT_COMMITTER_NAME: "Pervidere", GIT_COMMITTER_EMAIL: "pervidere@localhost" };

/**
 * The working tree as a commit (tracked and untracked files, .gitignore respected), without touching
 * the checkout: `git add -A` into a copy of the index (its stat cache keeps it fast), a tree, a
 * commit on HEAD (none in a repo without commits). Returns its sha.
 */
export async function worktreeCommit(repoRoot: string, message: string, opts: { parent?: string } = {}): Promise<string> {
  const index = join(tmpdir(), `pv-index-${randomUUID()}`);
  try {
    const own = (await git(repoRoot, ["rev-parse", "--git-path", "index"])).trim();
    const ownPath = isAbsolute(own) ? own : join(repoRoot, own);
    if (existsSync(ownPath)) {
      copyFileSync(ownPath, index);
      // keep the index's own mtime: git re-checks "racily clean" entries (a file changed in the second the
      // index was written) only while the index isn't newer than them, so a fresh mtime hid same-size edits
      const { atime, mtime } = statSync(ownPath);
      utimesSync(index, atime, mtime);
    }
    const env = { GIT_INDEX_FILE: index, ...AUTHOR };
    // the scanner's own cache (`.explorer/`, wherever a project keeps it) isn't the project's change
    await git(repoRoot, ["add", "-A", "--", ".", ":(exclude,glob)**/.explorer/**"], env);
    const tree = (await git(repoRoot, ["write-tree"], env)).trim();
    // `parent`: a parallel step's merge takes the host on its fork's base, so plain merge-tree finds it (A1)
    const head = opts.parent ?? (await git(repoRoot, ["rev-parse", "--verify", "--quiet", "HEAD"]).catch(() => "")).trim();
    return (await git(repoRoot, ["commit-tree", tree, ...(head ? ["-p", head] : []), "-m", message], env)).trim();
  } finally {
    rmSync(index, { force: true });
  }
}

/**
 * Takes the baseline: the snapshot at `snapshotPath` (the caller reads the open one again first, so it
 * is the working tree as it is now) and, in a repository, the working tree as a commit.
 */
export async function createBaseline(dir: string, snapshotPath: string, onWarn?: (m: string) => void): Promise<Baseline> {
  const at = new Date().toISOString();
  const base = JSON.parse(readFileSync(snapshotPath, "utf8")) as Snapshot;
  const repo = await repoOf(real(dir)).catch(() => undefined);
  let sha: string | undefined;
  if (repo) {
    try {
      sha = await worktreeCommit(repo.root, `Pervidere: the project before the assistant's changes (${at})`);
    } catch (e) {
      onWarn?.(`baseline commit failed (code diffs off): ${(e as Error).message}`);
    }
  }
  const b: Baseline = { id: randomUUID(), dir: real(dir), at, base, ...(sha ? { sha, repoRoot: repo!.root } : {}) };
  baselines.set(b.id, b);
  while (baselines.size > KEPT) baselines.delete(baselines.keys().next().value!);
  return b;
}

/** What changed since the baseline: `head` is the project now (the refreshed snapshot). */
export async function sessionDiff(b: Baseline, head: Snapshot): Promise<SnapshotDiff> {
  let files: SnapshotDiff["files"];
  let headSha = "";
  if (b.sha && b.repoRoot) {
    // both sides as commits: a file untracked all along isn't "added" (as it is against the working tree)
    headSha = await worktreeCommit(b.repoRoot, "Pervidere: the project with the assistant's changes");
    const sub = relative(b.repoRoot, b.dir).split(sep).join("/");
    const prefix = sub ? `${sub}/` : "";
    const inside = (p?: string) => !!p && (!prefix || p.startsWith(prefix));
    files = (await changedFiles(b.repoRoot, b.sha, headSha))
      .filter((f) => inside(f.path) || inside(f.from))
      .map((f) => ({ ...f, path: f.path.slice(prefix.length), ...(f.from ? { from: f.from.slice(prefix.length) } : {}) }));
  } else files = filesFromGraphs(b.base, head);
  const sides = {
    base: { ref: "before the assistant", sha: b.sha ?? "", subject: "The project when the conversation started" },
    head: { ref: "now", sha: headSha, subject: "With the assistant's changes", worktree: true },
    against: "base" as const,
    compared: b.sha ?? "",
  };
  return { ...diffSnapshots(b.base, head, files, sides), session: { at: b.at } };
}

/**
 * Every file changed since the baseline, inside the project: byte for byte (whitespace-only edits too,
 * as a formatter makes them), untracked files too, whatever changed them (Claude's edit tools or a
 * Bash command). Project-relative paths, the new path of a rename. Empty outside a repository.
 */
export async function sessionFiles(b: Baseline): Promise<string[]> {
  if (!b.sha || !b.repoRoot) return [];
  const now = await worktreeCommit(b.repoRoot, "Pervidere: the project now (the assistant's changed files)");
  const sub = relative(b.repoRoot, b.dir).split(sep).join("/");
  const prefix = sub ? `${sub}/` : "";
  const inside = (p?: string): p is string => !!p && (!prefix || p.startsWith(prefix));
  const out = new Set<string>();
  for (const f of await rawChanges(b.repoRoot, b.sha, now)) {
    const p = inside(f.path) ? f.path : inside(f.from) ? f.from : undefined;
    if (p) out.add(p.slice(prefix.length));
  }
  return [...out];
}

/** Outside a repository: the files whose elements changed (no line counts). */
function filesFromGraphs(base: Snapshot, head: Snapshot): SnapshotDiff["files"] {
  const hashes = (s: Snapshot) => {
    const m = new Map<string, string>();
    for (const n of Object.values(s.nodes)) if (n.kind !== "external" && !n.asset) m.set(n.filePath, `${m.get(n.filePath) ?? ""}|${n.id}:${n.hash ?? ""}`);
    return m;
  };
  const was = hashes(base);
  const now = hashes(head);
  const out: SnapshotDiff["files"] = [];
  for (const [path, h] of now) if (!was.has(path)) out.push({ path, status: "added", additions: 0, deletions: 0 });
  else if (was.get(path) !== h) out.push({ path, status: "modified", additions: 0, deletions: 0 });
  for (const path of was.keys()) if (!now.has(path)) out.push({ path, status: "deleted", additions: 0, deletions: 0 });
  return out;
}

/** A file as the baseline has it, as bytes (binary files too). */
function blob(repoRoot: string, sha: string, path: string): Promise<Buffer> {
  return new Promise((ok, fail) => {
    const bin = gitPath();
    if (!bin) return fail(new Error("git isn't installed"));
    execFile(bin, ["cat-file", "blob", `${sha}:${path}`], { cwd: repoRoot, encoding: "buffer", maxBuffer: 512 * 1024 * 1024 }, (err, out) => (err ? fail(err) : ok(out)));
  });
}

/** One changed path between two commits, exactly (no whitespace leniency): its status, and its mode in the base. */
interface RawChange {
  status: "A" | "M" | "D" | "R" | "T";
  path: string;
  from?: string;
  /** The base's mode (`120000`: a symlink, `160000`: a submodule); "000000" when it didn't exist there. */
  baseMode: string;
  headMode: string;
}

/** `git diff --raw` between two commits: every byte-level change, with modes (for symlinks). */
async function rawChanges(root: string, a: string, b: string): Promise<RawChange[]> {
  const out = await git(root, ["diff", "--raw", "-z", "-M", a, b, "--"]);
  const parts = out.split("\0");
  const changes: RawChange[] = [];
  for (let i = 0; i < parts.length && parts[i]; ) {
    // ":<base mode> <head mode> <base sha> <head sha> <status>"
    const [baseMode = "000000", headMode = "000000", , , code = ""] = parts[i++]!.slice(1).split(" ");
    const status = code[0] as RawChange["status"];
    if (status === "R" || code[0] === "C") {
      const from = parts[i++]!;
      const path = parts[i++]!;
      changes.push(code[0] === "C" ? { status: "A", path, baseMode: "000000", headMode } : { status: "R", path, from, baseMode, headMode });
    } else changes.push({ status, path: parts[i++]!, baseMode, headMode });
  }
  return changes;
}

/**
 * Discard: every file changed since the baseline, inside the project, put back as it was then — edits
 * restored (byte for byte, whitespace too), files Claude added removed (and the folders that leaves
 * empty), deleted ones recreated, renames undone, symlinks as symlinks. What changed is worked out here
 * (the baseline commit against the working tree), never taken from the page. Nothing is written or
 * removed through a symlinked folder or outside the project: such a path is refused and listed in the
 * error. Needs a git baseline. Returns the paths put back (relative to the project).
 *
 * `only`: just these files (project-relative paths, either side of a rename). A path asked for is only
 * ever compared with what changed, never joined into a path: unknown ones put nothing back.
 */
export async function discardChanges(b: Baseline, only?: readonly string[]): Promise<string[]> {
  if (!b.sha || !b.repoRoot) throw new Error("Discarding needs a git repository: this project isn't in one");
  const root = b.repoRoot;
  const projectReal = real(b.dir);
  const now = await worktreeCommit(root, "Pervidere: the project before discarding the assistant's changes");
  const sub = relative(root, b.dir).split(sep).join("/");
  const prefix = sub ? `${sub}/` : "";
  const inside = (p?: string): p is string => !!p && (!prefix || p.startsWith(prefix)) && !p.split("/").includes("..");
  const refused: string[] = [];

  /** The path is safe to touch: every folder from the project down to it is a real folder (no symlink), inside the project. */
  const safe = (path: string): boolean => {
    const rel = path.slice(prefix.length).split("/");
    let at = b.dir;
    for (const seg of rel.slice(0, -1)) {
      at = join(at, seg);
      try {
        if (lstatSync(at).isSymbolicLink()) return false;
      } catch {
        break; // the rest doesn't exist yet: it will be created as real folders
      }
    }
    const parent = real(dirname(join(root, path)));
    return parent === projectReal || parent.startsWith(projectReal + sep) || !existsSync(dirname(join(root, path)));
  };
  /**
   * Removes a file or symlink at the path (never what a link points to). A directory in the way is
   * never deleted: false, and the path is refused.
   */
  const unlinkSelf = (abs: string): boolean => {
    try {
      if (lstatSync(abs).isDirectory()) return false;
      unlinkSync(abs);
    } catch {
      /* not there */
    }
    return true;
  };
  /**
   * Puts a path back. The content is read first; the containment check, the unlink and the write then
   * run with nothing in between, and the write refuses to follow a link that appears anyway (O_NOFOLLOW,
   * O_EXCL). False when the path had to be refused.
   */
  const restore = async (path: string, mode: string): Promise<boolean> => {
    const bytes = await blob(root, b.sha!, path);
    if (!safe(path)) return false;
    const abs = join(root, path);
    mkdirSync(dirname(abs), { recursive: true });
    if (!safe(path) || !unlinkSelf(abs)) return false;
    if (mode === "120000") {
      symlinkSync(bytes.toString("utf8"), abs); // fails if anything is there
      return true;
    }
    const fd = openSync(abs, fsc.O_WRONLY | fsc.O_CREAT | fsc.O_EXCL | fsc.O_NOFOLLOW, mode === "100755" ? 0o755 : 0o644);
    try {
      writeSync(fd, bytes);
    } finally {
      closeSync(fd);
    }
    return true;
  };
  const remove = (path: string): boolean => {
    if (!safe(path) || !unlinkSelf(join(root, path))) return false;
    // the folders it leaves empty go too, up to the project
    for (let d = dirname(join(root, path)); d.startsWith(b.dir + sep); d = dirname(d)) {
      try {
        if (readdirSync(d).length) break;
        rmdirSync(d);
      } catch {
        break;
      }
    }
    return true;
  };

  const done: string[] = [];
  const short = (p: string) => p.slice(prefix.length);
  const wanted = only ? new Set(only) : undefined;
  for (const f of await rawChanges(root, b.sha, now)) {
    const touched = [f.path, ...(f.from ? [f.from] : [])].filter(inside);
    if (!touched.length) continue;
    if (wanted && !touched.some((p) => wanted.has(short(p)))) continue;
    // submodules are other repositories: never touched here
    if (f.baseMode === "160000" || f.headMode === "160000") {
      refused.push(...touched.map(short));
      continue;
    }
    let ok = true;
    try {
      if (f.status === "R") {
        if (inside(f.path)) ok = remove(f.path) && ok;
        if (inside(f.from)) ok = (await restore(f.from, f.baseMode)) && ok;
      } else if (f.status === "A") ok = remove(f.path);
      else ok = await restore(f.path, f.baseMode);
    } catch {
      ok = false; // a link appeared, or the write failed: refused, not followed
    }
    if (ok) done.push(short(f.status === "R" && f.from ? f.from : f.path));
    else refused.push(...touched.map(short));
  }
  if (refused.length) throw new Error(`Put back ${done.length} ${done.length === 1 ? "file" : "files"}, but not these: a symbolic link, a folder or a submodule is in the way, or they're outside the project (${refused.join(", ")}). Check them by hand.`);
  return done;
}

/** A discard request's `files` (optional): project-relative paths, compared only. */
export function parseDiscardFiles(files: unknown): string[] | undefined | { error: string } {
  if (files === undefined) return undefined;
  if (!Array.isArray(files) || files.length > 5000 || !files.every((f) => typeof f === "string" && f.length < 4096)) return { error: appSent("files", "a list of paths") };
  return files as string[];
}

/** A discard request's `snapshot` (optional): the open snapshot's file name, read again after a partial discard. */
export function parseDiscardSnapshot(snapshot: unknown): string | undefined | { error: string } {
  if (snapshot === undefined) return undefined;
  if (typeof snapshot !== "string" || !/^[\w.-]+\.json$/.test(snapshot) || snapshot === "index.json") return { error: appSent("snapshot", "a snapshot file name") };
  return snapshot;
}

/**
 * Discard, then (with `snapshot`, the viewer's open working-tree snapshot) that snapshot read again with
 * Claude's remaining changes on it: after a per-file discard the other files stay Claude's changes, so
 * the viewer keeps showing them (a `refresh` event's `file` and `diff`). A failed re-read only leaves
 * `refresh` out: the files are put back all the same.
 */
export async function discardAndRefresh(
  b: Baseline,
  files: readonly string[] | undefined,
  opts: { snapshotsDir: string; snapshot?: string; /** Reads the snapshot `file` of `rootDir` again (types too), into the snapshots folder; names the file written. */
    refresh: (file: string, rootDir: string) => Promise<{ file: string }>; onWarn?: (m: string) => void },
): Promise<{ restored: string[]; refresh?: { file: string; diff: SnapshotDiff } }> {
  const restored = await discardChanges(b, files);
  if (!opts.snapshot) return { restored };
  try {
    return { restored, refresh: await refreshWithDiff(b, { ...opts, snapshot: opts.snapshot }) };
  } catch (e) {
    opts.onWarn?.(`no diff after the discard: ${(e as Error).message}`);
    return { restored };
  }
}

/**
 * The open snapshot (`snapshot`, the working tree with Claude's changes on screen) read again, with
 * Claude's changes since the baseline on it: the user's own edits between turns reach the diagram
 * while Claude's diff stays shown (the viewer's file watcher, `/api/agent/refresh`).
 */
export async function refreshWithDiff(
  b: Baseline,
  opts: { snapshotsDir: string; snapshot: string; refresh: (file: string, rootDir: string) => Promise<{ file: string }> },
): Promise<{ file: string; diff: SnapshotDiff }> {
  const r = await opts.refresh(opts.snapshot, b.dir);
  const head = JSON.parse(readFileSync(join(opts.snapshotsDir, r.file), "utf8")) as Snapshot;
  return { file: r.file, diff: await sessionDiff(b, head) };
}

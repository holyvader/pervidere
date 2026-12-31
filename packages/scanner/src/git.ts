import { AsyncLocalStorage } from "node:async_hooks";
import { execFile, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, isAbsolute, join, relative, sep } from "node:path";
import { PROVIDER_KEYS } from "@pervidere/schema/legacy";
import { type GitBranch, type GitRepo, type GitRequest, PROVIDER_SETTINGS, type ProviderSetting } from "@pervidere/schema";

export type RepoInfo = Omit<GitRepo, "dirty">;
export type BranchRef = GitBranch;
export type RequestRef = GitRequest;

/*
 * Git, through plain `git` commands only (no GitHub / GitLab CLI): the repo a folder is in, its
 * branches, open pull / merge requests (the refs GitHub and GitLab publish: refs/pull/N/head,
 * refs/merge-requests/N/head), the merge-base, changed files, and a commit's files exported to a
 * folder for scanning. Nothing here changes the user's repo: no checkout, no worktree, no refs.
 */

export class GitError extends Error {}

/** Why git can't run here, for people: what to install. */
export const GIT_MISSING =
  process.platform === "darwin"
    ? "git isn't installed: install the Xcode Command Line Tools (xcode-select --install) or git from Homebrew"
    : "git isn't installed (or not on PATH): install it from git-scm.com";

let found: string | null | undefined;

/**
 * The git to run. Apps started from the Finder get a bare PATH (/usr/bin:/bin:…), so the usual
 * install places are looked at too. On macOS, /usr/bin/git is only a shim: without the Command Line
 * Tools, running it pops up their installer, so it's used only when they (or Xcode) are there.
 * `PERVIDERE_GIT` overrides. Null when there's no git.
 */
export function gitPath(): string | null {
  // the "git missing" test switch (exactly "1", like the other fakes): PATH and /usr/bin can't fake it
  if (process.env.PERVIDERE_FAKE_NO_GIT === "1") return null;
  if (found !== undefined) return found;
  const exe = process.platform === "win32" ? "git.exe" : "git";
  const fromEnv = process.env.PERVIDERE_GIT;
  const pathDirs = (process.env.PATH ?? "").split(delimiter).filter(Boolean);
  const candidates = [
    ...(fromEnv ? [fromEnv] : []),
    ...(process.platform === "darwin" ? ["/opt/homebrew/bin/git", "/usr/local/bin/git"] : []),
    ...(process.platform === "win32" ? ["C:\\Program Files\\Git\\cmd\\git.exe"] : []),
    ...pathDirs.map((d) => join(d, exe)),
    ...(process.platform === "darwin" ? [] : ["/usr/bin/git", "/usr/local/bin/git"]),
  ];
  const usable = (p: string) => {
    if (!existsSync(p)) return false;
    if (process.platform === "darwin" && p === "/usr/bin/git") return hasDeveloperTools();
    return true;
  };
  found = candidates.find(usable) ?? null;
  return found;
}

/** macOS: whether the Command Line Tools or Xcode are installed (so /usr/bin/git runs git, not an installer). */
function hasDeveloperTools(): boolean {
  if (existsSync("/Library/Developer/CommandLineTools/usr/bin/git")) return true;
  try {
    const dir = execFileSync("/usr/bin/xcode-select", ["-p"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 3000 }).trim();
    return !!dir && existsSync(join(dir, "usr/bin/git"));
  } catch {
    return false;
  }
}

/** Forgets the git found (tests, or after the user installed one). */
export const resetGitPath = () => void (found = undefined);

/*
 * The read-only guard: while a comparison or a branch view is read (`readOnlyGit`), every git
 * command is checked against what can't change the user's repository, and anything else is
 * refused before it runs. Allowed: commands that only read; `read-tree` / `checkout-index` into a
 * temporary index file of our own (`exportCommit`); `fetch` into our own `refs/pervidere/fetch/*` ref, and
 * deleting that ref again. Optional locks (git status refreshing the index) are off too.
 */
const readOnly = new AsyncLocalStorage<string>();
const READS = new Set(["rev-parse", "blame", "merge-base", "diff", "diff-tree", "show", "ls-tree", "cat-file", "ls-files", "ls-remote", "log", "for-each-ref", "rev-list", "show-ref", "status", "describe", "--version"]);
const OUR_REF = /^refs\/pervidere\/fetch\/[\w.-]+$/;

/** Folders of the app's own (throwaway clones): git run inside them can't reach the user's repository. */
const ownDirs = new Set<string>();
export const ownGitDir = (dir: string) => void ownDirs.add(dir);

/** Runs `fn` with every git command it makes held to the read-only guard; `what` names it in refusals. */
export function readOnlyGit<T>(what: string, fn: () => Promise<T>): Promise<T> {
  return readOnly.run(what, fn);
}

const inside = (p: string, dir: string) => p === dir || p.startsWith(dir.endsWith(sep) ? dir : dir + sep);

/** Why a git command isn't allowed under the read-only guard (undefined: it is). */
export function readOnlyRefusal(cwd: string, args: readonly string[], env?: Record<string, string>): string | undefined {
  const [cmd = "", ...rest] = args;
  const plain = rest.filter((a) => !a.startsWith("-"));
  if (READS.has(cmd)) return undefined;
  if ([...ownDirs].some((d) => inside(cwd, d))) return undefined;
  if (cmd === "config") return rest.some((a) => a === "--get" || a === "--get-regexp" || a === "--list" || a === "-l") ? undefined : "config can set values";
  if (cmd === "symbolic-ref") return plain.length <= 1 && !rest.includes("-d") && !rest.includes("--delete") ? undefined : "symbolic-ref can move a ref";
  if (cmd === "read-tree" || cmd === "checkout-index") {
    // only into a temporary index of our own, never the repository's
    const index = env?.GIT_INDEX_FILE;
    if (!index || !isAbsolute(index) || /[\\/]\.git([\\/]|$)/.test(index) || inside(index, cwd)) return `${cmd} without an index of its own`;
    if (cmd === "checkout-index" && !rest.some((a) => a.startsWith("--prefix=") && isAbsolute(a.slice(9)) && !inside(a.slice(9), cwd))) return "checkout-index into the checkout";
    return undefined;
  }
  if (cmd === "fetch") {
    const specs = plain.slice(1);
    return specs.length > 0 && specs.every((r) => OUR_REF.test(r.split(":")[1] ?? "")) ? undefined : "fetch into a ref of the repository's";
  }
  if (cmd === "update-ref") return rest[0] === "-d" && OUR_REF.test(rest[1] ?? "") && rest.length === 2 ? undefined : "update-ref can move a ref";
  return `${cmd || "git"} can change the repository`;
}

/** Runs git in `cwd`; resolves to stdout, rejects with git's message. Arguments are passed as a list, never through a shell. Works under Node and Bun. */
/** How many git processes were asked for (tests: "no process for a refused request", A2d). */
export const gitStats = { calls: 0 };

export function git(cwd: string, args: string[], env?: Record<string, string>, timeoutMs = 120_000, input?: string): Promise<string> {
  gitStats.calls++;
  const bin = gitPath();
  if (!bin) return Promise.reject(new GitError(GIT_MISSING));
  const guarded = readOnly.getStore();
  if (guarded) {
    const refused = readOnlyRefusal(cwd, args, env);
    if (refused) return Promise.reject(new GitError(`Refused while reading ${guarded}: git ${args[0]} (${refused}). Your repository was left as it was.`));
    env = { ...env, GIT_OPTIONAL_LOCKS: "0" };
  }
  return new Promise((ok, fail) => {
    const child = execFile(
      bin,
      args,
      { cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: "0", ...env }, maxBuffer: 512 * 1024 * 1024, timeout: timeoutMs, windowsHide: true },
      (err, stdout, stderr) => {
        if (!err) return ok(stdout);
        const why = (err as NodeJS.ErrnoException).code === "ENOENT" ? GIT_MISSING : err.killed ? `git ${args[0]} timed out` : String(stderr).trim() || `git ${args[0]} failed`;
        fail(new GitError(why));
      },
    );
    // `input` goes to its standard input (`cat-file --batch-check`); otherwise none
    if (input === undefined) return;
    // a git that ends before reading it (a hook refused the commit) breaks the pipe: its exit says why, not the pipe
    child.stdin?.on("error", () => {});
    child.stdin?.end(input);
  });
}

/**
 * The top folder of the git repo `dir` is in, found on disk the way git looks (the nearest folder up
 * with a `.git` directory holding HEAD, or a `.git` file pointing at one: worktrees, submodules), so
 * no git process is started. For reading files (the Code view opens one per click): `repoOf` asks
 * git for the branch, remote and more, six processes.
 */
export function repoRootOf(dir: string): string | undefined {
  let at: string;
  try {
    at = realpathSync(dir);
  } catch {
    return undefined;
  }
  for (;;) {
    const dotGit = join(at, ".git");
    try {
      const st = statSync(dotGit);
      if (st.isDirectory() ? existsSync(join(dotGit, "HEAD")) : st.isFile() && readFileSync(dotGit, "utf8").startsWith("gitdir:")) return at;
    } catch {
      // no .git here: one folder up
    }
    const up = dirname(at);
    if (up === at) return undefined;
    at = up;
  }
}

/** github / gitlab by the remote URL alone (the name in it), else undefined. */
export const urlProvider = (url: string): "github" | "gitlab" | undefined => (/github/i.test(url) ? "github" : /gitlab/i.test(url) ? "gitlab" : undefined);

/**
 * A remote's provider: the per-remote setting (`remote.<name>.pervidereprovider`: github / gitlab / none;
 * anything else is ignored), else the URL. A host only gh / glab knows is found later (gitApi `gitTools`).
 */
export function remoteProvider(url: string, setting: string | undefined): Pick<NonNullable<RepoInfo["remote"]>, "provider" | "setting" | "providerFrom"> {
  const set = (PROVIDER_SETTINGS as readonly string[]).includes(setting ?? "") ? (setting as ProviderSetting) : undefined;
  if (set === "none") return { setting: set };
  if (set) return { provider: set, setting: set, providerFrom: "setting" };
  const provider = urlProvider(url);
  return provider ? { provider, providerFrom: "url" } : {};
}

/** origin's Provider setting as configured, "" when unset (one saved under the app's old name counts). */
async function providerSetting(root: string): Promise<string> {
  for (const key of PROVIDER_KEYS) {
    const v = await git(root, ["config", "--get", `remote.origin.${key}`]).then((s) => s.trim(), () => "");
    if (v) return v;
  }
  return "";
}

/** The git repo `dir` is in, or undefined when it isn't in one. */
export async function repoOf(dir: string): Promise<RepoInfo | undefined> {
  let root: string;
  try {
    root = realpathSync((await git(dir, ["rev-parse", "--show-toplevel"])).trim());
  } catch {
    return undefined;
  }
  const [head, branch, originHead, url, set] = await Promise.all([
    git(root, ["rev-parse", "HEAD"]).then((s) => s.trim(), () => ""),
    git(root, ["symbolic-ref", "--quiet", "--short", "HEAD"]).then((s) => s.trim() || undefined, () => undefined),
    git(root, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]).then((s) => s.trim() || undefined, () => undefined),
    // as configured (not rewritten by url.*.insteadOf): it names the host the user works with
    git(root, ["config", "--get", "remote.origin.url"]).then((s) => s.trim() || undefined, () => undefined),
    // the user's choice for this remote (Git panel: Provider), written by gitBranch.ts `gitSetProvider`
    providerSetting(root),
  ]);
  let defaultBranch = originHead?.replace(/^origin\//, "");
  if (!defaultBranch) {
    for (const name of ["main", "master"]) {
      if (await resolveRef(root, name).then(() => true, () => false)) {
        defaultBranch = name;
        break;
      }
    }
  }
  return { root, head, branch, defaultBranch, remote: url ? { name: "origin", url, ...remoteProvider(url, set) } : undefined };
}

/** A ref (branch, tag, sha, `HEAD~2`…) → its commit sha. Rejects refs that aren't commits. */
export async function resolveRef(root: string, ref: string): Promise<string> {
  if (!ref || ref.startsWith("-")) throw new GitError(`Not a ref: ${ref}`);
  return (await git(root, ["rev-parse", "--verify", "--quiet", "--end-of-options", `${ref}^{commit}`]).catch(() => {
    throw new GitError(`Unknown ref: ${ref}`);
  })).trim();
}

export const mergeBase = async (root: string, a: string, b: string) => (await git(root, ["merge-base", a, b])).trim();

const isAncestor = (root: string, older: string, newer: string) => git(root, ["merge-base", "--is-ancestor", older, newer]).then(() => true, () => false);

/** Most first-parent commits walked to find where a branch was merged. */
const MERGE_WALK = 20_000;

/**
 * Where `head` left the branch whose newest commit is `tip`: their merge-base. Merged already, that is
 * `head` itself and would show nothing: then it is where it left the branch before the merge.
 */
export async function forkPoint(root: string, tip: string, head: string): Promise<string> {
  const base = await mergeBase(root, tip, head);
  if (base !== head || tip === head) return base;
  const line = (await git(root, ["rev-list", "--ancestry-path", "--first-parent", `--max-count=${MERGE_WALK}`, "--end-of-options", `${head}..${tip}`, "--"]).catch(() => "")).split("\n").filter(Boolean);
  const merge = line.at(-1);
  const before = merge && (await resolveRef(root, `${merge}^1`).catch(() => undefined));
  // fast-forwarded: no merge to look before
  if (!before || (await isAncestor(root, head, before))) return base;
  return mergeBase(root, before, head);
}

/**
 * Where `head` left the branch `ref` (its commit here: `tip`). A local branch is often behind origin's
 * copy; a `head` that took in the newer one left it later than the old copy says, and everything the
 * branch got in between would count as changed. So the later of the two is taken (no network).
 */
export async function splitFrom(root: string, ref: string, tip: string, head: string): Promise<string> {
  const base = await mergeBase(root, tip, head);
  const other = ref === "HEAD" || !isBranchName(ref) ? undefined : await resolveRef(root, `refs/remotes/origin/${ref}`).catch(() => undefined);
  if (!other || other === tip) return base;
  const later = await mergeBase(root, other, head).catch(() => base);
  // merged there already: that would leave nothing to show
  return later !== head && later !== base && (await isAncestor(root, base, later)) ? later : base;
}

export async function commitInfo(root: string, sha: string): Promise<{ subject: string; date: string; author: string }> {
  const [subject = "", date = "", author = ""] = (await git(root, ["log", "-1", "--format=%s%x00%cI%x00%an", sha])).trim().split("\0");
  return { subject, date, author };
}


/** Local and remote-tracking branches, most recent commit first. */
export async function listBranches(root: string): Promise<BranchRef[]> {
  const out = await git(root, ["for-each-ref", "--sort=-committerdate", "--format=%(refname)%00%(refname:short)%00%(objectname)%00%(contents:subject)%00%(committerdate:iso-strict)%00%(authorname)", "refs/heads", "refs/remotes"]);
  return out
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [ref = "", name = "", sha = "", subject = "", date = "", author = ""] = line.split("\0");
      return { ref, name, sha, subject, date, remote: ref.startsWith("refs/remotes/"), ...(author ? { author } : {}) };
    })
    .filter((b) => !b.ref.endsWith("/HEAD"));
}


/**
 * Open pull / merge requests, from the refs the host publishes (`git ls-remote`, a network call).
 * GitHub keeps refs/pull/N/head, GitLab refs/merge-requests/N/head. Closed ones stay listed by the
 * host for a while, and titles aren't in git: label them by their head commit once fetched.
 */
export async function listRequests(root: string, remote = "origin"): Promise<RequestRef[]> {
  const out = await git(root, ["ls-remote", remote, "refs/pull/*/head", "refs/merge-requests/*/head"], undefined, 20_000);
  const list: RequestRef[] = [];
  for (const line of out.split("\n")) {
    const [sha, ref] = line.split("\t");
    const m = ref?.match(/^refs\/(pull|merge-requests)\/(\d+)\/head$/);
    if (sha && m) list.push({ number: Number(m[2]), provider: m[1] === "pull" ? "github" : "gitlab", ref: ref!, sha });
  }
  return list.sort((a, b) => b.number - a.number);
}

/** An empty map: git would also move `refs/remotes/origin/*` along with the ref we fetch into. */
const OWN_REF_ONLY = "--refmap=";
let fetchCount = 0;
let fetchHeadFlag: Promise<string[]> | undefined;
/**
 * `--no-write-fetch-head` where git has it (2.29+): our fetches leave the user's FETCH_HEAD as it
 * was (a `git pull` or `git merge FETCH_HEAD` of theirs reads it).
 */
function keepFetchHead(root: string): Promise<string[]> {
  fetchHeadFlag ??= git(root, ["--version"]).then(
    (v) => {
      const [major = 0, minor = 0] = (v.match(/(\d+)\.(\d+)/) ?? []).slice(1).map(Number);
      return major > 2 || (major === 2 && minor >= 29) ? ["--no-write-fetch-head"] : [];
    },
    () => [],
  );
  return fetchHeadFlag;
}

/**
 * Fetches a pull / merge request's head commit and returns its sha. Into a ref of its own, removed
 * after; the user's branches, refs and FETCH_HEAD are left as they were.
 */
export async function fetchRequest(root: string, request: Pick<RequestRef, "ref">, remote = "origin"): Promise<string> {
  if (!/^refs\/(pull|merge-requests)\/\d+\/head$/.test(request.ref)) throw new GitError(`Not a request ref: ${request.ref}`);
  const into = `refs/pervidere/fetch/${process.pid}-${++fetchCount}`;
  try {
    await git(root, ["fetch", "--quiet", "--no-tags", OWN_REF_ONLY, ...(await keepFetchHead(root)), remote, `+${request.ref}:${into}`]);
    return (await git(root, ["rev-parse", `${into}^{commit}`])).trim();
  } finally {
    await git(root, ["update-ref", "-d", into]).catch(() => {});
  }
}

/**
 * Whether a branch name is one git allows (`git check-ref-format --branch`'s rules): never an option
 * (`-…`), no whitespace, control characters, `~ ^ : ? * [ \`, `..`, `@{`, `//`, no part starting
 * with `.` or ending with `.lock`, not ending with `/` or `.`. Non-ASCII letters and `+ @ #` are fine.
 */
export function isBranchName(name: string): boolean {
  if (!name || name.length > 250 || name.startsWith("-") || name === "@") return false;
  for (const ch of name) {
    const c = ch.charCodeAt(0);
    if (c <= 0x20 || c === 0x7f || "~^:?*[\\".includes(ch)) return false;
  }
  if (name.includes("..") || name.includes("@{") || name.includes("//") || name.endsWith("/") || name.endsWith(".")) return false;
  return name.split("/").every((part) => part && !part.startsWith(".") && !part.endsWith(".lock"));
}

/**
 * Fetches a branch's newest commit from `remote`; its sha. Into a ref of its own (removed after),
 * not FETCH_HEAD (left as the user had it, where git allows).
 */
export async function fetchBranch(root: string, branch: string, remote = "origin"): Promise<string> {
  if (!isBranchName(branch)) throw new GitError(`Not a branch name: ${branch}`);
  const into = `refs/pervidere/fetch/${process.pid}-${++fetchCount}`;
  try {
    await git(root, ["fetch", "--quiet", "--no-tags", OWN_REF_ONLY, ...(await keepFetchHead(root)), remote, `+refs/heads/${branch}:${into}`], undefined, 60_000).catch((e: Error) => {
      throw new GitError(`Couldn't fetch ${branch} from ${remote}: ${e.message.trim().split("\n").pop()}`);
    });
    return (await git(root, ["rev-parse", `${into}^{commit}`])).trim();
  } finally {
    await git(root, ["update-ref", "-d", into]).catch(() => {});
  }
}

export type FileStatus = "added" | "modified" | "deleted" | "renamed";

export interface FileChange {
  /** Path relative to the repo root (the new one for renames). */
  path: string;
  status: FileStatus;
  /** Renamed: the old path. */
  from?: string;
  additions: number;
  deletions: number;
  /** Not tracked by git (and not ignored): only when comparing with the working tree. */
  untracked?: true;
}

export interface ChangedFilesOptions {
  /** Count whitespace-only changes too (comparisons and the Changes list do; an assistant's own changes don't). */
  whitespace?: boolean;
  /** Only under this folder (relative to the repo root, `/`-separated). */
  scope?: string;
}

/**
 * Files changed between two commits, renames detected (`-M`), with line counts. Without `whitespace` it is
 * ignored (`-w --ignore-blank-lines`): a file whose only changes are spaces, indentation or blank
 * lines isn't listed (declarations are compared the same way: `codeHash`). Without `head`:
 * between `base` and the working tree (uncommitted changes included), untracked files (not ignored) as added.
 */
export async function changedFiles(root: string, base: string, head?: string, opts: ChangedFilesOptions = {}): Promise<FileChange[]> {
  const range = head ? [base, head] : [base];
  const ws = opts.whitespace ? [] : ["-w", "--ignore-blank-lines"];
  const spec = opts.scope ? ["--", opts.scope] : ["--"];
  const [names, nums, untracked] = await Promise.all([
    git(root, ["diff", "-z", "-M", ...ws, "--name-status", ...range, ...spec]),
    git(root, ["diff", "-z", "-M", ...ws, "--numstat", ...range, ...spec]),
    head ? Promise.resolve("") : git(root, ["ls-files", "-z", "--others", "--exclude-standard", ...spec]),
  ]);
  const kept = parseChanges(names, nums);
  for (const path of untracked.split("\0").filter(Boolean)) {
    let additions = 0;
    try {
      const text = readFileSync(join(root, path), "utf8");
      additions = text ? text.split("\n").length - (text.endsWith("\n") ? 1 : 0) : 0;
    } catch {
      /* unreadable (or binary): no line count */
    }
    kept.push({ path, status: "added", additions, deletions: 0, untracked: true });
  }
  return kept;
}

/**
 * `--name-status -z` and `--numstat -z` output (of `diff` or `show`) → the changed files with line
 * counts. A file --numstat doesn't count (whitespace-only under -w) is left out.
 */
export function parseChanges(names: string, nums: string): FileChange[] {
  const files: FileChange[] = [];
  const parts = names.split("\0");
  for (let i = 0; i < parts.length && parts[i]; ) {
    const code = parts[i++]!;
    if (code.startsWith("R") || code.startsWith("C")) {
      const from = parts[i++]!;
      const path = parts[i++]!;
      files.push(code.startsWith("R") ? { path, from, status: "renamed", additions: 0, deletions: 0 } : { path, status: "added", additions: 0, deletions: 0 });
    } else {
      const path = parts[i++]!;
      files.push({ path, status: code === "A" ? "added" : code === "D" ? "deleted" : "modified", additions: 0, deletions: 0 });
    }
  }
  // numstat -z: "add\tdel\tpath\0", or for renames "add\tdel\t\0from\0to\0"; binary files count "-"
  // Some git versions (e.g. 2.43) still list whitespace-only files in --name-status despite -w;
  // --numstat honors it (binary files and pure renames still get a row), so it decides what's kept.
  const byPath = new Map(files.map((f) => [f.path, f]));
  const counted = new Set<string>();
  const n = nums.split("\0");
  for (let i = 0; i < n.length && n[i]; ) {
    const [add = "0", del = "0", path = ""] = n[i++]!.split("\t");
    const target = path ? path : (i++, n[i++]!);
    counted.add(target);
    const f = byPath.get(target);
    if (f) {
      f.additions = Number(add) || 0;
      f.deletions = Number(del) || 0;
    }
  }
  return files.filter((f) => counted.has(f.path));
}

/**
 * A commit's files in a folder of their own, for scanning: a temporary index (`read-tree`) and
 * `checkout-index` into a cache folder per commit, reused while it exists. The repo's own
 * node_modules folders are linked in, so packages resolve (and types load) as in the checkout.
 */
export async function exportCommit(root: string, sha: string, cacheDir = defaultTreesDir()): Promise<string> {
  if (!/^[0-9a-f]{40,64}$/.test(sha)) throw new GitError(`Not a commit sha: ${sha}`);
  const dir = join(cacheDir, sha);
  if (existsSync(join(dir, ".pv-tree"))) {
    const now = new Date();
    utimesSync(dir, now, now); // recently used: kept by pruneTrees
    return realpathSync(dir);
  }
  mkdirSync(cacheDir, { recursive: true });
  pruneTrees(cacheDir);
  const work = mkdtempSync(join(cacheDir, `${sha.slice(0, 12)}-`));
  try {
    const files = join(work, "files");
    const env = { GIT_INDEX_FILE: join(work, "index") };
    await git(root, ["read-tree", sha], env);
    await git(root, ["checkout-index", "--all", "--force", `--prefix=${files}/`], env);
    linkNodeModules(root, files);
    writeFileSync(join(files, ".pv-tree"), `${sha}\n`);
    rmSync(dir, { recursive: true, force: true });
    renameSync(files, dir);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  return realpathSync(dir);
}

/** How many exported commits are kept, and for how long since last used. */
export const TREES_KEPT = 12;
export const TREES_MAX_AGE_MS = 7 * 24 * 3600_000;

/**
 * Removes exported commits not used for a week, the oldest past the most recent `keep`, and
 * exports left half-done (a temporary folder older than an hour). Never touches anything else.
 */
/**
 * Deletes the exported trees of these commits (a comparison closed: Exit compare). Only folders of
 * the cache holding an export of ours; one in use comes back on the next read.
 */
export function removeTrees(shas: readonly string[], cacheDir = defaultTreesDir()): string[] {
  const gone: string[] = [];
  for (const sha of new Set(shas)) {
    if (!/^[0-9a-f]{40,64}$/.test(sha)) continue;
    const dir = join(cacheDir, sha);
    if (!existsSync(join(dir, ".pv-tree"))) continue;
    rmSync(dir, { recursive: true, force: true });
    gone.push(sha);
  }
  return gone;
}

/** Where commits are exported unless a host says otherwise. */
export const defaultTreesDir = () => join(tmpdir(), "pv-trees");

export function pruneTrees(cacheDir: string, keep = TREES_KEPT, maxAgeMs = TREES_MAX_AGE_MS, now = Date.now()): string[] {
  let entries: string[];
  try {
    entries = readdirSync(cacheDir);
  } catch {
    return [];
  }
  const removed: string[] = [];
  const trees: { path: string; used: number }[] = [];
  for (const name of entries) {
    const path = join(cacheDir, name);
    let used: number;
    try {
      used = statSync(path).mtimeMs;
    } catch {
      continue;
    }
    if (/^[0-9a-f]{40,64}$/.test(name)) trees.push({ path, used });
    else if (/^[0-9a-f]{12}-/.test(name) && now - used > 3600_000) removed.push(path); // an export that never finished
  }
  trees.sort((a, b) => b.used - a.used);
  trees.forEach((t, i) => (i >= keep || now - t.used > maxAgeMs) && removed.push(t.path));
  for (const path of removed) rmSync(path, { recursive: true, force: true });
  return removed;
}

/**
 * Gives the exported tree the checkout's node_modules: every package is linked to the installed one,
 * except workspace packages (links into the repo itself, outside any node_modules), which point at the
 * exported tree's copy — so a monorepo's own packages are read as they are at that commit.
 */
function linkNodeModules(root: string, into: string) {
  const SKIP = new Set([".git", ".explorer", ".next", "dist", "build", "out", "coverage", ".turbo"]);
  const inRepo = (p: string) => p.startsWith(root + "/") && !p.includes("/node_modules/");
  const linkEntries = (from: string, to: string, scoped: boolean) => {
    mkdirSync(to, { recursive: true });
    for (const e of readdirSync(from, { withFileTypes: true })) {
      if (e.name === ".bin" || e.name === ".cache") continue;
      const src = join(from, e.name);
      const dst = join(to, e.name);
      if (existsSync(dst)) continue;
      if (!scoped && e.name.startsWith("@") && e.isDirectory()) {
        linkEntries(src, dst, true);
        continue;
      }
      let target = src;
      if (e.isSymbolicLink()) {
        try {
          target = realpathSync(src);
        } catch {
          continue; // a dangling link
        }
        // relative: the export is built in a temporary folder, then moved into place
        if (inRepo(target)) target = relative(to, join(into, relative(root, target)));
      }
      symlinkSync(target, dst, "dir");
    }
  };
  const walk = (dir: string, depth: number) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (!e.isDirectory() || SKIP.has(e.name)) continue;
      const path = join(dir, e.name);
      if (e.name === "node_modules") {
        const target = join(into, relative(root, path));
        if (existsSync(dirname(target))) linkEntries(path, target, false);
      } else if (depth < 4) walk(path, depth + 1);
    }
  };
  walk(root, 0);
}

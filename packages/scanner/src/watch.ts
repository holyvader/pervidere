import { existsSync, type FSWatcher, readdirSync, statSync, watch } from "node:fs";
import { join } from "node:path";

/** Folders a scan never reads (scanner/src/project.ts DEFAULT_EXCLUDE), and git's: changes there aren't the project's code. */
const SKIP_DIR = /(^|[\\/])(node_modules|\.git|\.next|dist|build|out|coverage|\.explorer|\.turbo|\.cache)([\\/]|$)/;
/** The files a scan reads (sources, not tests / stories / declarations), and those that change how it reads them. */
const SOURCE = /\.(tsx?|jsx?|mjs|cjs|mts|cts)$/;
const SKIP_FILE = /\.d\.[mc]?ts$|\.(test|spec|stories)\.|(^|[\\/])__(tests|mocks)__[\\/]/;
const SETTINGS = /(^|[\\/])(package\.json|tsconfig[^\\/]*\.json|jsconfig\.json|next\.config\.[mc]?[jt]s)$/;

/** Whether a changed path (relative to the project) is one a scan would read differently. */
export function affectsScan(rel: string): boolean {
  if (SKIP_DIR.test(rel)) return false;
  if (SETTINGS.test(rel)) return true;
  return SOURCE.test(rel) && !SKIP_FILE.test(rel) && !/\.config\./.test(rel);
}

/**
 * Whether a changed path (relative to the project) is one a test run could read differently (watch
 * mode, scanner/src/testsWatch.ts): sources and tests both, never declarations, stories, configs or
 * the folders a scan skips (a run's own folder, coverage, `.explorer`: no loop).
 */
export function affectsTests(rel: string): boolean {
  if (SKIP_DIR.test(rel)) return false;
  return SOURCE.test(rel) && !/\.d\.[mc]?ts$|\.stories\.|\.config\./.test(rel);
}

/**
 * Node's recursive `fs.watch` on Linux watches each file by itself: a file replaced rather than
 * written in place (git checkout, Discard, an editor's atomic save) is never reported again. Bun's and
 * the other platforms' recursive watchers don't have that problem.
 */
const NODE_ON_LINUX = process.platform === "linux" && !("Bun" in globalThis);

/**
 * Every change under `root` (`onName`: the path relative to it, "/"-separated; null when the OS gave
 * none), with one recursive watcher, or (`perFolder`, by default where the recursive one loses files)
 * one watcher per folder — a folder's watcher reports its files whatever file is there now — skipping
 * the folders a scan never reads, and adding the folders made later. Returns the function that stops it.
 */
export function watchTree(root: string, onName: (rel: string | null) => void, opts: { perFolder?: boolean; onError?: (e: Error) => void } = {}): () => void {
  if (!(opts.perFolder ?? NODE_ON_LINUX)) {
    const w = watch(root, { recursive: true, persistent: false }, (_event, name) => onName(name == null ? null : String(name).split("\\").join("/")));
    w.on("error", (e) => opts.onError?.(e as Error));
    return () => w.close();
  }
  const watchers = new Map<string, FSWatcher>();
  const drop = (rel: string) => {
    for (const [k, w] of watchers)
      if (k === rel || k.startsWith(`${rel}/`)) {
        w.close();
        watchers.delete(k);
      }
  };
  const add = (rel: string) => {
    if (watchers.has(rel) || (rel && SKIP_DIR.test(rel))) return;
    const abs = rel ? join(root, rel) : root;
    let w: FSWatcher;
    try {
      w = watch(abs, { persistent: false }, (_event, name) => {
        if (name == null) return onName(null);
        const child = rel ? `${rel}/${name}` : String(name);
        onName(child);
        // a folder made (watched, with what's in it already) or gone (its watchers too)
        let dir = false;
        try {
          dir = statSync(join(root, child)).isDirectory();
        } catch {
          /* gone */
        }
        if (dir) addAll(child);
        else if (watchers.has(child)) drop(child);
      });
    } catch {
      return; // gone meanwhile, or not readable
    }
    w.on("error", () => drop(rel));
    watchers.set(rel, w);
  };
  const addAll = (rel: string) => {
    add(rel);
    if (!watchers.has(rel)) return;
    try {
      for (const e of readdirSync(rel ? join(root, rel) : root, { withFileTypes: true })) if (e.isDirectory()) addAll(rel ? `${rel}/${e.name}` : e.name);
    } catch {
      /* gone meanwhile */
    }
  };
  addAll("");
  return () => {
    for (const w of watchers.values()) w.close();
    watchers.clear();
  };
}

export interface WatchOptions {
  /** Quiet this long after the last change before reporting (a save, a formatter, a branch switch: one report). */
  quietMs?: number;
  /** …but never hold changes longer than this while they keep coming. */
  maxWaitMs?: number;
  onError?: (e: Error) => void;
  /** One watcher per folder (default: where the recursive one loses replaced files, Node on Linux). */
  perFolder?: boolean;
  /** Which changed paths count (default `affectsScan`; watch mode's `affectsTests`). */
  accept?: (rel: string) => boolean;
}

/**
 * Watches a project folder for changes a scan would read differently, with one native recursive
 * watcher (FSEvents on macOS, ReadDirectoryChangesW on Windows, inotify on Linux) — no polling, no
 * walking the tree. Changes are batched: `onChange` gets each batch's files (relative paths) once the
 * project has been quiet for `quietMs`. An event without a name (the OS dropped detail) reports `["*"]`.
 * Returns a function that stops watching.
 */
export function watchProject(root: string, onChange: (files: string[]) => void, opts: WatchOptions = {}): () => void {
  const quietMs = opts.quietMs ?? 400;
  const maxWaitMs = opts.maxWaitMs ?? 3000;
  const accept = opts.accept ?? affectsScan;
  if (!existsSync(root) || !statSync(root).isDirectory()) throw new Error(`Not a folder: ${root}`);
  const pending = new Set<string>();
  let quiet: ReturnType<typeof setTimeout> | undefined;
  let since = 0;
  let closed = false;
  const flush = () => {
    clearTimeout(quiet);
    quiet = undefined;
    since = 0;
    if (closed || !pending.size) return;
    const files = [...pending];
    pending.clear();
    onChange(files);
  };
  let stop: () => void;
  try {
    stop = watchTree(
      root,
      (name) => {
        const rel = name ?? "*";
        if (rel !== "*" && !accept(rel)) return;
        pending.add(rel);
        if (!since) since = Date.now();
        clearTimeout(quiet);
        // a steady stream of changes (a long checkout): reported at least every `maxWaitMs`
        quiet = setTimeout(flush, Date.now() - since >= maxWaitMs ? 0 : quietMs);
      },
      { perFolder: opts.perFolder, onError: opts.onError },
    );
  } catch (e) {
    throw new Error(`Can't watch ${root}: ${(e as Error).message}`);
  }
  return () => {
    closed = true;
    clearTimeout(quiet);
    stop();
  };
}

/**
 * One watcher per project, shared by the viewers following it (a window and a reload, two tabs): the
 * servers' `/api/watch` streams. A project's watcher stops when its last follower goes.
 */
const shared = new Map<string, { stop: () => void; followers: Set<(files: string[]) => void> }>();

export function followProject(root: string, onChange: (files: string[]) => void, opts: Omit<WatchOptions, "onError"> & { onError?: (e: Error) => void } = {}): () => void {
  let entry = shared.get(root);
  if (!entry) {
    const followers = new Set<(files: string[]) => void>();
    const stop = watchProject(root, (files) => followers.forEach((f) => f(files)), opts);
    entry = { stop, followers };
    shared.set(root, entry);
  }
  entry.followers.add(onChange);
  const mine = entry;
  return () => {
    mine.followers.delete(onChange);
    if (!mine.followers.size && shared.get(root) === mine) {
      mine.stop();
      shared.delete(root);
    }
  };
}

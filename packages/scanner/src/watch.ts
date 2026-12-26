import { existsSync, type FSWatcher, readdirSync, statSync, watch } from "node:fs";
import { join } from "node:path";

/** Folders a scan never reads (scanner/src/project.ts DEFAULT_EXCLUDE), and git's: changes there aren't the project's code. */
const SKIP_DIR = /(^|[\\/])(node_modules|\.git|\.next|dist|build|out|coverage|\.explorer|\.turbo|\.cache)([\\/]|$)/;
/**
 * Folders whose files nobody has open: dependencies, git's own, tools' caches. Narrower than SKIP_DIR: a
 * project may keep sources in a folder named `coverage` or `build`, and an open file there must follow the disk.
 */
const NOT_OPENED = /(^|[\\/])(node_modules|\.git|\.next|\.explorer|\.turbo|\.cache)([\\/]|$)/;
/** The files a scan reads (sources, not tests / stories / declarations), and those that change how it reads them. */
const SOURCE = /\.(tsx?|jsx?|mjs|cjs|mts|cts|vue|svelte)$/;
/** Templates a component names (Angular); not the page the app starts from. */
const TEMPLATE = /\.html$/;
const SKIP_FILE = /\.d\.[mc]?ts$|\.(test|spec|stories)\.|(^|[\\/])__(tests|mocks)__[\\/]/;
const SETTINGS = /(^|[\\/])(package\.json|tsconfig[^\\/]*\.json|jsconfig\.json|next\.config\.[mc]?[jt]s)$/;

/** Whether a changed path (relative to the project) is one a scan would read differently. */
export function affectsScan(rel: string): boolean {
  if (SKIP_DIR.test(rel)) return false;
  if (SETTINGS.test(rel)) return true;
  if (/\.prisma$/.test(rel)) return true;
  if (TEMPLATE.test(rel)) return !/(^|\/)index\.html$/.test(rel);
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
 * dependencies, git's folder and caches, and adding the folders made later. Returns the function that stops it.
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
    if (watchers.has(rel) || (rel && NOT_OPENED.test(rel))) return;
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
  /**
   * Every file written in the project, whatever it is (Markdown, JSON, styles, tests), sooner than
   * `onChange`: what's open in the viewer is read again. `["*"]`: too many to name, or no name given.
   */
  onDisk?: (files: string[]) => void;
}

/** `onDisk` waits this long for quiet, at most this long while changes keep coming, and names this many files. */
const DISK_QUIET_MS = 100;
const DISK_MAX_WAIT_MS = 500;
const DISK_MAX_FILES = 500;

/** Collects changed paths; `report` gets them once it has been quiet for `quietMs`, or `maxWaitMs` after the first. */
function batcher(quietMs: number, maxWaitMs: number, report: (files: string[]) => void) {
  const pending = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let since = 0;
  const flush = () => {
    since = 0;
    const files = [...pending];
    pending.clear();
    if (files.length) report(files);
  };
  return {
    add(rel: string) {
      pending.add(rel);
      if (!since) since = Date.now();
      clearTimeout(timer);
      // a steady stream of changes (a long checkout): reported at least every `maxWaitMs`
      timer = setTimeout(flush, Date.now() - since >= maxWaitMs ? 0 : quietMs);
    },
    stop() {
      clearTimeout(timer);
      pending.clear();
    },
  };
}

/**
 * Watches a project folder for changes a scan would read differently, with one native recursive
 * watcher (FSEvents on macOS, ReadDirectoryChangesW on Windows, inotify on Linux) — no polling, no
 * walking the tree. Changes are batched: `onChange` gets each batch's files (relative paths) once the
 * project has been quiet for `quietMs`. An event without a name (the OS dropped detail) reports `["*"]`.
 * Returns a function that stops watching.
 */
export function watchProject(root: string, onChange: (files: string[]) => void, opts: WatchOptions = {}): () => void {
  const accept = opts.accept ?? affectsScan;
  if (!existsSync(root) || !statSync(root).isDirectory()) throw new Error(`Not a folder: ${root}`);
  const scan = batcher(opts.quietMs ?? 400, opts.maxWaitMs ?? 3000, onChange);
  const { onDisk } = opts;
  const disk = onDisk && batcher(DISK_QUIET_MS, DISK_MAX_WAIT_MS, (files) => onDisk(files.length > DISK_MAX_FILES || files.includes("*") ? ["*"] : files));
  let stop: () => void;
  try {
    stop = watchTree(
      root,
      (name) => {
        const rel = name ?? "*";
        if (disk && !NOT_OPENED.test(rel)) disk.add(rel);
        if (rel === "*" || accept(rel)) scan.add(rel);
      },
      { perFolder: opts.perFolder, onError: opts.onError },
    );
  } catch (e) {
    throw new Error(`Can't watch ${root}: ${(e as Error).message}`);
  }
  return () => {
    stop();
    scan.stop();
    disk?.stop();
  };
}

/**
 * One watcher per project, shared by the viewers following it (a window and a reload, two tabs): the
 * servers' `/api/watch` streams. A project's watcher stops when its last follower goes.
 */
type Follower = { onChange: (files: string[]) => void; onDisk?: (files: string[]) => void };
const shared = new Map<string, { stop: () => void; followers: Set<Follower> }>();

export function followProject(root: string, onChange: (files: string[]) => void, opts: WatchOptions = {}): () => void {
  let entry = shared.get(root);
  if (!entry) {
    const followers = new Set<Follower>();
    const stop = watchProject(root, (files) => followers.forEach((f) => f.onChange(files)), { ...opts, onDisk: (files) => followers.forEach((f) => f.onDisk?.(files)) });
    entry = { stop, followers };
    shared.set(root, entry);
  }
  const me: Follower = { onChange, onDisk: opts.onDisk };
  entry.followers.add(me);
  const mine = entry;
  return () => {
    mine.followers.delete(me);
    if (!mine.followers.size && shared.get(root) === mine) {
      mine.stop();
      shared.delete(root);
    }
  };
}

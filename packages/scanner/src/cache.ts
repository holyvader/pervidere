import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { APP_ID } from "@pervidere/schema/legacy";
import type { FileExtract } from "./extract/types.ts";
import { writeWhole } from "./wholeFile.ts";

/** Bump when extract output changes shape/semantics to invalidate caches. */
export const EXTRACT_VERSION = 49; // 49: requests handed over whole (ApiCall.through, DeclExtract.bases), instances a function of the file gave back. 48: requests through shared functions (RawRef.given, nested; ApiCall.methodFrom, base; FileExtract.clients). 42: .svelte files. 41: .vue files, Pinia stores, Nuxt handlers. 40: database calls (dbCalls, tables, dbArgs). 39: Angular (decorated classes, templates, inject()). 38: routes written in code (FileExtract.codeRoutes, tanstackRoutes), functions that only return a path are constants. 37: objects' methods as functions, services made by calls or from names (FileExtract.members, wraps), a helper's calls with different URLs each on their own, URL objects read (`new URL(path, base)`, `url.toString()`), a variable read in its own function. 36: whether a component's or hook's calls and API calls run on an event (a handler, useCallback, useMutation) rather than on load (RawRef.event, ApiCall.event), for the endpoints of a route. 35: API calls behind services: URLs with `{name}` for constants / parameters (FileExtract.consts, RawRef.args), more HTTP clients (`this.http`, `axios({ url })`, any `…Instance`), instances as aliases, `superClass`, `this.m()` / `super.m()`. 34: where a render condition is decided (Condition.at / side, render trees only) and a call's column (col), for the coverage lens. 33: React Router route configs (routeConfig) and its navigation (Link to, navigate, Form action, fetchers). 32: where a component's props come from (`from`: a package, lib.dom). 31: types read with TypeScript 5 configs (baseUrl) rewritten for tsgo, so aliased imports resolve. 30: a constructor's parameter properties as parameters (name and type). 29 (28 was a partial version of it): calls' method (`Foo.m()`, through instances), the class method they're made from; class methods' endLine and their types' refs. 27: where a component renders its own props (JSX slots). 26: module-level constants made by a call (madeBy). 25: a call's line. 24: API calls, React Query queries / mutations / invalidations. 23: TanStack file routes (fileRoute). 22: a factory component's wrapped component as its render tree's element. 21: factory components through Object.assign(call(…)) and a JSX-rendering function argument. 20: files' line count. 19: object constants, factory components, cache(), JSX in helpers, values as uses, module-level callbacks. 18: hashes ignore whitespace. 17: return statements' hash. 16: 16: annotations as written (props / params / return). 15: 15: types printed without truncation. 14: 14: declarations' endLine + source hash (diffs). 13: 13: "use cache", cacheLife / cacheTag, revalidateTag / updateTag, plain fetch()

/** The app's folder among the system's caches (PERVIDERE_CACHE_DIR overrides): what it holds can always be built again. */
export function cacheRoot(env: Record<string, string | undefined> = process.env, platform: string = process.platform, home = homedir()): string {
  if (env.PERVIDERE_CACHE_DIR) return resolve(env.PERVIDERE_CACHE_DIR);
  if (platform === "darwin") return join(home, "Library", "Caches", APP_ID, "projects");
  if (platform === "win32") return join(env.LOCALAPPDATA || join(home, "AppData", "Local"), APP_ID, "Cache", "projects");
  return join(env.XDG_CACHE_HOME || join(home, ".cache"), APP_ID, "projects");
}

const FILE = `extract-v${EXTRACT_VERSION}.json`;
const CACHE_FILE = /^extract-v\d+\.json$/;
/** Says which project a cache folder is for; also what marks a folder as one of ours. */
const OWNER = "project.json";

/** A project's own folder under `cacheRoot`: nothing is ever written into the project itself. */
export const cacheDir = (rootDir: string) =>
  join(cacheRoot(), `${basename(rootDir).replace(/[^\w.-]/g, "_").slice(0, 40)}-${createHash("sha1").update(rootDir).digest("hex").slice(0, 20)}`);

export const cachePath = (rootDir: string) => join(cacheDir(rootDir), FILE);

/** Up to 0.8.5 the cache was in the project, `<root>/.explorer/cache`. */
const oldCacheDir = (rootDir: string) => join(rootDir, ".explorer", "cache");

function readCache(path: string): Map<string, FileExtract> | undefined {
  try {
    const data = JSON.parse(readFileSync(path, "utf8")) as FileExtract[];
    return new Map(data.map((f) => [f.absPath, f]));
  } catch {
    return undefined;
  }
}

export function loadCache(rootDir: string): Map<string, FileExtract> {
  return readCache(cachePath(rootDir)) ?? readCache(join(oldCacheDir(rootDir), FILE)) ?? new Map();
}

/** Never throws: without a cache the next scan is only slower. */
export function saveCache(rootDir: string, files: Iterable<FileExtract>) {
  const dir = cacheDir(rootDir);
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, OWNER), JSON.stringify({ rootDir }));
    writeWhole(join(dir, FILE), JSON.stringify([...files]));
    for (const f of readdirSync(dir)) if (CACHE_FILE.test(f) && f !== FILE) rmSync(join(dir, f), { force: true });
  } catch {
    return; // the old cache, if any, stays in use
  }
  removeOldCache(rootDir);
  pruneCaches();
}

const isRealDir = (p: string) => lstatSync(p, { throwIfNoEntry: false })?.isDirectory() ?? false;

/**
 * Takes the cache an older version left out of the project. Only the cache's own files go; `.explorer`
 * itself goes when nothing else is in it (`bun run scan` used to write snapshots there, and a dev
 * server started on them keeps its conversations and threads beside them: those stay).
 */
export function removeOldCache(rootDir: string) {
  const cache = oldCacheDir(rootDir);
  const explorer = dirname(cache);
  try {
    if (!isRealDir(explorer)) return; // none, or a link to somewhere else
    if (isRealDir(cache)) {
      for (const f of readdirSync(cache)) if (CACHE_FILE.test(f)) rmSync(join(cache, f), { force: true });
      removeIfEmpty(cache);
    }
    removeIfEmpty(explorer);
  } catch {
    /* a project that can't be written to keeps it */
  }
}

/** Finder's .DS_Store doesn't count as content. */
function removeIfEmpty(dir: string) {
  const left = readdirSync(dir);
  if (left.some((f) => f !== ".DS_Store")) return;
  for (const f of left) rmSync(join(dir, f), { force: true });
  rmdirSync(dir);
}

let pruned = false;
/** Once a run: the caches of folders that are gone (deleted projects, worktrees, exported commits). */
function pruneCaches() {
  if (pruned) return;
  pruned = true;
  removeDeadCaches();
}

export function removeDeadCaches(root = cacheRoot()) {
  let names: string[] = [];
  try {
    names = readdirSync(root);
  } catch {
    return;
  }
  for (const name of names) {
    const dir = join(root, name);
    try {
      const { rootDir } = JSON.parse(readFileSync(join(dir, OWNER), "utf8")) as { rootDir?: unknown };
      // the name is the project's: a folder that only happens to hold a project.json isn't ours
      if (typeof rootDir === "string" && cacheDir(rootDir) === dir && !existsSync(rootDir)) rmSync(dir, { recursive: true, force: true });
    } catch {
      /* not a cache folder */
    }
  }
}

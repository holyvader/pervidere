import { constants, copyFileSync, existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import type { SetupEnv, SetupInfo } from "@pervidere/schema";
import { type Answer, err, isAnswer } from "./answer.ts";
import { git, repoOf } from "./git.ts";
import { managerOf } from "./scripts.ts";
import { real, relInside, resolveLaneTree, resolveThread, type ThreadsCtx } from "./threads.ts";
import { parseWorktreeList } from "./worktrees.ts";

/*
 * What a folder needs before it runs, for the Welcome tab (viewer lib/welcome.ts): its packages, the
 * environment files a fresh checkout doesn't have (git ignores them), its dev script.
 *
 *   POST /api/git/setup      {path}  → SetupInfo (reads only)
 *   POST /api/git/setup-env  {path}  → {copied: string[]}
 *
 * The copy takes nothing but the folder from the page: which files, and from where, is found again
 * here. Only a project the app has read; from its repository's main checkout or its own example file,
 * plain files only (no links), never over a file that exists.
 */

const ENV_FILE = /^\.env(\.[A-Za-z0-9_-]+)*$/;
const EXAMPLE = /\.(example|sample|template|dist|defaults?)$/;
const EXAMPLES = [".env.local.example", ".env.example", ".env.sample", ".env.template", ".env.local.sample", ".env.dist"];

const isPlainFile = (p: string) => {
  try {
    return lstatSync(p).isFile();
  } catch {
    return false;
  }
};

/** The folder's own environment files (examples left out). */
function envFilesIn(dir: string): string[] {
  try {
    return readdirSync(dir).filter((f) => ENV_FILE.test(f) && !EXAMPLE.test(f) && isPlainFile(join(dir, f))).sort();
  } catch {
    return [];
  }
}

interface Pkg {
  name?: unknown;
  packageManager?: string;
  scripts?: Record<string, unknown>;
  dependencies?: Record<string, unknown>;
  devDependencies?: Record<string, unknown>;
  workspaces?: unknown;
}
function readPkg(dir: string): Pkg | undefined {
  try {
    const v = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as unknown;
    return v && typeof v === "object" ? (v as Pkg) : undefined;
  } catch {
    return undefined;
  }
}

/** The environment files to bring in, and from where: the main checkout's that are missing here, else the example's copy. */
export function envPlan(dir: string, mainDir: string | undefined, pkg: Pkg | undefined): (SetupEnv & { pairs: [from: string, to: string][] }) | undefined {
  const here = envFilesIn(dir);
  if (mainDir && mainDir !== dir) {
    const files = envFilesIn(mainDir).filter((f) => !existsSync(join(dir, f)));
    if (files.length) return { from: "main", files, done: false, pairs: files.map((f) => [join(mainDir, f), join(dir, f)]) };
  }
  if (here.length) return { from: "here", files: here, done: true, pairs: [] };
  const example = EXAMPLES.find((f) => isPlainFile(join(dir, f)));
  if (!example) return undefined;
  const deps = { ...pkg?.dependencies, ...pkg?.devDependencies };
  // Next and Vite read .env.local over .env, and it's the one their .gitignore leaves out
  const to = example.startsWith(".env.local") || deps.next || deps.vite ? ".env.local" : ".env";
  return { from: "example", example, files: [to], done: false, pairs: [[join(dir, example), join(dir, to)]] };
}

/** The packages are there: node_modules (or Yarn's .pnp.cjs) here or above, up to the repository's top. */
export function installed(dir: string, top: string | undefined): boolean {
  for (let at = dir; ; at = dirname(at)) {
    if (existsSync(join(at, "node_modules")) || existsSync(join(at, ".pnp.cjs"))) return true;
    if (!top || at === top || dirname(at) === at) return false;
  }
}

/** How a script is run by hand: npm needs `run` (`npm dev` isn't a command). */
export const runCommand = (manager: string, script: string) => `${manager} ${manager === "npm" ? "run " : ""}${script}`;

/** What runs it while you work: `dev`, else `start`, `serve`, `develop`. */
export const devScriptOf = (scripts: Record<string, unknown> | undefined) => ["dev", "start", "serve", "develop"].find((n) => typeof scripts?.[n] === "string");

const STACK: [string, string][] = [
  ["next", "Next.js"],
  ["@remix-run/react", "Remix"],
  ["expo", "Expo"],
  ["react-router", "React Router"],
  ["@tanstack/react-start", "TanStack Start"],
  ["vite", "Vite"],
  ["react", "React"],
];
/** "Next.js 15", "React 19": the main packages with their major version. */
function stackOf(pkg: Pkg | undefined): string[] {
  const deps = { ...pkg?.devDependencies, ...pkg?.dependencies };
  return STACK.flatMap(([dep, label]) => {
    const v = deps[dep];
    if (typeof v !== "string") return [];
    const major = /^[\^~>=v\s]*(\d+)/.exec(v)?.[1];
    return [major && major !== "0" ? `${label} ${major}` : label];
  }).slice(0, 3);
}

/** `github.com/acme/web-app`, from any form of a remote's URL (no sign-in in it, no `.git`). */
export function remoteWords(url: string): string {
  const ssh = /^(?:[\w.-]+@)?([\w.-]+):(?!\/\/)(.+)$/.exec(url);
  const web = /^\w+:\/\/(?:[^@/]*@)?([^/:]*)(?::\d+)?\/(.+)$/.exec(url);
  const [host, path] = ssh ? [ssh[1]!, ssh[2]!] : web ? [web[1]!, web[2]!] : ["", url];
  const p = path.replace(/\/$/, "").replace(/\.git$/, "");
  return host ? `${host}/${p.replace(/^\//, "")}` : p;
}

export async function placeOf(ctx: ThreadsCtx, path: unknown): Promise<Answer | { dir: string; top?: string; mainDir?: string; kind: SetupInfo["kind"] }> {
  if (typeof path !== "string" || !path) return err(400, "invalid", "path is required");
  const dir = real(path);
  if (!existsSync(dir)) return err(400, "invalid", `Not a folder: ${path}`);
  const thread = resolveThread(ctx, dir) ?? resolveLaneTree(ctx, dir);
  if (!thread && ctx.knownRoot && !ctx.knownRoot(dir)) return err(400, "invalid", `Not a project the app has read: ${path}`);
  const top = await git(dir, ["rev-parse", "--show-toplevel"]).then((s) => real(s.trim()), () => undefined);
  if (!top) return { dir, kind: "folder" };
  const trees = await git(top, ["worktree", "list", "--porcelain"]).then(parseWorktreeList, () => []);
  const first = trees[0];
  const main = first && !first.bare ? real(first.path) : undefined;
  if (!main || main === top) return { dir, top, kind: first?.bare ? "worktree" : "main" };
  const sub = relative(top, dir).split(sep).join("/");
  return { dir, top, kind: thread ? "thread" : "worktree", ...(!sub ? { mainDir: main } : relInside(sub) ? { mainDir: join(main, sub) } : {}) };
}

export async function setupInfo(ctx: ThreadsCtx, path: unknown): Promise<Answer> {
  const p = await placeOf(ctx, path);
  if (isAnswer(p)) return p;
  const { dir, top, mainDir, kind } = p;
  const pkg = readPkg(dir);
  const env = envPlan(dir, mainDir, pkg);
  const hasDeps = !!pkg && (Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).length > 0 || !!pkg.workspaces);
  const dev = devScriptOf(pkg?.scripts);
  const repo = top ? await repoOf(dir).catch(() => undefined) : undefined;
  let behind: number | undefined;
  if (top && repo?.defaultBranch) {
    const base = repo.remote ? `${repo.remote.name}/${repo.defaultBranch}` : repo.defaultBranch;
    behind = await git(dir, ["rev-list", "--count", `HEAD..${base}`]).then((s) => Number(s.trim()), () => undefined);
  }
  const readme = readdirSync(dir).find((f) => /^readme(\.(md|mdx|markdown|txt))?$/i.test(f) && isPlainFile(join(dir, f)));
  const body: SetupInfo = {
    dir,
    kind,
    ...(mainDir ? { mainDir } : {}),
    ...(repo?.branch ? { branch: repo.branch } : {}),
    ...(repo?.defaultBranch ? { base: repo.defaultBranch } : {}),
    ...(behind !== undefined ? { behind } : {}),
    ...(repo?.remote ? { remote: remoteWords(repo.remote.url) } : {}),
    stack: stackOf(pkg),
    ...(hasDeps ? { install: { command: `${managerOf(dir, pkg)} install`, done: installed(dir, top) } } : {}),
    ...(env ? { env: { from: env.from, files: env.files, done: env.done, ...(env.example ? { example: env.example } : {}) } } : {}),
    ...(dev ? { dev: { script: dev, command: runCommand(managerOf(dir, pkg!), dev) } } : {}),
    ...(readme ? { readme } : {}),
  };
  return { status: 200, body };
}

export async function copyEnv(ctx: ThreadsCtx, path: unknown): Promise<Answer> {
  const p = await placeOf(ctx, path);
  if (isAnswer(p)) return p;
  const { dir, mainDir } = p;
  const plan = envPlan(dir, mainDir, readPkg(dir));
  const copied: string[] = [];
  for (const [from, to] of plan?.pairs ?? []) {
    if (!isPlainFile(from)) continue;
    try {
      // COPYFILE_EXCL: never over a file (or a link) that appeared meanwhile
      copyFileSync(from, to, constants.COPYFILE_EXCL);
      copied.push(relative(dir, to));
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code !== "EEXIST") return err(400, "invalid", `Couldn't write ${relative(dir, to)}${code ? ` (${code})` : ""}`);
    }
  }
  return { status: 200, body: { copied } };
}

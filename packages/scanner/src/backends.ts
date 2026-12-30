import { NOT_JSON, appSent, inFile } from "@pervidere/schema/say";
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { Backend, BackendCaller, BackendElsewhere, BackendFolder, BackendFolderInfo, BackendList, BackendRead, Snapshot } from "@pervidere/schema";
import { git, readOnlyGit } from "./git.ts";
import { listConnectors, saveConnectors } from "./connectors.ts";
import { withOpenApi } from "./openapi.ts";

/*
 * The project's backends in other repositories: `.pervidere/backends.json`, kept in git with the project
 * (/api/backends on both servers). The file says which repositories and which addresses they answer; where a
 * copy is on this computer is the app's own setting, never written here. The file may come with a cloned
 * repository, so nothing in it is fetched, cloned or run by itself.
 */

export const BACKENDS_FILE = ".pervidere/backends.json";
/** A request's body: the connectors' list is the largest (connectors.ts). */
export const BACKENDS_BODY_MAX = 4 * 1024 * 1024;
const BACKENDS_FILE_MAX = 256 * 1024;
const MOST = 50;

interface Answer {
  status: number;
  body: unknown;
}
const fail = (status: number, error: string): Answer => ({ status, body: { error } });
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const text = (v: unknown, max = 500): v is string => typeof v === "string" && !!v.trim() && v.length <= max && !/[\0\r\n]/.test(v);

/** A repository's address without how it's reached: `git@github.com:acme/shop.git` and `https://github.com/acme/shop` are one. */
export function repoIdOf(url: string): string {
  const u = url.trim().replace(/[/\\]+$/, "").replace(/\.git$/i, "");
  const m = /^[a-z][a-z\d+.-]*:\/\/(?:[^@/]*@)?([^/:]+)(?::\d+)?\/(.+)$/i.exec(u) ?? /^(?:[^@/\s]+@)?([^/:\s]{2,}):(?!\/\/)(.+)$/.exec(u);
  return m ? `${m[1]!.toLowerCase()}/${m[2]!.replace(/^\/+/, "").toLowerCase()}` : u;
}

/** What's wrong with an entry, in words; undefined: nothing. */
function problemOf(b: unknown): string | undefined {
  if (!isObj(b)) return "it isn't an object";
  if (!text(b.name, 100)) return "it has no name";
  if (b.git !== undefined && (!text(b.git) || /^-/.test(b.git) || /^ext::/i.test(b.git))) return inFile(".pervidere/backends.json", `${b.name}: "git"`, `the repository's address`);
  if (b.git && (/^[a-z][a-z\d+.-]*:\/\/[^@/]*:[^@/]*@/i.test(b.git) || /^https?:\/\/[^@/]+@/i.test(b.git))) return `${b.name}: the address has a sign-in in it. This file goes into git: leave the password or token out`;
  if (b.branch !== undefined && !text(b.branch)) return inFile(".pervidere/backends.json", `${b.name}: "branch"`, `a name`);
  const within = (v: unknown) => text(v) && !isAbsolute(v) && !/^[a-z][a-z\d+.-]*:/i.test(v) && !v.split(/[\\/]/).includes("..");
  if (b.folder !== undefined && !within(b.folder)) return inFile(".pervidere/backends.json", `${b.name}: "folder"`, `a folder in the repository`);
  if (b.openapi !== undefined && !within(b.openapi)) return inFile(".pervidere/backends.json", `${b.name}: "openapi"`, `a file in the repository`);
  if (!Array.isArray(b.answers) || !b.answers.length || !b.answers.every((a) => text(a))) return `${b.name}: "answers" must list what its addresses start with`;
  if (b.picks !== undefined && !(isObj(b.picks) && Object.values(b.picks).every((v) => typeof v === "string"))) return inFile(".pervidere/backends.json", `${b.name}: "picks"`, `endpoints by request`);
  return undefined;
}

function parse(raw: string): { backends: Backend[]; rest: Record<string, unknown> } | string {
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch (e) {
    return (e as Error).message;
  }
  if (!isObj(v) || !Array.isArray(v.backends)) return `it has no list of "backends"`;
  if (v.backends.length > MOST) return `more than ${MOST} backends`;
  for (const b of v.backends) {
    const p = problemOf(b);
    if (p) return p;
  }
  const names = v.backends.map((b) => (b as Backend).name);
  const twice = names.find((n, i) => names.indexOf(n) !== i);
  if (twice) return `two backends are named ${twice}`;
  const { backends, ...rest } = v;
  return { backends: backends as Backend[], rest };
}

/** The file's text, or why it isn't read: a link could lead out of the project. */
function fileOf(root: string): { raw?: string; error?: string } {
  const dir = join(root, ".pervidere");
  const file = join(root, BACKENDS_FILE);
  for (const p of [dir, file]) {
    const st = lstatSync(p, { throwIfNoEntry: false });
    if (!st) return {};
    if (st.isSymbolicLink() || (p === dir ? !st.isDirectory() : !st.isFile())) return { error: "it's a link or not a regular file" };
    if (p === file && st.size > BACKENDS_FILE_MAX) return { error: "it's too large" };
  }
  try {
    return { raw: readFileSync(file, "utf8") };
  } catch (e) {
    return { error: (e as Error).message };
  }
}

/** The project's backends, as its file lists them. */
export function readBackends(root: string): { backends: Backend[]; rest: Record<string, unknown>; error?: string } {
  const { raw, error } = fileOf(root);
  if (error) return { backends: [], rest: {}, error };
  if (raw === undefined) return { backends: [], rest: {} };
  const p = parse(raw);
  return typeof p === "string" ? { backends: [], rest: {}, error: p } : p;
}

const remoteOf = (dir: string) => readOnlyGit("a backend", () => git(dir, ["config", "--get", "remote.origin.url"])).then((s) => s.trim(), () => "");
const branchOf = (dir: string) =>
  readOnlyGit("a backend", () => git(dir, ["symbolic-ref", "--quiet", "--short", "HEAD"])).then(
    (s) => s.trim() || undefined,
    // (no branch: at a commit)
    () => readOnlyGit("a backend", () => git(dir, ["rev-parse", "--short", "HEAD"])).then((s) => s.trim() || undefined, () => undefined),
  );
const topOf = (dir: string) => readOnlyGit("a backend", () => git(dir, ["rev-parse", "--show-toplevel"])).then((s) => realpathSync(s.trim()), () => undefined);

/** A repository's address as others could use it, without a sign-in; undefined: only this computer knows it. */
export function sharedAddress(url: string): string | undefined {
  const u = url.trim().replace(/^(https?:\/\/)[^/]*@/i, "$1").replace(/^([a-z][a-z\d+.-]*:\/\/[^:@/]*):[^/]*@/i, "$1@").replace(/[?#].*$/, "");
  return /^file:/i.test(u) || repoIdOf(u) === u.replace(/[/\\]+$/, "").replace(/\.git$/i, "") || problemOf({ name: "x", answers: ["/"], git: u }) ? undefined : u;
}

/** What a picked folder says about itself: nothing of it has to be typed. */
export async function folderInfo(picked: string): Promise<BackendFolderInfo | { error: string }> {
  if (!isAbsolute(picked) || !statSync(picked, { throwIfNoEntry: false })?.isDirectory()) return { error: "The folder isn't there" };
  const at = realpathSync(picked);
  const top = await topOf(at);
  if (!top) return { dir: at };
  const url = sharedAddress(await remoteOf(top));
  const folder = relative(top, at).split(sep).join("/");
  const branch = await branchOf(top);
  return { dir: top, ...(folder ? { folder } : {}), ...(url ? { git: url } : {}), ...(branch ? { branch } : {}) };
}

/** Whether a folder on this computer is the backend's repository (without `url`: that it's there), and the branch it's on. */
export async function checkFolder(dir: string, url?: string, folder?: string): Promise<BackendFolder> {
  if (!isAbsolute(dir) || !statSync(dir, { throwIfNoEntry: false })?.isDirectory()) return { ok: false, error: "The folder isn't there" };
  const top = await topOf(dir);
  if (url && !top) return { ok: false, error: "This folder isn't a git repository" };
  if (!url || !top) {
    if (folder && !statSync(join(dir, folder), { throwIfNoEntry: false })?.isDirectory()) return { ok: false, error: `It has no folder ${folder}` };
    const branch = top && (await branchOf(top));
    return { ok: true, dir: realpathSync(dir), ...(branch ? { branch } : {}) };
  }
  const remote = await remoteOf(top);
  if (!remote || repoIdOf(remote) !== repoIdOf(url)) return { ok: false, error: remote ? `This folder is another repository: ${repoIdOf(remote)}` : "This folder's repository has no origin, so it can't be told which it is" };
  if (folder && !statSync(join(top, folder), { throwIfNoEntry: false })?.isDirectory()) return { ok: false, error: `The repository has no folder ${folder}` };
  const branch = await branchOf(top);
  return { ok: true, dir: top, ...(branch ? { branch } : {}) };
}

export interface BackendsContext {
  /** Folders of the projects opened in the app: a backend among them needs no asking. */
  roots: () => string[];
  /** A project a write may go to. */
  knownRoot?: (dir: string) => boolean;
  /** Reads a repository the way a project is read, without types. */
  read: (dir: string) => Promise<Snapshot>;
  /** Tests stand in for the assistant. */
  ask?: (q: import("./askOnce.ts").Question) => Promise<string | Answer>;
}

/** The projects the app has opened that are one of these repositories, by repository. */
async function knownCopies(backends: Backend[], roots: string[]): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const wanted = new Set(backends.flatMap((b) => (b.git ? [repoIdOf(b.git)] : [])));
  if (!wanted.size) return out;
  const seen = new Set<string>();
  await Promise.all(
    roots.map(async (r) => {
      if (!existsSync(r)) return;
      const top = await topOf(r);
      if (!top || seen.has(top)) return;
      seen.add(top);
      const url = await remoteOf(top);
      if (url && wanted.has(repoIdOf(url))) out[repoIdOf(url)] ??= top;
    }),
  );
  return out;
}

/** What the other opened projects have and this one doesn't: a backend added once is picked, not typed again. */
async function elsewhereOf(root: string, mine: Backend[], roots: string[]): Promise<BackendElsewhere[]> {
  const real = (d: string) => (existsSync(d) ? realpathSync(d) : d);
  const key = (b: Backend, at: string) => `${b.git ? repoIdOf(b.git) : `${at}#${b.name}`}\0${b.folder?.replace(/^[./]+|\/+$/g, "") ?? ""}`;
  const seen = new Set(mine.map((b) => key(b, root)));
  // (nor this repository itself: other projects name it as theirs)
  const top = existsSync(root) ? await topOf(root) : undefined;
  const own = top && (await remoteOf(top));
  if (own) seen.add(key({ name: "", git: own, folder: relative(top, real(root)).split(sep).join("/"), answers: [] }, root));
  const out: BackendElsewhere[] = [];
  for (const dir of new Set(roots.filter((r) => existsSync(r)).map(real))) {
    if (dir === real(root)) continue;
    for (const backend of readBackends(dir).backends) {
      if (seen.has(key(backend, dir))) continue;
      seen.add(key(backend, dir));
      out.push({ project: basename(dir), root: dir, backend });
    }
  }
  return out.sort((a, b) => a.backend.name.localeCompare(b.backend.name)).slice(0, MOST);
}

/** The projects the app has opened whose own file says this repository answers them. */
async function callersOf(root: string, roots: string[]): Promise<BackendCaller[]> {
  const top = existsSync(root) ? await topOf(root) : undefined;
  const url = top && (await remoteOf(top));
  if (!url) return [];
  const id = repoIdOf(url);
  const here = relative(top, realpathSync(root)).split(sep).join("/");
  const out: BackendCaller[] = [];
  for (const dir of new Set(roots.filter((r) => existsSync(r)).map((r) => realpathSync(r)))) {
    if (dir === realpathSync(root)) continue;
    const { backends } = readBackends(dir);
    // (one repository may hold several servers, each in its folder)
    const as = backends.find((b) => !!b.git && repoIdOf(b.git) === id && (!here || !b.folder || b.folder.replace(/^[./]+|\/+$/g, "") === here));
    if (as) out.push({ name: basename(dir), dir, backends, as: as.name });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

const reading = new Map<string, Promise<BackendRead>>();
/** Folders read as a backend since the app started: their own list may be changed from the project that leads there. */
const gone = new Set<string>();
/** Whether the app read this folder as a backend: its code then opens, read-only. */
export const readAsBackend = (dir: string) => gone.has(dir);

/** /api/backends: list (GET), /folder, /check and /connectors (GET), /save, /read and /connectors/save (POST, JSON). */
export async function backendsRequest(sub: string, method: string | undefined, q: URLSearchParams, contentType: string, body: unknown, ctx: BackendsContext): Promise<Answer> {
  const op = sub.replace(/^\/+|\/+$/g, "");
  if (op === "" || op === "check" || op === "folder" || op === "callers") {
    if (method !== "GET") return fail(405, "GET only");
    if (op === "check") return { status: 200, body: await checkFolder(q.get("dir") ?? "", q.get("git") || undefined, q.get("folder") || undefined) };
    if (op === "folder") {
      const info = await folderInfo(q.get("dir") ?? "");
      return "error" in info ? fail(404, info.error) : { status: 200, body: info };
    }
    const root = q.get("path");
    if (!root) return fail(400, "path is required");
    if (op === "callers") return { status: 200, body: { callers: await callersOf(resolve(root), ctx.roots()) } };
    const { backends, error } = readBackends(resolve(root));
    const others = error ? [] : await elsewhereOf(resolve(root), backends, ctx.roots());
    const copies = await knownCopies([...backends, ...others.map((o) => o.backend)], ctx.roots());
    const copyOf = (b: Backend) => (b.git ? copies[repoIdOf(b.git)] : undefined);
    const known = Object.fromEntries(backends.flatMap((b) => (copyOf(b) ? [[b.name, copyOf(b)!]] : [])));
    const elsewhere = others.map((o) => ({ ...o, ...(copyOf(o.backend) ? { dir: copyOf(o.backend)! } : {}) }));
    const list: BackendList = { backends, ...(error ? { error } : {}), known, ...(elsewhere.length ? { elsewhere } : {}) };
    return { status: 200, body: list };
  }
  // the project's connectors (connectors.ts): list (GET /connectors), save (POST /connectors/save)
  if (op === "connectors" || (op === "connectors/draft" && method === "GET")) {
    if (method !== "GET") return fail(405, "GET only");
    const root = q.get("path");
    if (!root) return fail(400, "path is required");
    return op === "connectors" ? { status: 200, body: listConnectors(resolve(root)) } : (await import("./connectorsDraft.ts")).connectorsDraftRequest(op, method, resolve(root), {});
  }
  if (op !== "save" && op !== "read" && op !== "connectors/save" && !op.startsWith("connectors/draft")) return fail(404, "not found");
  if (method !== "POST") return fail(405, "POST only");
  if (!contentType.startsWith("application/json")) return fail(415, NOT_JSON);
  if (!isObj(body)) return fail(400, "Invalid JSON body");
  if (op === "read") {
    if (typeof body.dir !== "string" || !isAbsolute(body.dir) || !statSync(body.dir, { throwIfNoEntry: false })?.isDirectory()) return fail(404, "The folder isn't there any more");
    if (body.folder !== undefined && problemOf({ name: "x", git: "x", answers: ["/"], folder: body.folder })) return fail(400, appSent("folder", "a folder in the repository"));
    if (body.openapi !== undefined && problemOf({ name: "x", git: "x", answers: ["/"], openapi: body.openapi })) return fail(400, appSent("openapi", "a file in the repository"));
    const openapi = body.openapi as string | undefined;
    const top = realpathSync(body.dir);
    const wanted = body.folder ? join(top, body.folder as string) : top;
    if (!existsSync(wanted)) return fail(404, `The repository has no folder ${body.folder as string}`);
    // (a link in the repository could lead out of it)
    const dir = realpathSync(wanted);
    if (dir !== top && !dir.startsWith(top + sep)) return fail(400, appSent("folder", "a folder in the repository"));
    gone.add(dir);
    const key = `${dir}\0${openapi ?? ""}`;
    let job = reading.get(key);
    if (!job) {
      // (its Java, Kotlin and C# code first: the OpenAPI file then adds only the endpoints no code shows)
      job = Promise.all([ctx.read(dir).then(async (snapshot) => (await import("./languages/index.ts")).withLanguages(snapshot, dir)), branchOf(dir)]).then(([snapshot, branch]) => ({ snapshot: withOpenApi(snapshot, dir, openapi), ...(branch ? { branch } : {}) }));
      reading.set(key, job);
      const over = () => reading.delete(key);
      job.then(over, over);
    }
    try {
      return { status: 200, body: await job };
    } catch (e) {
      return fail(500, (e as Error).message);
    }
  }
  if (typeof body.path !== "string" || !body.path) return fail(400, "path is required");
  const root = resolve(body.path);
  if (!existsSync(root) || (ctx.knownRoot && !ctx.knownRoot(root) && !gone.has(root))) return fail(400, "Not an open project");
  // connectors an assistant proposes (connectorsDraft.ts); only in an open project, never a folder read as a backend
  if (op.startsWith("connectors/draft")) return ctx.knownRoot && !ctx.knownRoot(root) ? fail(400, "Not an open project") : (await import("./connectorsDraft.ts")).connectorsDraftRequest(op, method, root, body, ctx.ask ? { ask: ctx.ask } : {});
  if (op === "connectors/save") {
    const r = saveConnectors(root, body.connectors, body.was);
    return "error" in r ? fail(r.status, r.error) : { status: 200, body: r };
  }
  if (!Array.isArray(body.backends)) return fail(400, appSent("backends", "a list"));
  const old = readBackends(root);
  if (old.error) return fail(409, `${BACKENDS_FILE} can't be read, so it isn't written over: ${old.error}`);
  // (changed by someone else since it was shown: a teammate's pull, an editor)
  if (body.was !== undefined && JSON.stringify(body.was) !== JSON.stringify(old.backends)) return fail(409, "The list changed since you opened it. Look at it again, then save");
  const out = parse(JSON.stringify({ ...old.rest, backends: body.backends }));
  if (typeof out === "string") return fail(400, out);
  const dir = join(root, ".pervidere");
  mkdirSync(dir, { recursive: true });
  const file = join(root, BACKENDS_FILE);
  writeFileSync(`${file}.tmp`, `${JSON.stringify({ ...out.rest, backends: out.backends }, null, 2)}\n`);
  renameSync(`${file}.tmp`, file);
  return { status: 200, body: { backends: out.backends } };
}

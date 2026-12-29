import { existsSync, readFileSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join, posix, relative, sep } from "node:path";
import type { PackageChange, PackageFolder, PackageManager, PackagesInfo } from "@pervidere/schema";
import semver from "semver";
import { type Answer, isAnswer } from "./answer.ts";
import { git } from "./git.ts";
import { managerOf } from "./scripts.ts";
import { installed, placeOf } from "./setup.ts";
import type { ThreadsCtx } from "./threads.ts";

/*
 * Which packages a project asks for in another version than the one installed:
 *
 *   POST /api/git/packages  {path, subfolders?}  → PackagesInfo (reads only, runs no package manager)
 *
 * An install is a folder with a lockfile, with the workspaces that lockfile covers. Each dependency
 * its package.json files name is compared: the lockfile's version against node_modules', or
 * package.json's range where the lockfile doesn't follow package.json yet. What the packages use
 * themselves is counted and named. A folder never installed isn't behind: the Welcome tab's "Install
 * packages" says that, and `never` tells what it asks for, for a script that failed there. A lockfile that can't be read leaves the ranges to go by.
 */

const LOCKS: [file: string, manager: PackageManager][] = [
  ["bun.lock", "bun"],
  ["bun.lockb", "bun"],
  ["pnpm-lock.yaml", "pnpm"],
  ["yarn.lock", "yarn"],
  ["package-lock.json", "npm"],
];
const lockIn = (dir: string) => LOCKS.find(([f]) => existsSync(join(dir, f)))?.[0];

type Deps = Record<string, string>;
interface Pkg {
  dependencies?: Deps;
  devDependencies?: Deps;
  optionalDependencies?: Deps;
  packageManager?: string;
  overrides?: unknown;
  resolutions?: unknown;
  pnpm?: { overrides?: unknown };
}
const isMap = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const readText = (file: string) => {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
};
const parseMap = (text: string | undefined): Record<string, unknown> | undefined => {
  try {
    const v = JSON.parse(text ?? "") as unknown;
    return isMap(v) ? v : undefined;
  } catch {
    return undefined;
  }
};

// ── Lockfiles ────────────────────────────────────────────────────────────────────────────────────

interface Locked {
  spec?: string;
  version?: string;
  limited?: boolean;
}
/** What a lockfile says, whatever its format. */
export interface Lock {
  /** The workspaces it covers (folders relative to it, "" for its own); undefined: the format doesn't say. */
  members?: string[];
  /** The version a dependency of a workspace is locked to; `spec` undefined there: not in the lockfile. `limited`: only for some systems. */
  find(member: string, name: string, spec: string): Locked | undefined;
  /** Names of locked packages, by install path or id, that node_modules doesn't have as they are locked. */
  behind(root: string): Promise<string[]>;
}

/** `3.0.1(react@19.0.0)`, `is-number@7.0.0`, `/is-number@7.0.0`, `1.0.0_react@18` → the plain version; undefined for links and URLs. */
function plainVersion(v: string): string | undefined {
  const t = v.replace(/\(.*$/, "");
  const at = t.lastIndexOf("@");
  return semver.valid(at > 0 ? t.slice(at + 1) : t) ?? semver.valid(t.replace(/^\/.*\//, "").replace(/_.*$/, "")) ?? undefined;
}
const nameOfId = (id: string) => id.replace(/^\//, "").replace(/(.)@.*$/s, "$1");

/** Maps of maps and plain values: the part of YAML lockfiles are written in. `until`: a top-level key to stop at. */
export function yamlMaps(text: string, until?: RegExp): Record<string, unknown> {
  const top: Record<string, unknown> = {};
  const stack: { indent: number; map: Record<string, unknown> }[] = [{ indent: -1, map: top }];
  for (const line of text.split(/\r?\n/)) {
    const m = /^( *)(?:"((?:[^"\\]|\\.)*)"|'((?:[^']|'')*)'|([^\s#'"-][^:]*?|-[^\s:][^:]*?|[^\s#'"-].*?)):(?:\s+(.*))?$/.exec(line);
    if (!m) continue;
    const indent = m[1]!.length;
    const key = m[2] ?? m[3]?.replaceAll("''", "'") ?? m[4]!;
    if (!indent && until?.test(key)) break;
    while (stack.at(-1)!.indent >= indent) stack.pop();
    const raw = m[5]?.trim();
    if (raw) stack.at(-1)!.map[key] = raw.replace(/^(["'])(.*)\1$/, "$2");
    else {
      const map: Record<string, unknown> = {};
      stack.at(-1)!.map[key] = map;
      stack.push({ indent, map });
    }
  }
  return top;
}

const DEP_KINDS = ["dependencies", "devDependencies", "optionalDependencies"] as const;
const mapAt = (m: Record<string, unknown> | undefined, key: string) => (isMap(m?.[key]) ? (m[key] as Record<string, unknown>) : undefined);
const textAt = (m: Record<string, unknown> | undefined, key: string) => (typeof m?.[key] === "string" ? (m[key] as string) : undefined);

function pnpmLock(text: string): Lock {
  const doc = yamlMaps(text, /^(packages|snapshots)$/);
  // a folder without workspaces, in the older formats: its dependencies at the top
  const importers = mapAt(doc, "importers") ?? { ".": doc };
  const ids = (t: string) => new Set([...(/^packages:\s*\n([\s\S]*?)(?=^\S|(?![\s\S]))/m.exec(t)?.[1] ?? "").matchAll(/^ {2}'?([^\s'].*?)'?:\s*(?:\{.*)?$/gm)].map((m) => m[1]!));
  const limited = new Set([...text.matchAll(/^ {2}'?([^\s'].*?)'?:\s*\n(?: {4}.*\n)*? {4}(?:os|cpu|libc):/gm)].map((m) => m[1]!.replace(/^\//, "")));
  const locked = (name: string, spec: string | undefined, v: string): Locked => {
    const version = plainVersion(v);
    return { spec, version, limited: limited.has(`${name}@${version}`) };
  };
  return {
    members: Object.keys(importers).map((k) => (k === "." ? "" : k)),
    find(member, name) {
      const at = mapAt(importers, member || ".");
      for (const kind of DEP_KINDS) {
        const v = mapAt(at, kind)?.[name];
        if (typeof v === "string") return locked(name, textAt(mapAt(at, "specifiers"), name), v);
        if (isMap(v)) return locked(name, textAt(v, "specifier"), textAt(v, "version") ?? "");
      }
      return at ? {} : undefined;
    },
    async behind(root) {
      // pnpm keeps a copy of the lockfile it installed
      const was = await readFile(join(root, "node_modules/.pnpm/lock.yaml"), "utf8").catch(() => undefined);
      if (was === undefined || was === text) return [];
      const have = ids(was);
      return [...ids(text)].filter((id) => !have.has(id)).map(nameOfId);
    },
  };
}

/** The versions at `node_modules` paths, read 64 at a time. */
async function versionsAt(root: string, paths: string[]): Promise<(string | undefined)[]> {
  const out: (string | undefined)[] = [];
  for (let i = 0; i < paths.length; i += 64)
    out.push(...(await Promise.all(paths.slice(i, i + 64).map((p) => readFile(join(root, p, "package.json"), "utf8").then((t) => textAt(parseMap(t), "version") ?? "", () => undefined)))));
  return out;
}
const sameVersion = (a: string, b: string) => a === b || (!!semver.valid(a) && !!semver.valid(b) && semver.eq(a, b));

function npmLock(doc: Record<string, unknown>): Lock | undefined {
  const packages = mapAt(doc, "packages");
  if (!packages) {
    // npm 6: only the folder's own packages
    const deps = mapAt(doc, "dependencies");
    return deps && { find: (_m, name) => ({ version: semver.valid(textAt(mapAt(deps, name), "version")) ?? undefined }), behind: async () => [] };
  }
  const entry = (path: string) => mapAt(packages, path);
  return {
    members: Object.keys(packages).filter((k) => !/(^|\/)node_modules\//.test(k)),
    find(member, name) {
      const own = entry(member);
      if (!own) return undefined;
      const spec = DEP_KINDS.map((k) => textAt(mapAt(own, k), name)).find(Boolean);
      for (let at = member; ; at = at.includes("/") ? posix.dirname(at) : "") {
        const e = entry(posix.join(at, "node_modules", name));
        if (e) return { spec, version: e.link ? undefined : (semver.valid(textAt(e, "version")) ?? undefined), limited: !!(e.os || e.cpu || e.libc) };
        if (!at) return { spec };
      }
    },
    async behind(root) {
      const all = Object.keys(packages).filter((k) => /(^|\/)node_modules\//.test(k) && !entry(k)!.link && semver.valid(textAt(entry(k), "version")));
      const have = await versionsAt(root, all);
      return all
        .filter((k, i) => {
          const e = entry(k)!;
          // left out on purpose: another system's, or optional
          if (have[i] === undefined) return !(e.optional || e.devOptional || e.peer || e.inBundle || e.os || e.cpu || e.libc);
          return !!have[i] && !sameVersion(have[i]!, textAt(e, "version")!);
        })
        .map((k) => k.slice(k.lastIndexOf("node_modules/") + 13));
    },
  };
}

/** JSON with trailing commas (bun.lock). */
const looseJson = (text: string) => parseMap(text.replace(/"(?:\\.|[^"\\])*"|,(?=\s*[}\]])/g, (m) => (m[0] === '"' ? m : "")));

function bunLock(doc: Record<string, unknown>): Lock | undefined {
  const workspaces = mapAt(doc, "workspaces");
  const packages = mapAt(doc, "packages");
  if (!workspaces || !packages) return undefined;
  const idOf = (key: string) => (Array.isArray(packages[key]) ? String((packages[key] as unknown[])[0]) : undefined);
  const about = (key: string) => (packages[key] as unknown[]).find(isMap);
  const limited = (key: string) => {
    const a = about(key);
    return !!(a?.os || a?.cpu || a?.libc);
  };
  return {
    members: Object.keys(workspaces),
    find(member, name) {
      const own = mapAt(workspaces, member);
      if (!own) return undefined;
      const spec = DEP_KINDS.map((k) => textAt(mapAt(own, k), name)).find(Boolean);
      const key = [`${textAt(own, "name")}/${name}`, name].find((k) => idOf(k));
      return key ? { spec, version: plainVersion(idOf(key)!), limited: limited(key) } : { spec };
    },
    async behind(root) {
      const keys = Object.keys(packages).filter((k) => plainVersion(idOf(k) ?? ""));
      // may be missing: another system's, optional ones, and what those use
      const spare = new Set([...Object.keys(packages).filter(limited), ...[...Object.keys(packages).map(about), ...Object.values(workspaces)].flatMap((a) => (isMap(a) ? Object.keys(mapAt(a, "optionalDependencies") ?? {}) : []))]);
      for (const key of spare) if (packages[key]) for (const kind of DEP_KINDS) for (const name of Object.keys(mapAt(about(key), kind) ?? {})) spare.add(name);
      const skip = (key: string) => spare.has(key) || spare.has(nameOfId(idOf(key)!));
      const isolated = await readdir(join(root, "node_modules/.bun")).catch(() => undefined);
      if (isolated) {
        // `react-dom@19.0.0+<its peers>`
        const have = new Set(isolated.map((d) => d.slice(0, (d.indexOf("+", d.lastIndexOf("@")) + 1 || d.length + 1) - 1)));
        const all = new Set(isolated);
        const dirOf = (key: string) => idOf(key)!.replaceAll("/", "+");
        return keys.filter((k) => !all.has(dirOf(k)) && !have.has(dirOf(k)) && !skip(k)).map((k) => nameOfId(idOf(k)!));
      }
      // hoisted: `a/b` is b inside a; what a workspace has for itself is left to its own dependencies
      const names = new Set(Object.values(workspaces).map((w) => (isMap(w) ? textAt(w, "name") : undefined)));
      const parts = (key: string) => key.match(/@[^/]+\/[^/]+|[^/]+/g) ?? [];
      const nested = keys.filter((k) => !(parts(k).length > 1 && names.has(parts(k)[0])));
      const have = await versionsAt(root, nested.map((k) => parts(k).map((p) => `node_modules/${p}`).join("/")));
      return nested.filter((k, i) => (have[i] === undefined ? !skip(k) : !!have[i] && !sameVersion(have[i]!, plainVersion(idOf(k)!)!))).map((k) => nameOfId(idOf(k)!));
    },
  };
}

function yarnLock(text: string): Lock {
  const entries = new Map<string, { version?: string; resolved?: string; resolution?: string; conditions?: boolean }>();
  let now: { version?: string; resolved?: string; resolution?: string; conditions?: boolean } | undefined;
  for (const line of text.split(/\r?\n/)) {
    if (/^[^\s#].*:$/.test(line)) {
      now = {};
      // `"a@^1, a@^2":` (Yarn 2+) and `a@^1, "@b/c@^2":` (Yarn 1)
      for (const key of line.slice(0, -1).replaceAll('"', "").split(/,\s*/)) entries.set(key, now);
      continue;
    }
    const m = /^ {2}(version|resolved|resolution|conditions):?\s+"?(.*?)"?$/.exec(line);
    if (!m || !now) continue;
    if (m[1] === "conditions") now.conditions = true;
    else now[m[1] as "version"] = m[2];
  }
  return {
    find(_member, name, spec) {
      const e = entries.get(`${name}@${spec}`) ?? entries.get(`${name}@npm:${spec}`);
      return e ? { spec, version: e.resolution?.includes("@workspace:") ? undefined : (semver.valid(e.version) ?? undefined), limited: e.conditions } : {};
    },
    async behind(root) {
      const integrity = parseMap(await readFile(join(root, "node_modules/.yarn-integrity"), "utf8").catch(() => undefined));
      const was = mapAt(integrity, "lockfileEntries");
      // Yarn 1 writes down what it installed
      if (was) return [...new Set([...entries].filter(([k, e]) => e.resolved && was[k] !== e.resolved && !(k in was && !was[k])).map(([k]) => nameOfId(k)))];
      const state = await readFile(join(root, "node_modules/.yarn-state.yml"), "utf8").catch(() => undefined);
      if (state === undefined) return [];
      const have = new Set([...state.matchAll(/^"?([^\s"#].*?)"?:$/gm)].map((m) => m[1]!));
      return [...new Set([...entries.values()].filter((e) => e.resolution?.includes("@npm:") && !e.conditions && !have.has(e.resolution)).map((e) => nameOfId(e.resolution!)))];
    },
  };
}

export function readLock(root: string, file: string | undefined): Lock | undefined {
  if (!file || file === "bun.lockb") return undefined;
  const text = readText(join(root, file));
  if (!text?.trim()) return undefined;
  if (file === "pnpm-lock.yaml") return pnpmLock(text);
  if (file === "yarn.lock") return yarnLock(text);
  const doc = file === "bun.lock" ? looseJson(text) : parseMap(text);
  return doc && (file === "bun.lock" ? bunLock(doc) : npmLock(doc));
}

// ── What is installed ────────────────────────────────────────────────────────────────────────────

/** The version of `name` that code in `dir` gets, up to the install's folder: "" when it has none written, undefined when it isn't there. */
function installedIn(dir: string, root: string, name: string): string | undefined {
  for (let at = dir; ; at = dirname(at)) {
    const text = readText(join(at, "node_modules", name, "package.json"));
    if (text !== undefined) return textAt(parseMap(text), "version") ?? "";
    if (at === root || dirname(at) === at) return undefined;
  }
}
/** Yarn's Plug'n'Play keeps no node_modules: the versions its map names. */
function pnpVersions(text: string, name: string): string[] {
  const n = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // `["x", "npm:1.0.0"]`, or under another name `["y", ["x", "npm:1.0.0"]]`, over several escaped lines
  return [...new Set([...text.matchAll(new RegExp(`\\["${n}", (?:\\[[\\\\\\s]*"[^"]+",[\\\\\\s]*)?"(?:virtual:[^"#]*#)?npm:([^"]+)"`, "g"))].map((m) => plainVersion(m[1]!)).filter((v): v is string => !!v))];
}

/** Names the project forces a version for (`overrides`, `resolutions`): their lockfile entry doesn't repeat package.json's range. */
function forcedNames(root: string, pkg: Pkg | undefined): Set<string> {
  const names = new Set<string>();
  const add = (v: unknown) => {
    if (!isMap(v)) return;
    for (const [k, inner] of Object.entries(v)) {
      names.add(nameOfId(/((?:@[^/>]+\/)?[^/>]+)$/.exec(k)?.[1] ?? k));
      add(inner);
    }
  };
  add(pkg?.overrides);
  add(pkg?.resolutions);
  add(pkg?.pnpm?.overrides);
  add(mapAt(yamlMaps(readText(join(root, "pnpm-workspace.yaml")) ?? ""), "overrides"));
  return names;
}

const lineOf = (text: string, name: string, spec: string) => {
  const at = text.split("\n").findIndex((l) => l.includes(`${JSON.stringify(name)}`) && l.includes(JSON.stringify(spec)) && l.indexOf(JSON.stringify(name)) < l.lastIndexOf(JSON.stringify(spec)));
  return at < 0 ? undefined : at + 1;
};
/** A range a version can be held against: not a folder, a URL, a tag or a catalog. */
const rangeOf = (spec: string) => semver.validRange(spec.replace(/^npm:(?:(?:@[^/]+\/)?[^@]+@)?/, "")) ?? undefined;

/** One install: what its package.json files ask for against its node_modules. `members`: folders with a package.json, relative to `root`. */
export async function compareInstall(root: string, members: string[], lockfile: string | undefined, countOthers = true): Promise<{ changes: PackageChange[]; others: string[] } | undefined> {
  const pnp = readText(join(root, ".pnp.cjs"));
  if (pnp === undefined && !existsSync(join(root, "node_modules"))) return undefined;
  const lock = readLock(root, lockfile);
  const forced = forcedNames(root, parseMap(readText(join(root, "package.json"))) as Pkg | undefined);
  const found = new Map<string, PackageChange>();
  const named = new Set<string>();
  for (const member of members) {
    const dir = join(root, member);
    const text = readText(join(dir, "package.json"));
    const pkg = parseMap(text);
    if (!text || !pkg) continue;
    const asked = new Map<string, { spec: string; optional: boolean }>();
    for (const kind of DEP_KINDS)
      for (const [name, spec] of Object.entries(mapAt(pkg, kind) ?? {})) if (typeof spec === "string" && /^(@[\w.~-]+\/)?[\w.~-]+$/.test(name) && !/^\.+$/.test(name)) asked.set(name, { spec, optional: kind === "optionalDependencies" });
    for (const [name, { spec, optional }] of asked) {
      named.add(name);
      const locked = lock?.find(member, name, spec);
      // the lockfile answers for the range package.json has now; else the range itself does
      const follows = !!locked && (locked.spec === undefined ? !!locked.version && lockfile !== "yarn.lock" : locked.spec === spec || forced.has(name));
      const version = follows ? locked!.version : undefined;
      const range = rangeOf(spec);
      const fits = (have: string) => (version ? sameVersion(have, version) : follows || !range || !semver.valid(have) || semver.satisfies(have, range, { includePrerelease: true }));
      let have: string | undefined;
      if (pnp !== undefined) {
        const all = pnpVersions(pnp, name);
        if ((!version && !range) || all.some(fits)) continue;
        have = all[0];
      } else {
        have = installedIn(dir, root, name);
        if (have !== undefined && (!have || fits(have))) continue;
      }
      if (have === undefined && (optional || locked?.limited)) continue;
      const want = version ?? spec;
      const key = `${name}\n${have ?? ""}\n${want}`;
      const same = found.get(key);
      if (same) same.in.push(member);
      else {
        const line = lineOf(text, name, spec);
        found.set(key, { name, ...(have ? { have } : {}), want, ...(lock && !follows ? { unlocked: true as const } : {}), in: [member], ...(line ? { line } : {}) });
      }
    }
  }
  const others = lock && countOthers ? [...new Set((await lock.behind(root)).filter((n) => !named.has(n)))].sort() : [];
  return { changes: [...found.values()].sort((a, b) => a.name.localeCompare(b.name)), others };
}

// ── Where the installs are ───────────────────────────────────────────────────────────────────────

const SKIP = /^(node_modules|dist|build|out|coverage|\..*)$/;
const MAX_FOLDERS = 400;

/** The folders under `dir` with a package.json, relative to it: git's list (nothing it ignores), else a walk. */
async function packageFolders(dir: string, inGit: boolean): Promise<string[]> {
  if (inGit) {
    const listed = await git(dir, ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ":(glob)**/package.json"]).catch(() => undefined);
    if (listed !== undefined) return [...new Set(listed.split("\0").filter((f) => f && !/(^|\/)node_modules\//.test(f)).map((f) => f.replace(/(^|\/)package\.json$/, "")))].sort().slice(0, MAX_FOLDERS);
  }
  const out: string[] = [];
  const walk = async (rel: string, depth: number): Promise<void> => {
    const entries = await readdir(join(dir, rel), { withFileTypes: true }).catch(() => []);
    if (entries.some((e) => e.name === "package.json" && e.isFile())) out.push(rel);
    if (depth < 5) for (const e of entries) if (e.isDirectory() && !SKIP.test(e.name) && out.length < MAX_FOLDERS) await walk(posix.join(rel, e.name), depth + 1);
  };
  await walk("", 0);
  return out;
}

/** `packages/*`, `apps/**`, `!apps/old`: whether a workspace list covers a folder. */
export function coveredBy(globs: readonly string[], folder: string): boolean {
  const re = (g: string) => new RegExp(`^${g.replace(/^\.\//, "").replace(/\/$/, "").replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*\*\/?|\*/g, (m) => (m === "*" ? "[^/]*" : ".*"))}$`);
  let on = false;
  for (const g of globs) if (re(g.replace(/^!/, "")).test(folder)) on = !g.startsWith("!");
  return on;
}
function workspaceGlobs(root: string, manager: PackageManager): string[] {
  if (manager === "pnpm") return [...(/^packages:\s*\n((?:\s*(?:-|#).*\n?|\s*\n)*)/m.exec(`${readText(join(root, "pnpm-workspace.yaml")) ?? ""}\n`)?.[1] ?? "").matchAll(/^\s*-\s*["']?([^"'\s#]+)/gm)].map((m) => m[1]!);
  const w = parseMap(readText(join(root, "package.json")))?.workspaces;
  const list = Array.isArray(w) ? w : isMap(w) && Array.isArray(w.packages) ? w.packages : [];
  return list.filter((g): g is string => typeof g === "string");
}

export async function outdatedPackages(dir: string, top: string | undefined, subfolders = true): Promise<PackageFolder[]> {
  const folders = (await packageFolders(dir, !!top)).filter((f) => existsSync(join(dir, f, "package.json")));
  const out: PackageFolder[] = [];
  const add = async (root: string, at: string, members: string[], lockfile: string | undefined, whole: boolean) => {
    const got = await compareInstall(root, members, lockfile, whole);
    if (!got || !(got.changes.length + got.others.length)) return;
    const manager = managerOf(root, (parseMap(readText(join(root, "package.json"))) ?? {}) as Pkg);
    const runs = join(dir, at);
    const from = relative(root, runs).split(sep).join("/");
    // a project that is one workspace of a bigger repository: paths from the project
    const changes = from ? got.changes.map((c) => ({ ...c, in: c.in.map((m) => (m === from ? "" : posix.relative(from, m))) })) : got.changes;
    out.push({ dir: runs, path: at, manager, command: `${manager} install`, ...(lockfile && !from ? { lockfile } : {}), changes, others: got.others.length, ...(got.others.length ? { otherNames: got.others } : {}) });
  };
  const roots = folders.filter((f) => f && lockIn(join(dir, f)));
  const nearest = (f: string) => roots.filter((r) => f === r || f.startsWith(`${r}/`)).sort((a, b) => b.length - a.length)[0];
  const inside = (root: string, base: string, own: string[]) => {
    const file = lockIn(root);
    const covered = new Set(readLock(root, file)?.members);
    const globs = workspaceGlobs(root, LOCKS.find(([f]) => f === file)?.[1] ?? "npm");
    return own.map((f) => (base ? posix.relative(base, f) : f)).filter((m) => !m || covered.has(m) || coveredBy(globs, m));
  };

  // the project's own install: here, or the workspace root above it
  if (folders.includes("")) {
    let root = dir;
    while (!lockIn(root) && top && root !== top && dirname(root) !== root) root = dirname(root);
    const at = relative(root, dir).split(sep).join("/");
    const own = folders.filter((f) => nearest(f) === undefined);
    if (lockIn(root) && at) {
      const members = inside(root, "", own.map((f) => posix.join(at, f)));
      if (members.includes(at)) await add(root, "", members, lockIn(root), false);
      else await add(dir, "", [""], undefined, false);
    } else await add(dir, "", inside(dir, "", own), lockIn(dir), true);
  }
  if (subfolders) for (const r of roots) await add(join(dir, r), r, inside(join(dir, r), r, folders.filter((f) => nearest(f) === r)), lockIn(join(dir, r)), true);
  return out;
}

/** A folder nothing was ever installed for: everything its package.json asks for. */
export function neverInstalled(dir: string, top: string | undefined): PackageFolder | undefined {
  if (installed(dir, top)) return undefined;
  const text = readText(join(dir, "package.json"));
  const pkg = parseMap(text);
  if (!text || !pkg) return undefined;
  const asked = new Map(DEP_KINDS.filter((k) => k !== "optionalDependencies").flatMap((k) => Object.entries(mapAt(pkg, k) ?? {})).filter((e): e is [string, string] => typeof e[1] === "string"));
  if (!asked.size) return undefined;
  const manager = managerOf(dir, pkg as Pkg);
  const changes = [...asked].map(([name, want]): PackageChange => {
    const line = lineOf(text, name, want);
    return { name, want, in: [""], ...(line ? { line } : {}) };
  });
  return { dir, path: "", manager, command: `${manager} install`, changes: changes.sort((a, b) => a.name.localeCompare(b.name)), others: 0 };
}

export async function packagesInfo(ctx: ThreadsCtx, path: unknown, subfolders: boolean): Promise<Answer> {
  const p = await placeOf(ctx, path);
  if (isAnswer(p)) return p;
  const never = neverInstalled(p.dir, p.top);
  const body: PackagesInfo = { dir: p.dir, folders: await outdatedPackages(p.dir, p.top, subfolders), ...(never ? { never } : {}) };
  return { status: 200, body };
}

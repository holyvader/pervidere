import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { CONTRACTS_DIR, type CheckedLine, type ContractFolder, type ContractLine, type ContractNote, type ContractProblem, type ContractsCheck, type ContractsInfo, type ContractTexts, type ImportCheck, inDir, type LinkedTest, parseContract, testsById, type Violation } from "@pervidere/schema/contracts";
import { isTestFile } from "@pervidere/schema/tests";
import { parseSync } from "oxc-parser";
import type { Answer } from "./agentLibrary.ts";
import { projectFiles } from "./codeNav.ts";
import { byHand } from "./handWrites.ts";
import { createResolver, SOURCE_EXT } from "./resolve.ts";
import { relPathOk, testsInfo } from "./tests.ts";

/*
 * /api/contracts: what both servers answer (vite-plugin-snapshots.ts and packages/server). Reads
 * every `<folder>/.contracts/*.md` (the format: schema/src/contracts.ts), runs their import checks
 * over the project's imports and links their lines to tests by ID. Works from the files on disk, not
 * from a snapshot, so it is right whoever wrote the code. It runs no project code: a line's test
 * results come from the Tests workspace.
 *
 *   GET  /api/contracts?path=              → ContractsInfo
 *   POST /api/contracts/known {path, file, id} → ContractsInfo: the rule's violations written down as known
 *   POST /api/contracts/create {path, dir} → { file }: a starter contract for a folder (an existing one is left as it is)
 *   POST /api/contracts/rule {path, dir, kind, text, targets?, files?} → { file, id }: an import rule added to a folder's contract
 *   POST /api/contracts/check {path, texts?} → ContractsCheck: with `texts`, the project checked against those contract
 *     texts instead of the ones on disk (an AI's turn can't pass by editing the contract)
 *   POST /api/contracts/restore {path, file, text, now} → {}: a contract file put back (`null`: it wasn't there), unless
 *     it no longer reads `now`
 *   /api/contracts/draft*                  → contracts written by an assistant, to look at first (contractsDraft.ts)
 */

/** The most a request's body may be: a check and a restore carry contract texts. */
export const contractsBodyMax = (sub: string) => (sub === "/check" || sub === "/restore" ? 2 * 1024 * 1024 : 16 * 1024);
const MAX_FILE = 2_000_000;

export interface ContractsContext {
  knownRoot: (root: string) => boolean;
  env?: Record<string, string | undefined>;
}

export interface Import {
  specifier: string;
  line: number;
  /** Only types: nothing of it is left when the code runs. */
  type?: true;
}
interface Parsed {
  stamp: string;
  mtimeMs: number;
  imports: Import[];
}
/** An import with where it leads: a project file, or a package. */
export interface Edge {
  from: string;
  line: number;
  specifier: string;
  to?: string;
  type?: true;
}

const parsed: Map<string, Map<string, Parsed>> = ((globalThis as { __pvContractImports?: Map<string, Map<string, Parsed>> }).__pvContractImports ??= new Map());

/** A file's import and re-export specifiers with their lines (`import("…")` too, when it's a plain string). */
export function importsOf(file: string, text: string): Import[] {
  const lang = /\.[cm]?ts$/.test(file) ? "ts" : /\.tsx$/.test(file) ? "tsx" : "jsx";
  let mod: ReturnType<typeof parseSync>["module"];
  try {
    mod = parseSync(file, text, { lang }).module;
  } catch {
    return [];
  }
  const types = (entries: readonly { isType: boolean }[]) => (entries.length && entries.every((e) => e.isType) ? { type: true as const } : {});
  const found: { specifier: string; at: number; type?: true }[] = mod.staticImports.map((i) => ({ specifier: i.moduleRequest.value, at: i.start, ...types(i.entries) }));
  for (const e of mod.staticExports) {
    const r = e.entries.find((x) => x.moduleRequest)?.moduleRequest;
    if (r) found.push({ specifier: r.value, at: e.start, ...types(e.entries) });
  }
  for (const d of mod.dynamicImports) {
    const s = /^(["'`])([^"'`$\\]+)\1$/.exec(text.slice(d.moduleRequest.start, d.moduleRequest.end).trim());
    if (s) found.push({ specifier: s[2]!, at: d.start });
  }
  found.sort((a, b) => a.at - b.at);
  let line = 1;
  let at = 0;
  return found.map((f) => {
    for (; at < f.at; at++) if (text.charCodeAt(at) === 10) line++;
    return { specifier: f.specifier, line, ...(f.type ? { type: true as const } : {}) };
  });
}

/** The imports of the project's sources (tests too) as written. Unchanged files aren't parsed again. `all`: these are the whole project's, so what is known of others goes. */
export async function readImports(root: string, files: readonly string[], all = true): Promise<{ imports: Map<string, readonly Import[]>; mtimes: Map<string, number> }> {
  const real = realpathSync(root);
  const cache = parsed.get(root) ?? new Map<string, Parsed>();
  parsed.set(root, cache);
  const imports = new Map<string, readonly Import[]>();
  const mtimes = new Map<string, number>();
  let busy = 0;
  for (const file of files) {
    if (!SOURCE_EXT.test(file) || /\.d\.[cm]?ts$/.test(file)) continue;
    const abs = join(real, file);
    let hit = cache.get(file);
    try {
      const st = statSync(abs);
      if (!st.isFile() || st.size > MAX_FILE) continue;
      const stamp = `${st.mtimeMs}-${st.size}`;
      if (hit?.stamp !== stamp) {
        hit = { stamp, mtimeMs: st.mtimeMs, imports: importsOf(file, readFileSync(abs, "utf8")) };
        cache.set(file, hit);
      }
    } catch {
      // deleted since the listing (git still lists it), or unreadable
      cache.delete(file);
      continue;
    }
    mtimes.set(file, hit!.mtimeMs);
    imports.set(file, hit!.imports);
    // a first read of a big project gives other requests their turn
    if (++busy % 100 === 0) await new Promise((ok) => setImmediate(ok));
  }
  if (all) for (const k of cache.keys()) if (!mtimes.has(k)) cache.delete(k);
  return { imports, mtimes };
}
/** Where imports lead. `files`: the project's then, for an import of a file that isn't on disk any more. */
export async function edgesOf(root: string, imports: ReadonlyMap<string, readonly Import[]>, files?: ReadonlySet<string>): Promise<Edge[]> {
  const leads = leadsIn(root, files);
  const edges: Edge[] = [];
  let busy = 0;
  for (const [file, list] of imports) {
    for (const i of list) {
      const to = leads(file, i.specifier);
      edges.push({ from: file, line: i.line, specifier: i.specifier, ...(to !== undefined ? { to } : {}), ...(i.type ? { type: true as const } : {}) });
    }
    if (++busy % 100 === 0) await new Promise((ok) => setImmediate(ok));
  }
  return edges;
}
/** Where an import of a file leads: a project file, or undefined (a package, or out of the project). `files`: as for `edgesOf`. */
export function leadsIn(root: string, files?: ReadonlySet<string>): (from: string, specifier: string) => string | undefined {
  const real = realpathSync(root);
  const resolveImport = createResolver();
  return (from, specifier) => {
    const r = resolveImport(join(real, from), specifier);
    if (r.kind === "external") return undefined;
    const to = relative(real, r.path).split("\\").join("/");
    const then = (r.kind === "missing" && files && fileThen(files, to)) || to;
    return then.startsWith("..") ? undefined : then;
  };
}
const fileThen = (files: ReadonlySet<string>, at: string) => {
  const bare = at.replace(/\.[cm]?jsx?$/, "");
  const ends = [".ts", ".tsx", ".js", ".jsx", ".mts", ".cts", ".mjs", ".cjs", ".vue", ".svelte"];
  return [at, ...ends.map((e) => bare + e), ...ends.map((e) => `${at}/index${e}`)].find((f) => files.has(f));
};

interface Project {
  files: readonly string[];
  fileSet: ReadonlySet<string>;
  dirs: ReadonlySet<string>;
  edges: readonly Edge[];
  /** Packages a package.json lists, or that some file imports. */
  packages: ReadonlySet<string>;
}

const packageOfSpecifier = (s: string) => (s.startsWith("@") ? s.split("/").slice(0, 2).join("/") : s.split("/")[0]!);
const clean = (p: string) => p.replace(/^\.\//, "").replace(/\/+$/, "");
const globRe = (p: string) => new RegExp(`^${p.split(/(\*\*\/|\*\*|\*)/).map((x) => (x === "**/" ? "(?:.*/)?" : x === "**" ? ".*" : x === "*" ? "[^/]*" : x.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))).join("")}(?:/.*)?$`);

/** `dir` and the folders above it, up to the project's root: where a written path may start from. */
function basesOf(dir: string): string[] {
  const out = [dir];
  for (let d = dir; d; ) out.push((d = d.includes("/") ? d.slice(0, d.lastIndexOf("/")) : ""));
  return out;
}
const under = (dir: string, path: string) => (dir ? `${dir}/${path}` : path);

/**
 * A path as written in a contract as a file test: from the contract's folder, else from the nearest
 * folder above where it leads somewhere (`src/ui` in a package of a monorepo is that package's).
 */
function pathMatcher(p: Project, dir: string, written: string): ((file: string) => boolean) | undefined {
  const w = clean(written);
  for (const base of basesOf(dir).map((b) => under(b, w))) {
    if (w.includes("*")) {
      const re = globRe(base);
      if (p.files.some((f) => re.test(f))) return (f) => re.test(f);
      continue;
    }
    if (p.fileSet.has(base)) return (f) => f === base;
    if (p.dirs.has(base)) return (f) => inDir(base, f);
    // an import's way of writing it: no extension
    const file = p.files.find((f) => f.startsWith(`${base}.`) && SOURCE_EXT.test(f) && f.slice(0, f.lastIndexOf(".")) === base);
    if (file) return (f) => f === file;
  }
  return undefined;
}

/** What an import must lead to: a path of the project, else a package. A string: why it can't be checked. */
function targetMatcher(p: Project, dir: string, written: string): ((e: Edge) => boolean) | string {
  const path = pathMatcher(p, dir, written);
  if (path) return (e) => e.to !== undefined && path(e.to);
  const w = clean(written);
  if (w.includes("*")) {
    const re = globRe(w);
    if (w.startsWith("@") || p.edges.some((e) => e.to === undefined && re.test(e.specifier))) return (e) => re.test(e.specifier);
    return `Nothing in the project matches “${written}”`;
  }
  const known = p.packages.has(packageOfSpecifier(w)) || w.startsWith("node:");
  if (!known) {
    if (w.includes("/") && !/^@[^/]+\/[^/]+$/.test(w)) return `“${written}” isn't a file, folder or package of this project`;
    const folder = [...p.dirs].find((d) => d.endsWith(`/${w}`));
    if (folder) return `“${written}” isn't a package. If you mean the folder, write ${folder}`;
  }
  return (e) => e.specifier === w || e.specifier.startsWith(`${w}/`);
}

type CheckResult = { seen: number; violations: Violation[] } | { unchecked: string };

function runCheck(p: Project, dir: string, check: ImportCheck): CheckResult {
  const files: ((f: string) => boolean)[] = [];
  if (check.kind !== "never")
    for (const f of check.files) {
      const m = pathMatcher(p, dir, f);
      if (!m) return { unchecked: `There is no ${f} in ${dir || "the project"}` };
      files.push(m);
    }
  const targets: ((e: Edge) => boolean)[] = [];
  if (check.kind !== "outside")
    for (const t of check.targets) {
      const m = targetMatcher(p, dir, t);
      if (typeof m === "string") return { unchecked: m };
      targets.push(m);
    }
  const allowed = (f: string) => files.some((m) => m(f));
  const hits = (e: Edge) => targets.some((m) => m(e));
  let looked: Edge[];
  let bad: Edge[];
  if (check.kind === "never") {
    looked = p.edges.filter((e) => inDir(dir, e.from));
    bad = looked.filter(hits);
  } else if (check.kind === "only") {
    const pkg = basesOf(dir).find((d) => p.fileSet.has(under(d, "package.json"))) ?? "";
    looked = p.edges.filter((e) => inDir(pkg, e.from) && hits(e));
    bad = looked.filter((e) => !allowed(e.from));
  } else {
    if (!dir) return { unchecked: "Nothing is outside the whole project" };
    looked = p.edges.filter((e) => e.to !== undefined && inDir(dir, e.to) && !inDir(dir, e.from));
    bad = looked.filter((e) => !allowed(e.to!));
  }
  return { seen: looked.length, violations: bad.map((e) => ({ from: e.from, line: e.line, to: e.to ?? e.specifier })) };
}

/** The folder a contract file is for: what holds its `.contracts` (undefined: not a contract file). */
function placeOf(file: string): { dir: string; rest: string } | undefined {
  const m = /^(?:(.+)\/)?\.contracts\/(.+)$/.exec(file);
  return m ? { dir: m[1] ?? "", rest: m[2]! } : undefined;
}

const read = (root: string, file: string) => {
  try {
    const abs = join(root, file);
    return relPathOk(root, file) && statSync(abs).size <= MAX_FILE ? readFileSync(abs, "utf8") : undefined;
  } catch {
    return undefined;
  }
};

/** Packages the project's package.json files list. */
function declaredPackages(root: string, files: readonly string[]): Set<string> {
  const out = new Set<string>();
  for (const f of files) {
    if (f !== "package.json" && !f.endsWith("/package.json")) continue;
    try {
      const j = JSON.parse(read(root, f) ?? "{}") as Record<string, Record<string, string> | undefined>;
      for (const k of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]) for (const name of Object.keys(j[k] ?? {})) out.add(name);
    } catch {
      /* not JSON */
    }
  }
  return out;
}

/** The folder a contract is for; undefined for any other file. */
export const contractDir = (file: string): string | undefined => (isContract(file) ? placeOf(file)!.dir : undefined);

/** Everything the project's contracts say, checked against the files on disk. */
export const contractsInfo = async (root: string, env?: Record<string, string | undefined>): Promise<ContractsInfo> => (await contractsCheck(root, env)).info;

/** A contract itself (not a concept or a skill beside it). */
export const isContract = (file: string) => {
  const place = placeOf(file);
  return !!place && file.endsWith(".md") && !place.rest.includes("/");
};

/**
 * The same, with what a turn's check compares; `held`: these contracts instead of the ones on disk. `then`: the
 * project at another moment (its files, and the imports to look at; with `held`), and `tests: false`: not linked to tests.
 */
export async function contractsCheck(root: string, env?: Record<string, string | undefined>, held?: ContractTexts, then: { files?: readonly string[]; imports?: ReadonlyMap<string, readonly Import[]>; tests?: false } = {}): Promise<ContractsCheck> {
  const onDisk = then.files ?? (await projectFiles(root));
  const texts: ContractTexts = {};
  for (const f of onDisk) {
    const t = isContract(f) ? read(root, f) : undefined;
    if (t !== undefined) texts[f] = t;
  }
  const files = held ? [...onDisk.filter((f) => !isContract(f)), ...Object.keys(held)] : onDisk;
  const problems: ContractProblem[] = [];
  const folders = new Map<string, ContractFolder & { raw: { file: string; title: string; intro?: string; lines: ContractLine[] }[] }>();
  for (const file of files) {
    const place = placeOf(file);
    if (!place || !file.endsWith(".md")) continue;
    const text = isContract(file) ? (held ?? texts)[file] : read(root, file);
    if (text === undefined) continue;
    let folder = folders.get(place.dir);
    if (!folder) folders.set(place.dir, (folder = { dir: place.dir, files: [], raw: [], concepts: [], skills: [], exempt: [] }));
    const parts = place.rest.split("/");
    const title = /^#\s+(.+)$/m.exec(text)?.[1]?.trim();
    const note = (name: string): ContractNote => ({ name, file });
    if (parts[0] === "concepts") folder.concepts.push(note(title ?? parts.at(-1)!.replace(/\.md$/, "")));
    else if (parts[0] === "skills") {
      // one skill is a file, or a folder with SKILL.md (its other files are its own business)
      if (parts.length === 2) folder.skills.push(note(parts[1]!.replace(/\.md$/, "")));
      else if (parts.length === 3 && parts[2] === "SKILL.md") folder.skills.push(note(parts[1]!));
    } else if (parts.length === 1) {
      const c = parseContract(text, parts[0]!.replace(/\.md$/, ""));
      folder.raw.push({ file, title: c.title, ...(c.intro ? { intro: c.intro } : {}), lines: c.lines });
      folder.exempt.push(...c.exempt.map((e) => ({ ...e, file })));
      problems.push(...c.problems.map((p) => ({ ...p, file })));
    }
  }
  const info: ContractsInfo = { root, folders: [], problems, changedAt: {}, scanned: 0 };
  if (!folders.size) return { info, texts, stamp: "", testsAt: {} };

  const sorted = [...folders.values()].sort((a, b) => a.dir.localeCompare(b.dir));
  const all = sorted.flatMap((f) => f.raw.flatMap((c) => c.lines.map((l) => ({ folder: f, file: c.file, line: l }))));
  // one ID, one line: a test or an exemption couldn't tell two apart
  const seen = new Map<string, { file: string; line: ContractLine }>();
  for (const x of all) {
    const first = seen.get(x.line.id);
    if (first) problems.push({ file: x.file, line: x.line.line, message: `${x.line.id} is already used in ${first.file}, line ${first.line.line}` });
    else seen.set(x.line.id, x);
  }
  // an exemption: a rule from a folder above, not locked, with a reason
  for (const f of sorted)
    f.exempt = f.exempt.filter((e) => {
      const rule = all.find((x) => x.line.id === e.id && x.line.section === "rules" && x.folder.dir !== f.dir && inDir(x.folder.dir, f.dir));
      const why = !rule ? `${e.id} isn't a rule from a folder above` : rule.line.locked ? `${e.id} is locked in ${rule.file}, so this exemption doesn't count` : !e.reason ? `The exemption from ${e.id} needs a reason` : undefined;
      if (why) problems.push({ file: e.file, line: e.line, message: why });
      return !why;
    });

  const [{ imports, mtimes }, tests] = await Promise.all([then.imports ? { imports: then.imports, mtimes: new Map<string, number>() } : readImports(root, files), then.tests === false ? undefined : testsInfo(root, env)]);
  const edges = await edgesOf(root, imports, then.files && new Set(files));
  const dirs = new Set<string>();
  for (const f of files) for (let i = f.lastIndexOf("/"); i > 0; i = f.lastIndexOf("/", i - 1)) dirs.add(f.slice(0, i));
  // rules are about the app's code: a test may reach into what it tests
  const code = edges.filter((e) => !isTestFile(e.from));
  const packages = declaredPackages(root, files);
  for (const e of code) if (e.to === undefined) packages.add(packageOfSpecifier(e.specifier));
  const project: Project = { files, fileSet: new Set(files), dirs, edges: code, packages };
  const linked = tests ? testsById(tests.info) : new Map<string, LinkedTest[]>();

  const checked = (f: ContractFolder, file: string, line: ContractLine): CheckedLine => {
    const out: CheckedLine = { ...line, tests: linked.get(line.id) ?? [] };
    if (!line.checks?.length) return out;
    const bases = basesOf(f.dir);
    const isKnown = (k: { from: string; to: string }, v: Violation) => bases.some((b) => under(b, k.from) === v.from) && (k.to === v.to || bases.some((b) => under(b, k.to) === v.to));
    const free = sorted.filter((x) => x.dir !== f.dir && inDir(f.dir, x.dir) && x.exempt.some((e) => e.id === line.id)).map((x) => x.dir);
    let count = 0;
    const violations: Violation[] = [];
    for (const c of line.checks) {
      const r = runCheck(project, f.dir, c);
      if ("unchecked" in r) {
        out.unchecked = r.unchecked;
        problems.push({ file, line: line.line, message: `${line.id}: ${r.unchecked}` });
        continue;
      }
      count += r.seen;
      for (const v of r.violations) {
        if (free.some((d) => inDir(d, v.from))) continue;
        const known = line.known?.some((k) => isKnown(k, v));
        violations.push(known ? { ...v, known } : v);
      }
    }
    for (const k of line.known ?? []) if (!out.unchecked && !violations.some((v) => isKnown(k, v))) problems.push({ file, line: line.line, message: `${line.id}: ${k.from} no longer imports ${k.to}. Remove its “known:” line` });
    out.imports = { seen: count, violations };
    return out;
  };
  info.folders = sorted.map(({ raw, ...f }) => ({ ...f, files: raw.map((c) => ({ ...c, lines: c.lines.map((l) => checked(f, c.file, l)) })) }));
  info.scanned = imports.size;

  // the newest change behind each linked test: itself, or any project file it reaches
  const testsAt: Record<string, number> = {};
  const next = new Map<string, string[]>();
  for (const e of edges) if (e.to !== undefined) next.set(e.from, [...(next.get(e.from) ?? []), e.to]);
  for (const file of new Set(info.folders.flatMap((f) => f.files.flatMap((c) => c.lines.flatMap((l) => l.tests.map((t) => t.file)))))) {
    const reached = new Set([file]);
    let newest = 0;
    for (const f of reached) {
      newest = Math.max(newest, mtimes.get(f) ?? 0);
      for (const to of next.get(f) ?? []) reached.add(to);
    }
    info.changedAt[file] = newest;
    testsAt[file] = mtimes.get(file) ?? 0;
  }
  problems.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
  const stamp = createHash("sha1").update([...mtimes].sort(([a], [b]) => (a < b ? -1 : 1)).map(([f, t]) => `${f}\0${t}`).join("\n")).digest("hex");
  return { info, texts, stamp, testsAt };
}

// ── writing ─────────────────────────────────────────────────────────────────────────────────────

const fail = (status: number, error: string): Answer => ({ status, body: { error } });

/** Writes a rule's new violations under it, as `known: from -> to`. */
async function recordKnown(root: string, file: unknown, id: unknown, env: ContractsContext["env"]): Promise<Answer> {
  if (typeof file !== "string" || typeof id !== "string") return fail(400, "file and id are required");
  const info = await contractsInfo(root, env);
  const line = info.folders.flatMap((f) => f.files).find((f) => f.file === file)?.lines.find((l) => l.id === id);
  if (!line) return fail(400, `No ${id} in ${file}`);
  const add = [...new Set((line.imports?.violations ?? []).filter((v) => !v.known).map((v) => `${v.from} -> ${v.to}`))];
  if (!add.length) return { status: 200, body: info };
  const abs = join(root, file);
  const text = readFileSync(abs, "utf8");
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(/\r?\n/);
  // written while the check ran: the place may have moved
  if (!lines[line.line - 1]?.includes(id)) return fail(409, "The contract changed meanwhile. Try again");
  lines.splice(line.endLine, 0, ...add.map((k) => `  known: ${k}`));
  byHand(abs);
  writeFileSync(abs, lines.join(eol));
  return { status: 200, body: await contractsInfo(root, env) };
}

/** A folder's first contract: the sections, empty, and an example in a comment. */
export function starterContract(dir: string, project: string): string {
  const name = (dir.split("/").pop() || project).replace(/[-_.]+/g, " ").trim() || "project";
  const id = name.replace(/[^a-zA-Z]/g, "").slice(0, 3).toUpperCase() || "APP";
  return `# ${name[0]!.toUpperCase()}${name.slice(1)}

What this part of the app does, in a sentence or two.

<!--
Each line starts with an ID. A test proves it when the test's name starts with the same ID.

  ${id}-1 the order is confirmed

  ## Scenario ${id}-2 The customer clicks Pay twice
  Given an order with 250 PLN left to pay
  When the customer pays twice
  Then the customer is charged once

A rule can check imports by itself:

  ${id}-R1 other folders use only the service
    outside uses only: service.ts
  ${id}-R2 no UI code here
    never imports: src/ui, react
  ${id}-R3 one file talks to the provider
    only client.ts imports: some-package
-->

## Requires

## Ensures

## Always

## Assumes

## Rules
`;
}

function create(root: string, dir: unknown): Answer {
  if (typeof dir !== "string") return fail(400, "dir is required");
  if (dir && !relPathOk(root, dir)) return fail(400, "Not a folder of this project");
  const abs = join(root, dir);
  if (!existsSync(abs) || !statSync(abs).isDirectory()) return fail(400, "Not a folder of this project");
  if (dir.split("/").includes(CONTRACTS_DIR)) return fail(400, "A contract's own folder can't have one");
  const folder = dir ? `${dir}/${CONTRACTS_DIR}` : CONTRACTS_DIR;
  // a link out of the project under that name
  if (existsSync(join(root, folder)) && !relPathOk(root, folder)) return fail(400, "Not a folder of this project");
  mkdirSync(join(root, folder), { recursive: true });
  const file = `${folder}/contract.md`;
  byHand(join(root, file));
  try {
    writeFileSync(join(root, file), starterContract(dir, root.split("/").pop() ?? ""), { flag: "wx" });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
  }
  return { status: 200, body: { file } };
}

export interface NewRule {
  dir: string;
  kind: ImportCheck["kind"];
  text: string;
  /** What is imported ("never", "only"). */
  targets?: string;
  /** Who may import it ("only"), or what others may use ("outside"). */
  files?: string;
}
/** Writes an import rule you made into the folder's contract (a new one when it has none). Nothing is written when the rule can't be checked. */
async function addRule(root: string, r: Record<string, unknown>, env: ContractsContext["env"]): Promise<Answer> {
  const { dir, kind } = r;
  // oxlint-disable-next-line no-control-regex -- deliberately matching control characters
  const line = (v: unknown, max: number) => (typeof v === "string" && v.length <= max && !/[\0-\x1f\x7f]|<!--/.test(v) ? v.trim() : "");
  if (typeof dir !== "string" || (dir && !relPathOk(root, dir)) || !existsSync(join(root, dir)) || !statSync(join(root, dir)).isDirectory() || dir.split("/").includes(CONTRACTS_DIR)) return fail(400, "Not a folder of this project");
  const [text, targets, files] = [line(r.text, 200), line(r.targets, 400), line(r.files, 400)];
  if (!text) return fail(400, "Say in a few words what the rule protects");
  if (kind !== "outside" && !targets) return fail(400, "Say what must not be imported: folders, files or packages");
  if (kind !== "never" && !files) return fail(400, "Say which files");
  const setting = kind === "never" ? `never imports: ${targets}` : kind === "only" ? `only ${files} imports: ${targets}` : kind === "outside" ? `outside uses only: ${files}` : undefined;
  if (!setting) return fail(400, "kind: never, only or outside");
  const { info, texts } = await contractsCheck(root, env, undefined, { tests: false });
  const ids = info.folders.flatMap((f) => f.files.flatMap((c) => c.lines.map((l) => l.id)));
  const own = info.folders.find((f) => f.dir === dir)?.files ?? [];
  const prefix = own.flatMap((c) => c.lines).map((l) => /^(.+)-[A-Z]?\d+$/.exec(l.id)?.[1]).find(Boolean) ?? ((dir.split("/").pop() || root.split("/").pop() || "").replace(/[^a-zA-Z]/g, "").slice(0, 3).toUpperCase() || "APP");
  const id = `${prefix}-R${Math.max(0, ...ids.flatMap((x) => (x.startsWith(`${prefix}-R`) ? [Number(x.slice(prefix.length + 2)) || 0] : []))) + 1}`;
  const folder = dir ? `${dir}/${CONTRACTS_DIR}` : CONTRACTS_DIR;
  if (existsSync(join(root, folder)) && !relPathOk(root, folder)) return fail(400, "Not a folder of this project");
  const at = own.find((c) => /^## Rules\s*$/m.test(texts[c.file]!)) ?? own[0];
  const file = at?.file ?? `${folder}/contract.md`;
  const name = (dir.split("/").pop() || root.split("/").pop() || "Project").replace(/[-_.]+/g, " ").trim();
  const was = at ? texts[file]! : `# ${name[0]?.toUpperCase() ?? ""}${name.slice(1)}\n`;
  const eol = was.includes("\r\n") ? "\r\n" : "\n";
  const lines = was.replace(/\s+$/, "").split(/\r?\n/);
  let i = lines.findLastIndex((l) => /^## Rules\s*$/.test(l));
  if (i < 0) i = lines.push("", "## Rules") - 1;
  let end = lines.findIndex((l, j) => j > i && /^#{1,6}\s/.test(l));
  if (end < 0) end = lines.length;
  while (end > i + 1 && !lines[end - 1]!.trim()) end--;
  lines.splice(end, 0, `${id} ${text}`, `  ${setting}`);
  const next = `${lines.join(eol)}${eol}`;
  const after = (await contractsCheck(root, env, { ...texts, [file]: next }, { tests: false })).info;
  const made = after.folders.flatMap((f) => f.files).find((c) => c.file === file)?.lines.find((l) => l.id === id);
  if (!made?.checks?.length || made.unchecked) return fail(400, made?.unchecked ?? "The contract doesn't read this as a rule");
  const abs = join(root, file);
  // written while the check ran
  if ((read(root, file) ?? undefined) !== (at ? was : undefined)) return fail(409, "The contract changed meanwhile. Try again");
  byHand(abs);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, next);
  return { status: 200, body: { file, id } };
}

/** A contract file inside the project (it may be gone: then the nearest folder that is there decides). */
export function contractPath(root: string, file: unknown): file is string {
  if (typeof file !== "string" || !isContract(file) || /^[/\\]|^[a-zA-Z]:|\0/.test(file) || file.split(/[\\/]/).includes("..")) return false;
  let at = file;
  while (at !== "." && !existsSync(join(root, at))) at = dirname(at);
  return at === "." || relPathOk(root, at);
}
const areTexts = (root: string, v: unknown): v is ContractTexts => !!v && typeof v === "object" && !Array.isArray(v) && Object.entries(v).every(([f, t]) => typeof t === "string" && contractPath(root, f));

/** Puts a contract file back as it was before an AI's turn, when nobody changed it since. */
function restore(root: string, file: unknown, text: unknown, now: unknown): Answer {
  if (!contractPath(root, file)) return fail(400, "Not a contract of this project");
  if ((typeof text !== "string" && text !== null) || (typeof now !== "string" && now !== null)) return fail(400, "text and now are required");
  if ((read(root, file) ?? null) !== now) return fail(409, `${file} changed since then, so it was left as it is`);
  const abs = join(root, file);
  byHand(abs);
  if (text === null) {
    if (existsSync(abs)) unlinkSync(abs);
  } else {
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, text);
  }
  return { status: 200, body: {} };
}

// ── the API ─────────────────────────────────────────────────────────────────────────────────────

/** 404 · 405 · 415, before a body is read (both servers call it first, as for /api/tests). */
export function contractsGate(sub: string, method: string | undefined, contentType: string): Answer | undefined {
  if (sub === "" || sub === "/") return method !== "GET" ? fail(405, "GET only") : undefined;
  if (sub === "/draft" && method === "GET") return undefined;
  if (!["/known", "/create", "/rule", "/check", "/restore", "/draft", "/draft/stop", "/draft/save", "/draft/forget"].includes(sub)) return fail(404, "not found");
  if (method !== "POST") return fail(405, "POST only");
  if (!contentType.startsWith("application/json")) return fail(415, "Content-Type must be application/json");
  return undefined;
}

export async function contractsRequest(sub: string, method: string | undefined, params: URLSearchParams, contentType: string, body: unknown, ctx: ContractsContext): Promise<Answer> {
  const gate = contractsGate(sub, method, contentType);
  if (gate) return gate;
  const b = method === "POST" ? (body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : undefined) : { path: params.get("path") };
  if (!b) return fail(400, "Invalid JSON body");
  if (typeof b.path !== "string" || !b.path) return fail(400, "path is required");
  const root = resolve(b.path);
  if (!ctx.knownRoot(root)) return fail(403, "Not a project open in the app");
  if (sub.startsWith("/draft")) return (await import("./contractsDraft.ts")).draftRequest(sub, method, root, b, { env: ctx.env });
  if (sub === "/known") return recordKnown(root, b.file, b.id, ctx.env);
  if (sub === "/create") return create(root, b.dir);
  if (sub === "/rule") return addRule(root, b, ctx.env);
  if (sub === "/restore") return restore(root, b.file, b.text, b.now);
  if (sub === "/check") {
    if (b.texts !== undefined && !areTexts(root, b.texts)) return fail(400, "texts: contract files of this project with their text");
    return { status: 200, body: await contractsCheck(root, ctx.env, b.texts) };
  }
  return { status: 200, body: await contractsInfo(root, ctx.env) };
}

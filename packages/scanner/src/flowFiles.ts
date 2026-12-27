import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { ARCHITECTURE_KINDS, FILE_EVENT_KINDS, flowFilesProblem, type FlowFileEventKind, type FlowFileFound, type FlowFileHit, type FlowFileRule, type FlowFiles, type FlowFilesPreview, type FlowMeasure, RULE_KINDS } from "@pervidere/schema";
import { CONTRACTS_DIR, type ContractTexts } from "@pervidere/schema/contracts";
import { isTestFile } from "@pervidere/schema/tests";
import { parseSync } from "oxc-parser";
import { type Answer, projectRoot } from "./agentLibrary.ts";
import { cycleNow, cyclesIn, forbiddenImports, importCounts, isPackageJson, loosenedRules, type Moment, newCycles, newPackages, packagesOf } from "./architecture.ts";
import { projectFiles } from "./codeNav.ts";
import { contractsCheck, type Edge, edgesOf, type Import, importsOf, isContract, leadsIn, readImports } from "./contracts.ts";
import { wroteSince } from "./handWrites.ts";
import { type Api, apiChanges, apisOf } from "./publicApi.ts";
import { SOURCE_EXT } from "./resolve.ts";

/*
 * A flow's events about files: a new folder, a new or changed file, a file that got too big. They speak of an
 * assistant's work, once it has finished (`takeMark` as a turn starts, `turnHits` at its end), or of what a
 * commit or a push holds (`rangeHits`). A change made by hand never counts: nothing here watches the disk.
 * A limit is told when a file crosses it, not while it stays over.
 */

const HIT_FILES = 50;
const FILE_MAX = 1_000_000;
const CODE = /\.(tsx?|jsx?|mjs|cjs|mts|cts|vue|svelte)$/;

/** A file event's settings, or what's wrong with them (agentLoops.ts reads a flow's file with it). */
export function parseFlowFiles(on: FlowFileEventKind, v: unknown): FlowFiles | string {
  const f = (v && typeof v === "object" && !Array.isArray(v) ? v : {}) as Partial<FlowFiles>;
  const bad = flowFilesProblem(on, f);
  if (bad) return bad;
  return { where: f.where!, after: f.after!, ...(on === "folderAdded" && f.uncovered === true ? { uncovered: true as const } : {}), ...(on === "fileOver" ? { measure: f.measure!, limit: f.limit! } : {}), ...(RULE_KINDS.includes(on) && f.rules ? { rules: [...f.rules] } : {}), ...(on === "importCycle" && f.folders === true ? { folders: true as const } : {}), ...(on === "packageAdded" && f.dev === true ? { dev: true as const } : {}) };
}
/** The rules of a request; an error when one can't be read. */
export function parseRules(v: unknown): FlowFileRule[] | string {
  if (!Array.isArray(v) || v.length > 60) return "fileRules: up to 60";
  const out: FlowFileRule[] = [];
  for (const r of v as (Record<string, unknown> | null)[]) {
    const on = r?.on as FlowFileEventKind;
    if (!FILE_EVENT_KINDS.includes(on)) return `on: ${FILE_EVENT_KINDS.join(", ")}`;
    const f = parseFlowFiles(on, r);
    if (typeof f === "string") return f;
    out.push({ on, ...f });
  }
  return out;
}

/** `src/features/*`, `src/**` + `/*.ts` as a test of a path. For files, a plain path (`src/lib`) is that file or all that is in that folder. */
export function placeRe(where: string, folders = false): RegExp {
  const parts = where.split("/");
  const text = parts.map((p, i) => {
    const last = i === parts.length - 1;
    if (p === "**") return last ? ".+" : "(?:[^/]+/)*";
    const one = p.split("*").map((x) => x.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join("[^/]*");
    return last ? one : `${one}/`;
  });
  return new RegExp(`^${text.join("")}${folders || where.includes("*") ? "" : "(?:/.+)?"}$`);
}

// ── counting ────────────────────────────────────────────────────────────────────────────────────

export interface Measured {
  lines: number;
  functions: number;
  methods: { n: number; name?: string };
  functionLines: { n: number; name?: string };
}
type Node = { type?: string; start?: number; end?: number; [k: string]: unknown };
const isNode = (v: unknown): v is Node => !!v && typeof v === "object" && typeof (v as Node).type === "string";
const FUNCTION = new Set(["FunctionExpression", "ArrowFunctionExpression"]);
const nameOf = (v: unknown): string | undefined => {
  if (!isNode(v)) return undefined;
  if (typeof v.name === "string") return v.name;
  return typeof v.value === "string" ? v.value : undefined;
};
const linesOf = (text: string) => (text ? text.split("\n").length - (text.endsWith("\n") ? 1 : 0) : 0);

/** The scripts of a .vue or .svelte file; any other file whole. */
const scriptsOf = (file: string, text: string): string[] => (/\.(vue|svelte)$/.test(file) ? Array.from(text.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi), (m) => m[1]!) : [text]);

/**
 * What is in a file. Functions are the ones with a name: declared, put in a variable or a property, and a
 * class's methods; one written in place as an argument is part of the function around it.
 */
export function measureText(file: string, text: string): Measured {
  const out: Measured = { lines: linesOf(text), functions: 0, methods: { n: 0 }, functionLines: { n: 0 } };
  if (!CODE.test(file) || text.length > FILE_MAX) return out;
  for (const code of scriptsOf(file, text)) {
    let program: unknown;
    try {
      const lang = /\.jsx?$|\.[mc]js$/.test(file) ? "jsx" : /\.tsx$/.test(file) ? "tsx" : "ts";
      program = parseSync(file.replace(/\.(vue|svelte)$/, ".ts"), code, { lang }).program;
    } catch {
      continue;
    }
    const found = (n: Node, name: string | undefined) => {
      out.functions++;
      const len = code.slice(n.start ?? 0, n.end ?? 0).split("\n").length;
      if (len > out.functionLines.n) out.functionLines = { n: len, ...(name ? { name } : {}) };
    };
    const walk = (n: Node, className?: string) => {
      if (n.type === "FunctionDeclaration" && n.body) found(n, nameOf(n.id));
      else if (n.type === "VariableDeclarator" && isNode(n.init) && FUNCTION.has(n.init.type!)) found(n, nameOf(n.id));
      else if (n.type === "Property" && isNode(n.value) && FUNCTION.has(n.value.type!)) found(n, nameOf(n.key));
      else if ((n.type === "MethodDefinition" || n.type === "PropertyDefinition") && isNode(n.value) && FUNCTION.has(n.value.type!) && n.value.body) found(n, [className, nameOf(n.key)].filter(Boolean).join("."));
      let inside = className;
      if (n.type === "ClassDeclaration" || n.type === "ClassExpression") {
        inside = nameOf(n.id);
        const body = isNode(n.body) && Array.isArray(n.body.body) ? (n.body.body as Node[]) : [];
        const methods = body.filter((m) => (m.type === "MethodDefinition" || m.type === "PropertyDefinition") && isNode(m.value) && FUNCTION.has(m.value.type!) && m.value.body).length;
        if (methods > out.methods.n) out.methods = { n: methods, ...(inside ? { name: inside } : {}) };
      }
      for (const [k, v] of Object.entries(n)) {
        if (k === "type") continue;
        if (Array.isArray(v)) for (const x of v) {
          if (isNode(x)) walk(x, inside);
        }
        else if (isNode(v)) walk(v, inside);
      }
    };
    if (isNode(program)) walk(program);
  }
  return out;
}
/** Counted over the whole project, not in one file's text. */
const isGraphMeasure = (r: FlowFiles): boolean => r.measure === "imports" || r.measure === "importedBy";
const textMeasure = (r: FlowFiles) => r.measure as Exclude<FlowMeasure, "imports" | "importedBy">;
/** Whether a rule needs every import of the project. */
const needsGraph = (r: FlowFileRule): boolean => r.on === "importCycle" || (r.on === "fileOver" && isGraphMeasure(r));
/** Whether a rule is looked for in what the project was as a whole (`Moment`). */
const isWhole = (r: FlowFileRule): boolean => ARCHITECTURE_KINDS.includes(r.on) || needsGraph(r);
const valueOf = (m: Measured, what: Exclude<FlowMeasure, "imports" | "importedBy">): { n: number; name?: string } => (what === "lines" || what === "functions" ? { n: m[what] } : m[what]);

/** Files measured, by their stamp: a file that hasn't changed isn't parsed again. */
const measured: Map<string, { stamp: string; m: Measured }> = ((globalThis as { __pvMeasured?: Map<string, { stamp: string; m: Measured }> }).__pvMeasured ??= new Map());
const MEASURED_MAX = 20_000;
const stampOf = (abs: string): string | undefined => {
  try {
    const s = statSync(abs);
    return s.isFile() ? `${s.mtimeMs}-${s.size}` : undefined;
  } catch {
    return undefined;
  }
};
function measureFile(root: string, file: string): Measured | undefined {
  const abs = join(root, file);
  const stamp = stampOf(abs);
  if (!stamp) return undefined;
  const known = measured.get(abs);
  if (known?.stamp === stamp) return known.m;
  try {
    if (statSync(abs).size > FILE_MAX) return undefined;
    const m = measureText(file, readFileSync(abs, "utf8"));
    if (measured.size >= MEASURED_MAX) measured.delete(measured.keys().next().value!);
    measured.set(abs, { stamp, m });
    return m;
  } catch {
    return undefined;
  }
}

// ── comparing ───────────────────────────────────────────────────────────────────────────────────

/** The project as it was: which files, and how big those a limit is about were. */
export interface FileMark {
  files: Map<string, string>;
  sizes: Map<string, Measured>;
  /** When it was taken, and HEAD's last move then. */
  at: number;
  head: string;
  /** For the rules about the architecture. */
  then?: Moment;
}
const run = promisify(execFile);
/** HEAD's moves, newest first: `sha date what`. */
const headMoves = (root: string) => run("git", ["log", "-g", "--no-show-signature", "--date=unix", "--max-count=40", "--format=%H %gd %gs", "HEAD", "--"], { cwd: root }).then((r) => r.stdout.split("\n").filter(Boolean), (): string[] => []);
export async function takeMark(root: string, rules: readonly FlowFileRule[]): Promise<FileMark> {
  const at = Date.now();
  const head = (await headMoves(root))[0] ?? "";
  const files = new Map<string, string>();
  for (const f of await projectFiles(root)) {
    const stamp = stampOf(join(root, f));
    if (stamp) files.set(f, stamp);
  }
  const sizes = new Map<string, Measured>();
  const limits = rules.filter((r) => r.on === "fileOver" && !isGraphMeasure(r)).map((r) => placeRe(r.where));
  let n = 0;
  if (limits.length)
    for (const f of files.keys()) {
      if (!limits.some((re) => re.test(f))) continue;
      const m = measureFile(root, f);
      if (m) sizes.set(f, m);
      // a big project's first look gives other requests their turn
      if (++n % 100 === 0) await new Promise((ok) => setImmediate(ok));
    }
  const about = rules.filter(isWhole);
  if (!about.length) return { files, sizes, at, head };
  const all = [...files.keys()];
  const imports = about.some((r) => r.on === "importForbidden" || needsGraph(r)) ? (await readImports(root, all)).imports : new Map<string, readonly Import[]>();
  return { files, sizes, at, head, then: { files: all, texts: contractTexts(root, all), imports, packages: packageTexts(root, all), apis: await apisNow(root, all, rules) } };
}

const textOf = (root: string, file: string): string | undefined => {
  try {
    const abs = join(root, file);
    return statSync(abs).size <= FILE_MAX ? readFileSync(abs, "utf8") : undefined;
  } catch {
    return undefined;
  }
};
const textsOf = (root: string, files: readonly string[], which: (f: string) => boolean): Record<string, string> => Object.fromEntries(files.filter(which).flatMap((f) => [[f, textOf(root, f)] as const].filter((x): x is [string, string] => x[1] !== undefined)));
const contractTexts = (root: string, files: readonly string[]): ContractTexts => textsOf(root, files, isContract);
const packageTexts = (root: string, files: readonly string[]) => textsOf(root, files, isPackageJson);

/** The app's own source files: what a public API is read from. */
const isApiSource = (f: string) => SOURCE_EXT.test(f) && !/\.d\.[cm]?ts$/.test(f) && !isTestFile(f);
/** The files the rules about the public API are about. */
const apiFiles = (rules: readonly FlowFileRule[], files: readonly string[]) => {
  const places = rules.filter((r) => r.on === "apiChanged").map((r) => placeRe(r.where));
  return places.length ? files.filter((f) => isApiSource(f) && places.some((re) => re.test(f))) : [];
};
const apisNow = (root: string, files: readonly string[], rules: readonly FlowFileRule[]): Promise<Map<string, Api>> => {
  const wanted = apiFiles(rules, files);
  if (!wanted.length) return Promise.resolve(new Map());
  return apisOf(wanted, { read: async (fs) => new Map(Object.entries(textsOf(root, fs, () => true))), resolve: leadsIn(root) }, isApiSource);
};

/** What a second look at a turn's findings compares with (`stillThere`): the contracts and the APIs before it, for the last few turns. */
interface Base {
  texts: ContractTexts;
  apis: ReadonlyMap<string, Api>;
}
const bases: Map<string, Base> = ((globalThis as { __pvFlowBases?: Map<string, Base> }).__pvFlowBases ??= new Map());
function keepBase(before: Moment): string {
  const id = randomUUID();
  bases.set(id, { texts: before.texts, apis: before.apis ?? new Map() });
  while (bases.size > 30) bases.delete(bases.keys().next().value!);
  return id;
}
/**
 * The rules about the project as a whole, before and after a change to `mine`. The moments' imports hold every
 * file when a rule needs the whole graph (`needsGraph`), else only the changed ones. `gone`: files the change took away.
 */
async function wholeHits(root: string, rules: readonly FlowFileRule[], before: Moment, now: Moment, mine: ReadonlySet<string>, gone: readonly string[]): Promise<FlowFileHit[]> {
  const wants = (on: FlowFileEventKind) => rules.some((r) => r.on === on);
  const found: Partial<Record<FlowFileEventKind, FlowFileFound[]>> = {
    importForbidden: wants("importForbidden") ? await forbiddenImports(root, before, now, mine) : [],
    ruleLoosened: wants("ruleLoosened") ? loosenedRules(before.texts, now.texts) : [],
    apiChanged: wants("apiChanged") ? apiChanges(before.apis ?? new Map(), now.apis ?? new Map(), new Set([...mine, ...gone])) : [],
  };
  let is: Edge[] = [];
  let was: Edge[] = [];
  if (rules.some(needsGraph)) {
    is = await edgesOf(root, now.imports, new Set(now.files));
    // a file nobody touched imports what it did
    const touched = new Map([...before.imports].filter(([f]) => mine.has(f) || !now.imports.has(f)));
    was = [...is.filter((e) => !mine.has(e.from) && before.imports.has(e.from)), ...(await edgesOf(root, touched, new Set(before.files)))];
  }
  const of = (rule: FlowFileRule, re: RegExp): FlowFileFound[] => {
    if (rule.on === "importCycle") return newCycles(was, is, mine, !!rule.folders);
    if (rule.on === "packageAdded") return newPackages(before.packages, now.packages, mine, !!rule.dev);
    if (rule.on !== "fileOver") return found[rule.on] ?? [];
    if (!isGraphMeasure(rule)) return [];
    const [a, b] = [was, is].map((e) => importCounts(e, rule.measure === "importedBy")) as [Map<string, number>, Map<string, number>];
    const old = new Set(before.files);
    return [...b].filter(([f, n]) => n > rule.limit! && (a.get(f) ?? 0) <= rule.limit! && re.test(f)).map(([file, n]) => ({ file, ...(old.has(file) ? { before: a.get(file) ?? 0 } : {}), now: n })).sort((x, y) => (x.file < y.file ? -1 : 1));
  };
  let base: string | undefined;
  return rules.flatMap((rule): FlowFileHit[] => {
    const re = placeRe(rule.where);
    const files = of(rule, re).filter((f) => re.test(f.file) && (!rule.rules || !f.rule || rule.rules.includes(f.rule))).slice(0, HIT_FILES);
    return files.length ? [{ rule, files, ...(rule.on === "ruleLoosened" || rule.on === "apiChanged" ? { base: (base ??= keepBase(before)) } : {}) }] : [];
  });
}
/** What of a turn's findings is still so: the assistant may have put it right since, asked by the chat's own check. */
export async function stillThere(root: string, hits: readonly FlowFileHit[]): Promise<FlowFileHit[]> {
  const out: FlowFileHit[] = [];
  let whole: Promise<Edge[]> | undefined;
  const graph = () => (whole ??= projectFiles(root).then((f) => readImports(root, f)).then(({ imports }) => edgesOf(root, imports)));
  for (const h of hits) {
    let files = h.files;
    if (h.rule.on === "importForbidden") {
      const { imports } = await readImports(root, [...new Set(files.map((f) => f.file))], false);
      const edges = await edgesOf(root, imports);
      files = files.flatMap((f) => {
        const e = edges.find((x) => x.from === f.file && (x.to ?? x.specifier) === f.to);
        return e ? [{ ...f, line: e.line }] : [];
      });
    } else if (h.rule.on === "ruleLoosened") {
      const base = h.base ? bases.get(h.base) : undefined;
      const now = base && loosenedRules(base.texts, contractTexts(root, await projectFiles(root)));
      if (now) files = files.flatMap((f) => now.find((x) => x.rule === f.rule && x.file === f.file) ?? []);
    } else if (h.rule.on === "apiChanged") {
      const base = h.base ? bases.get(h.base) : undefined;
      if (base) {
        const names = new Set(files.map((f) => f.file));
        const now = apiChanges(new Map([...base.apis].filter(([f]) => names.has(f))), await apisNow(root, [...names].filter((f) => existsSync(join(root, f))), [h.rule]), new Set([...base.apis.values()].flatMap((a) => [...a.files])));
        files = files.flatMap((f) => now.find((x) => x.file === f.file && x.to === f.to) ?? []);
      }
    } else if (h.rule.on === "importCycle") {
      const edges = await graph();
      files = files.flatMap((f) => {
        const cycle = f.to && cycleNow(edges, f.file, f.to, !!h.rule.folders);
        return cycle ? [{ ...f, cycle }] : [];
      });
    } else if (h.rule.on === "packageAdded") {
      files = files.filter((f) => f.to && packagesOf(textOf(root, f.file), !!h.rule.dev).has(f.to));
    } else if (h.rule.on === "fileOver" && isGraphMeasure(h.rule)) {
      const counts = importCounts(await graph(), h.rule.measure === "importedBy");
      files = files.flatMap((f) => ((counts.get(f.file) ?? 0) > h.rule.limit! ? [{ ...f, now: counts.get(f.file)! }] : []));
    } else if (h.rule.on === "fileOver") {
      files = files.flatMap((f) => {
        const m = measureFile(root, f.file);
        const v = m && valueOf(m, textMeasure(h.rule));
        return v && v.n > h.rule.limit! ? [{ ...f, now: v.n }] : [];
      });
    } else files = files.filter((f) => existsSync(join(root, f.file)) && !(h.rule.uncovered && hasContract(root, f.file)));
    if (files.length) out.push({ ...h, files });
  }
  return out;
}

interface Compared {
  added: readonly string[];
  changed: readonly string[];
  /** Whether anything was under a folder before. */
  had: (dir: string) => boolean;
  /** Whether a folder has a contract now. */
  covered: (dir: string) => boolean;
  before: (file: string) => Measured | undefined;
  now: (file: string) => Measured | undefined;
}
/** What each rule finds in a set of changes. */
function hitsOf(rules: readonly FlowFileRule[], c: Compared): FlowFileHit[] {
  const out: FlowFileHit[] = [];
  for (const rule of rules) {
    const re = placeRe(rule.where, rule.on === "folderAdded");
    let files: FlowFileHit["files"] = [];
    if (rule.on === "folderAdded") {
      const dirs = new Set<string>();
      for (const f of c.added) for (let i = f.lastIndexOf("/"); i > 0; i = f.lastIndexOf("/", i - 1)) dirs.add(f.slice(0, i));
      files = [...dirs].filter((d) => re.test(d) && !d.split("/").includes(CONTRACTS_DIR) && !c.had(d) && !(rule.uncovered && c.covered(d))).map((file) => ({ file }));
      // a folder in a new folder isn't news of its own
      files = files.filter((d) => !files.some((p) => d.file.startsWith(`${p.file}/`)));
    } else if (rule.on === "fileAdded") files = c.added.filter((f) => re.test(f)).map((file) => ({ file }));
    else if (rule.on === "fileChanged") files = c.changed.filter((f) => re.test(f)).map((file) => ({ file }));
    else if (rule.on === "fileOver" && !isGraphMeasure(rule))
      for (const file of [...c.added, ...c.changed]) {
        if (!re.test(file)) continue;
        const now = c.now(file);
        if (!now) continue;
        const v = valueOf(now, textMeasure(rule));
        const old = c.before(file);
        const was = old && valueOf(old, textMeasure(rule)).n;
        if (v.n > rule.limit! && (was ?? 0) <= rule.limit!) files.push({ file, ...(was !== undefined ? { before: was } : {}), now: v.n, ...(v.name ? { name: v.name } : {}) });
      }
    if (files.length) out.push({ rule, files: files.sort((a, b) => (a.file < b.file ? -1 : 1)).slice(0, HIT_FILES) });
  }
  return out;
}
const hasContract = (root: string, dir: string) => {
  try {
    return readdirSync(join(root, dir, CONTRACTS_DIR)).some((f) => f.endsWith(".md"));
  } catch {
    return false;
  }
};

/**
 * What a turn did. `own`: the files its edit tools wrote. `ran`: it ran commands, which may have written
 * others: then every file that changed meanwhile counts, but those you saved in the app, and none when HEAD
 * moved to other commits meanwhile (a checkout, a pull): those files are nobody's new work.
 */
export async function turnHits(root: string, mark: FileMark, rules: readonly FlowFileRule[], t: { own: ReadonlySet<string>; ran: boolean }): Promise<FlowFileHit[]> {
  const added: string[] = [];
  const changed: string[] = [];
  let ran = t.ran;
  if (ran) {
    const moves = await headMoves(root);
    const i = mark.head ? moves.indexOf(mark.head) : moves.length;
    ran = i >= 0 && moves.slice(0, i).every((m) => /^\S+ \S+ commit(?: \([a-z-]+\))?: /.test(m) && !/^\S+ \S+ commit \((?:merge|cherry-pick)\)/.test(m));
  }
  const mine = (f: string) => t.own.has(f) || (ran && !wroteSince(join(root, f), mark.at));
  const here: string[] = [];
  for (const f of await projectFiles(root)) {
    const stamp = stampOf(join(root, f));
    if (!stamp) continue;
    here.push(f);
    if (!mine(f)) continue;
    const was = mark.files.get(f);
    if (was === undefined) added.push(f);
    else if (was !== stamp) changed.push(f);
  }
  const before = [...mark.files.keys()];
  const hits = hitsOf(rules, { added, changed, had: (d) => before.some((f) => f.startsWith(`${d}/`)), covered: (d) => hasContract(root, d), before: (f) => mark.sizes.get(f), now: (f) => measureFile(root, f) });
  if (!mark.then) return hits;
  const then = mark.then;
  const written = new Set([...added, ...changed]);
  const kept = new Set(here);
  const disk = contractTexts(root, here);
  // a contract you changed yourself meanwhile isn't its doing
  const texts = Object.fromEntries([...new Set([...Object.keys(then.texts), ...Object.keys(disk)])].flatMap((f) => [[f, mine(f) ? disk[f] : then.texts[f]] as const].filter((x): x is [string, string] => x[1] !== undefined)));
  const graph = rules.some(needsGraph);
  const imports = graph ? then.imports : new Map([...then.imports].filter(([f]) => written.has(f) || !kept.has(f)));
  const now = { files: here, texts, imports: (await readImports(root, graph ? here : [...written], graph)).imports, packages: packageTexts(root, here), apis: await apisNow(root, here, rules) };
  return [...hits, ...(await wholeHits(root, rules, { ...then, imports }, now, written, before.filter((f) => !kept.has(f) && mine(f))))];
}

/** Files as a commit has them, read by one git process; those that aren't in it, or are too big, are left out. */
export function filesAt(root: string, commit: string, files: readonly string[]): Promise<Map<string, string>> {
  const asked = files.filter((f) => !f.includes("\n"));
  if (!asked.length) return Promise.resolve(new Map());
  return new Promise((ok, no) => {
    const git = spawn("git", ["cat-file", "--batch"], { cwd: root, stdio: ["pipe", "pipe", "ignore"] });
    const parts: Buffer[] = [];
    git.stdout.on("data", (d: Buffer) => parts.push(d));
    git.on("error", no);
    git.stdin.on("error", () => {});
    git.on("close", () => {
      const all = Buffer.concat(parts);
      const out = new Map<string, string>();
      let at = 0;
      for (const f of asked) {
        const end = all.indexOf(10, at);
        if (end < 0) break;
        const m = / (\w+) (\d+)$/.exec(all.toString("utf8", at, end));
        at = end + 1;
        // "<name> missing"
        if (!m) continue;
        const size = Number(m[2]);
        if (m[1] === "blob" && size <= FILE_MAX) out.set(f, all.toString("utf8", at, at + size));
        at += size + 1;
      }
      ok(out);
    });
    git.stdin.end(asked.map((f) => `${commit}:./${f}\n`).join(""));
  });
}

const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const SHA = /^[0-9a-f]{40,64}$/;
/** What the commits from `from` (none: from the start) to `to` hold, for a project that may be a folder of its repository. */
export async function rangeHits(root: string, from: string | undefined, to: string, rules: readonly FlowFileRule[]): Promise<FlowFileHit[]> {
  const git = async (...args: string[]) => (await run("git", args, { cwd: root, maxBuffer: 64 * 1024 * 1024 })).stdout;
  const base = from ?? EMPTY_TREE;
  const out = (await git("diff", "--relative", "--no-renames", "--no-ext-diff", "--name-status", "-z", "--diff-filter=AMD", base, to, "--")).split("\0");
  const added: string[] = [];
  const changed: string[] = [];
  const gone: string[] = [];
  for (let i = 0; i + 1 < out.length; i += 2) (out[i] === "A" ? added : out[i] === "D" ? gone : changed).push(out[i + 1]!);
  const [before, after] = await Promise.all([base, to].map((c) => git("ls-tree", "-r", "-z", "--name-only", c).then((o) => o.split("\0").filter(Boolean))));
  const wanted = rules.filter((r) => r.on === "fileOver" && !isGraphMeasure(r)).map((r) => placeRe(r.where));
  const sizes = new Map<string, Measured>();
  const sized = [...added, ...changed].filter((x) => wanted.some((re) => re.test(x))).slice(0, 2000);
  const wasThere = new Set(changed);
  for (const [c, files] of [[to, sized], [base, sized.filter((f) => wasThere.has(f))]] as const) for (const [f, text] of await filesAt(root, c, files)) sizes.set(`${c}:${f}`, measureText(f, text));
  const hits = hitsOf(rules, { added, changed, had: (d) => before!.some((f) => f.startsWith(`${d}/`)), covered: (d) => after!.some((f) => f.startsWith(`${d}/${CONTRACTS_DIR}/`) && f.endsWith(".md")), before: (f) => sizes.get(`${base}:${f}`), now: (f) => sizes.get(`${to}:${f}`) });
  if (!rules.some(isWhole)) return hits;
  /** `same`: imports of files known to be as they were then. */
  const at = async (c: string, files: string[], sources: readonly string[], same: ReadonlyMap<string, readonly Import[]> = new Map()): Promise<Moment> => {
    const code = sources.filter((x) => SOURCE_EXT.test(x) && !/\.d\.[cm]?ts$/.test(x)).slice(0, 10_000);
    const read = await filesAt(root, c, [...new Set([...files.filter((f) => isContract(f) || isPackageJson(f)), ...code])]);
    const some = (which: (f: string) => boolean) => Object.fromEntries([...read].filter(([f]) => which(f)));
    const [texts, packages] = [some(isContract), some(isPackageJson)];
    const imports = new Map(same);
    for (const f of code) {
      const t = read.get(f);
      if (t !== undefined) imports.set(f, importsOf(f, t));
      else imports.delete(f);
    }
    const wanted = apiFiles(rules, files);
    const apis = wanted.length ? await apisOf(wanted, { read: (fs) => filesAt(root, c, fs), resolve: leadsIn(root, new Set(files)) }, isApiSource) : new Map<string, Api>();
    return { files, texts, imports, packages, apis };
  };
  const mine = [...added, ...changed];
  let same: Map<string, readonly Import[]> | undefined;
  let other: string[] = [];
  if (rules.some(needsGraph)) {
    // the whole graph: from the disk where it is as the commit has it, the rest from git
    const moved = new Set((await git("diff", "--relative", "--no-renames", "--no-ext-diff", "--name-only", "-z", to, "--")).split("\0"));
    other = after!.filter((f) => moved.has(f));
    same = new Map((await readImports(root, after!.filter((f) => !moved.has(f)), false)).imports);
  }
  const now = await at(to, after!, [...new Set([...mine, ...other])], same);
  const kept = new Set(before!);
  const then = await at(base, before!, [...changed, ...gone], same && new Map([...now.imports].filter(([f]) => kept.has(f) && !changed.includes(f))));
  return [...hits, ...(await wholeHits(root, rules, then, now, new Set(mine), gone))];
}

/** What a rule's place holds now (the flow editor shows it as you type). */
export async function previewRule(root: string, rule: FlowFileRule): Promise<FlowFilesPreview> {
  const re = placeRe(rule.where, rule.on === "folderAdded");
  const files = (await projectFiles(root)).filter((f) => existsSync(join(root, f)));
  if (rule.on === "folderAdded") {
    const dirs = new Set<string>();
    for (const f of files) for (let i = f.lastIndexOf("/"); i > 0; i = f.lastIndexOf("/", i - 1)) dirs.add(f.slice(0, i));
    const all = [...dirs].filter((d) => re.test(d) && !d.split("/").includes(CONTRACTS_DIR)).sort();
    return { total: all.length, files: all.slice(0, 5) };
  }
  const all = files.filter((f) => re.test(f)).sort();
  if (rule.on === "packageAdded") {
    const packages = all.filter(isPackageJson).map((file) => ({ file, count: packagesOf(textOf(root, file), !!rule.dev).size }));
    return { total: packages.length, files: packages.slice(0, 5).map((p) => p.file), packages: packages.slice(0, 50) };
  }
  if (rule.on === "apiChanged") {
    const exports = [...(await apisNow(root, files, [rule]))].map(([file, a]) => ({ file, count: a.names.size }));
    return { total: exports.length, files: exports.slice(0, 5).map((e) => e.file), exports: exports.slice(0, 50) };
  }
  if (needsGraph(rule)) {
    const edges = await edgesOf(root, (await readImports(root, files)).imports);
    if (rule.on === "importCycle") return { total: all.length, files: all.slice(0, 5), cycles: cyclesIn(edges, !!rule.folders).filter((c) => c.some((x) => re.test(x) || (rule.folders && re.test(`${x}/x`)))).slice(0, 50) };
    const over = [...importCounts(edges, rule.measure === "importedBy")].filter(([f, n]) => n > rule.limit! && re.test(f)).map(([file, now]) => ({ file, now }));
    return { total: all.length, files: all.slice(0, 5), over: over.sort((a, b) => b.now - a.now).slice(0, 100) };
  }
  if (RULE_KINDS.includes(rule.on)) {
    const { info } = await contractsCheck(root, undefined, undefined, { tests: false });
    const lines = info.folders.flatMap((d) => d.files.flatMap((c) => c.lines.filter((l) => l.checks?.length).map((l) => ({ id: l.id, text: l.text, file: c.file, broken: (l.imports?.violations ?? []).filter((v) => !v.known && re.test(v.from)).length, ...(l.unchecked ? { unchecked: l.unchecked } : {}) }))));
    return { total: all.length, files: all.slice(0, 5), rules: lines.slice(0, 200) };
  }
  if (rule.on !== "fileOver") return { total: all.length, files: all.slice(0, 5) };
  const over: NonNullable<FlowFilesPreview["over"]> = [];
  let n = 0;
  for (const file of all) {
    const m = measureFile(root, file);
    const v = m && valueOf(m, textMeasure(rule));
    if (v && v.n > rule.limit!) over.push({ file, now: v.n, ...(v.name ? { name: v.name } : {}) });
    if (++n % 100 === 0) await new Promise((ok) => setImmediate(ok));
  }
  return { total: all.length, files: all.slice(0, 5), over: over.sort((a, b) => b.now - a.now).slice(0, 100) };
}

export const FLOW_FILES_BODY_MAX = 512 * 1024;
const fail = (status: number, error: string): Answer => ({ status, body: { error } });
/** POST /api/agent/flow-files/preview {path, rule} → FlowFilesPreview; /range {path, from?, to, rules} → { hits }; /still {path, hits} → { hits }: those that are still so. */
export async function flowFilesRequest(sub: string, method: string | undefined, contentType: string, body: unknown, ctx: { knownRoot?: (root: string) => boolean } = {}): Promise<Answer> {
  if (sub !== "/preview" && sub !== "/range" && sub !== "/still") return fail(404, "not found");
  if (method !== "POST") return fail(405, "POST only");
  if (!contentType.startsWith("application/json")) return fail(415, "Content-Type must be application/json");
  const b = (body && typeof body === "object" && !Array.isArray(body) ? body : {}) as Record<string, unknown>;
  if (typeof b.path !== "string" || !b.path) return fail(400, "path is required");
  const root = projectRoot(resolve(b.path));
  if (typeof root !== "string") return root;
  if (ctx.knownRoot && !ctx.knownRoot(root)) return fail(403, "Not a project open in the app");
  if (sub === "/still") {
    const hits = Array.isArray(b.hits) ? (b.hits as (FlowFileHit | null)[]) : [];
    const rules = parseRules(hits.map((h) => h?.rule));
    if (typeof rules === "string") return fail(400, rules);
    const inside = (f: unknown) => typeof f === "string" && !f.split(/[\\/]/).includes("..") && !/^[/\\]|\0/.test(f);
    if (!hits.every((h) => Array.isArray(h!.files) && h!.files.length <= 500 && h!.files.every((f) => inside(f?.file)))) return fail(400, "hits: what a turn found");
    return { status: 200, body: { hits: await stillThere(root, hits as FlowFileHit[]) } };
  }
  const rules = parseRules(sub === "/preview" ? [b.rule] : b.rules);
  if (typeof rules === "string") return fail(400, rules);
  if (sub === "/preview") return { status: 200, body: await previewRule(root, rules[0]!) };
  if (typeof b.to !== "string" || !SHA.test(b.to) || (b.from !== undefined && (typeof b.from !== "string" || !SHA.test(b.from)))) return fail(400, "from and to must be commits");
  if (b.onto !== undefined && (typeof b.onto !== "string" || !/^[\w][\w./-]{0,200}$/.test(b.onto))) return fail(400, "onto must be a branch");
  try {
    // a branch's first push: from where it left the other one
    const from = b.onto ? (await run("git", ["merge-base", "--end-of-options", `refs/remotes/${b.onto as string}`, b.to], { cwd: root })).stdout.trim() : (b.from as string | undefined);
    return { status: 200, body: { hits: await rangeHits(root, from, b.to, rules) } };
  } catch (e) {
    return fail(400, (e as Error).message.split("\n")[0]!);
  }
}

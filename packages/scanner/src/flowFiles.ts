import { execFile } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { FILE_EVENT_KINDS, flowFilesProblem, type FlowFileEventKind, type FlowFileHit, type FlowFileRule, type FlowFiles, type FlowFilesPreview, type FlowMeasure } from "@pervidere/schema";
import { CONTRACTS_DIR } from "@pervidere/schema/contracts";
import { parseSync } from "oxc-parser";
import { type Answer, projectRoot } from "./agentLibrary.ts";
import { projectFiles } from "./codeNav.ts";
import { wroteSince } from "./handWrites.ts";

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
  return { where: f.where!, after: f.after!, ...(on === "folderAdded" && f.uncovered === true ? { uncovered: true as const } : {}), ...(on === "fileOver" ? { measure: f.measure!, limit: f.limit! } : {}) };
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
const valueOf = (m: Measured, what: FlowMeasure): { n: number; name?: string } => (what === "lines" || what === "functions" ? { n: m[what] } : m[what]);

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
  const limits = rules.filter((r) => r.on === "fileOver").map((r) => placeRe(r.where));
  let n = 0;
  if (limits.length)
    for (const f of files.keys()) {
      if (!limits.some((re) => re.test(f))) continue;
      const m = measureFile(root, f);
      if (m) sizes.set(f, m);
      // a big project's first look gives other requests their turn
      if (++n % 100 === 0) await new Promise((ok) => setImmediate(ok));
    }
  return { files, sizes, at, head };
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
    else
      for (const file of [...c.added, ...c.changed]) {
        if (!re.test(file)) continue;
        const now = c.now(file);
        if (!now) continue;
        const v = valueOf(now, rule.measure!);
        const old = c.before(file);
        const was = old && valueOf(old, rule.measure!).n;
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
  for (const f of await projectFiles(root)) {
    if (!mine(f)) continue;
    const stamp = stampOf(join(root, f));
    if (!stamp) continue;
    const was = mark.files.get(f);
    if (was === undefined) added.push(f);
    else if (was !== stamp) changed.push(f);
  }
  const before = [...mark.files.keys()];
  return hitsOf(rules, { added, changed, had: (d) => before.some((f) => f.startsWith(`${d}/`)), covered: (d) => hasContract(root, d), before: (f) => mark.sizes.get(f), now: (f) => measureFile(root, f) });
}

const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const SHA = /^[0-9a-f]{40,64}$/;
/** What the commits from `from` (none: from the start) to `to` hold, for a project that may be a folder of its repository. */
export async function rangeHits(root: string, from: string | undefined, to: string, rules: readonly FlowFileRule[]): Promise<FlowFileHit[]> {
  const git = async (...args: string[]) => (await run("git", args, { cwd: root, maxBuffer: 64 * 1024 * 1024 })).stdout;
  const base = from ?? EMPTY_TREE;
  const out = (await git("diff", "--relative", "--no-renames", "--no-ext-diff", "--name-status", "-z", "--diff-filter=AM", base, to, "--")).split("\0");
  const added: string[] = [];
  const changed: string[] = [];
  for (let i = 0; i + 1 < out.length; i += 2) (out[i] === "A" ? added : changed).push(out[i + 1]!);
  const [before, after] = await Promise.all([base, to].map((c) => git("ls-tree", "-r", "-z", "--name-only", c).then((o) => o.split("\0").filter(Boolean))));
  const wanted = rules.filter((r) => r.on === "fileOver").map((r) => placeRe(r.where));
  const sizes = new Map<string, Measured>();
  const read = async (c: string, f: string) => {
    const text = await git("show", `${c}:./${f}`).catch(() => undefined);
    if (text !== undefined) sizes.set(`${c}:${f}`, measureText(f, text));
  };
  for (const f of [...added, ...changed].filter((x) => wanted.some((re) => re.test(x))).slice(0, 300)) {
    await read(to, f);
    if (changed.includes(f)) await read(base, f);
  }
  return hitsOf(rules, { added, changed, had: (d) => before!.some((f) => f.startsWith(`${d}/`)), covered: (d) => after!.some((f) => f.startsWith(`${d}/${CONTRACTS_DIR}/`) && f.endsWith(".md")), before: (f) => sizes.get(`${base}:${f}`), now: (f) => sizes.get(`${to}:${f}`) });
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
  if (rule.on !== "fileOver") return { total: all.length, files: all.slice(0, 5) };
  const over: NonNullable<FlowFilesPreview["over"]> = [];
  let n = 0;
  for (const file of all) {
    const m = measureFile(root, file);
    const v = m && valueOf(m, rule.measure!);
    if (v && v.n > rule.limit!) over.push({ file, now: v.n, ...(v.name ? { name: v.name } : {}) });
    if (++n % 100 === 0) await new Promise((ok) => setImmediate(ok));
  }
  return { total: all.length, files: all.slice(0, 5), over: over.sort((a, b) => b.now - a.now).slice(0, 100) };
}

export const FLOW_FILES_BODY_MAX = 64 * 1024;
const fail = (status: number, error: string): Answer => ({ status, body: { error } });
/** POST /api/agent/flow-files/preview {path, rule} → FlowFilesPreview; /range {path, from?, to, rules} → { hits }. */
export async function flowFilesRequest(sub: string, method: string | undefined, contentType: string, body: unknown, ctx: { knownRoot?: (root: string) => boolean } = {}): Promise<Answer> {
  if (sub !== "/preview" && sub !== "/range") return fail(404, "not found");
  if (method !== "POST") return fail(405, "POST only");
  if (!contentType.startsWith("application/json")) return fail(415, "Content-Type must be application/json");
  const b = (body && typeof body === "object" && !Array.isArray(body) ? body : {}) as Record<string, unknown>;
  if (typeof b.path !== "string" || !b.path) return fail(400, "path is required");
  const root = projectRoot(resolve(b.path));
  if (typeof root !== "string") return root;
  if (ctx.knownRoot && !ctx.knownRoot(root)) return fail(403, "Not a project open in the app");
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

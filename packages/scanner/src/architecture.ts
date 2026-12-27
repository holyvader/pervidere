import { type ContractLine, type ContractTexts, inDir, parseContract } from "@pervidere/schema/contracts";
import { isTestFile } from "@pervidere/schema/tests";
import type { Api } from "./publicApi.ts";
import { contractDir, contractsCheck, type Edge, type Import } from "./contracts.ts";

/*
 * What a change did to the project's import rules (the contracts' `never imports:` and the like), for a
 * flow's events (flowFiles.ts): imports it brought that a rule forbids, by the rules as they were before
 * it, rules it loosened, imports that now go in a circle, and packages it added. Only what is new: a rule already broken, or already loose, isn't told.
 */

/** A project at one moment: its files, its contracts, and the imports of the files that matter. */
export interface Moment {
  files: readonly string[];
  texts: ContractTexts;
  imports: ReadonlyMap<string, readonly Import[]>;
  /** The package.json files' text. */
  packages: Readonly<Record<string, string>>;
  /** What the files a rule is about offer to others. */
  apis?: ReadonlyMap<string, Api>;
}
export interface ForbiddenImport {
  file: string;
  line: number;
  to: string;
  rule: string;
  text: string;
  /** The contract the rule is in. */
  source: string;
}

async function violations(root: string, m: Moment, texts: ContractTexts): Promise<ForbiddenImport[]> {
  const { info } = await contractsCheck(root, undefined, texts, { files: m.files, imports: m.imports, tests: false });
  return info.folders.flatMap((f) => f.files.flatMap((c) => c.lines.flatMap((l) => (l.imports?.violations ?? []).filter((v) => !v.known).map((v) => ({ file: v.from, line: v.line, to: v.to, rule: l.id, text: l.text, source: c.file })))));
}
/** Imports in `mine` that a rule from before forbids, and that weren't there; one that only moved with its file isn't new. */
export async function forbiddenImports(root: string, before: Moment, now: Moment, mine: ReadonlySet<string>): Promise<ForbiddenImport[]> {
  if (!Object.keys(before.texts).length) return [];
  const old = await violations(root, before, before.texts);
  const here = new Set(now.files);
  const had = new Set(old.map((v) => `${v.rule}\n${v.file}\n${v.to}`));
  const left = new Set(old.filter((v) => !here.has(v.file)).map((v) => `${v.rule}\n${v.to}`));
  const seen = new Set<string>();
  return (await violations(root, now, before.texts)).filter((v) => {
    const key = `${v.rule}\n${v.file}\n${v.to}`;
    if (!mine.has(v.file) || had.has(key) || seen.has(key) || (!before.imports.has(v.file) && left.has(`${v.rule}\n${v.to}`))) return false;
    return seen.add(key);
  });
}

export interface LoosenedRule {
  /** The contract it is, or was, in; for an exemption the one that has it. */
  file: string;
  rule: string;
  text: string;
  /** What it lets through now. */
  note: string;
}
interface Rule {
  file: string;
  dir: string;
  line: ContractLine;
}
function rulesIn(texts: ContractTexts): { rules: Map<string, Rule>; exempt: { id: string; file: string; dir: string }[] } {
  const rules = new Map<string, Rule>();
  const exempt: { id: string; file: string; dir: string }[] = [];
  for (const file of Object.keys(texts).sort()) {
    const dir = contractDir(file);
    if (dir === undefined) continue;
    const c = parseContract(texts[file]!);
    for (const line of c.lines) if (line.checks?.length && !rules.has(line.id)) rules.set(line.id, { file, dir, line });
    for (const e of c.exempt) exempt.push({ id: e.id, file, dir });
  }
  return { rules, exempt };
}
const clean = (p: string) => p.replace(/^\.\//, "").replace(/\/+$/, "");
/** Whether one of these covers `p`: itself, or a folder it is in. */
const covers = (of: readonly string[], p: string) => of.some((x) => clean(x) === clean(p) || clean(p).startsWith(`${clean(x)}/`));

function weaker(a: Rule, b: Rule | undefined): string[] {
  if (!b) return ["the rule is gone"];
  const out: string[] = [];
  const [was, is] = [a.line.checks!, b.line.checks!];
  const never = is.flatMap((c) => (c.kind === "never" ? c.targets : []));
  const lost = was.flatMap((c) => (c.kind === "never" ? c.targets.filter((t) => !covers(never, t)) : []));
  if (lost.length) out.push(`no longer forbids ${lost.join(", ")}`);
  for (const c of was)
    if (c.kind === "only")
      for (const t of c.targets) {
        const same = is.filter((x) => x.kind === "only" && covers(x.targets, t)) as Extract<(typeof is)[number], { kind: "only" }>[];
        const more = same.flatMap((x) => x.files.filter((f) => !covers(c.files, f)));
        if (!same.length) out.push(`any file may import ${t} now`);
        else if (more.length) out.push(`${more.join(", ")} may import ${t} now`);
      }
  const outside = (cs: typeof was) => cs.flatMap((c) => (c.kind === "outside" ? c.files : []));
  if (outside(was).length) {
    const more = outside(is).filter((f) => !covers(outside(was), f));
    if (!outside(is).length) out.push("other folders may use any file now");
    else if (more.length) out.push(`other folders may use ${more.join(", ")} now`);
  }
  if (!inDir(b.dir, a.dir)) out.push(`it is about ${b.dir} now, not ${a.dir || "the whole project"}`);
  const known = (b.line.known ?? []).filter((k) => !a.line.known?.some((x) => x.from === k.from && x.to === k.to));
  if (known.length) out.push(`accepts ${known.map((k) => `${k.from} -> ${k.to}`).join(", ")} as known`);
  if (a.line.locked && !b.line.locked) out.push("folders below may exempt themselves now");
  return out;
}
/** The import rules that let more through than before. */
export function loosenedRules(before: ContractTexts, now: ContractTexts): LoosenedRule[] {
  const a = rulesIn(before);
  const b = rulesIn(now);
  const out = [...a.rules].flatMap(([id, r]): LoosenedRule[] => {
    const next = b.rules.get(id);
    const why = weaker(r, next);
    return why.length ? [{ file: next?.file ?? r.file, rule: id, text: r.line.text, note: why.join("; ") }] : [];
  });
  for (const e of b.exempt) {
    const r = a.rules.get(e.id);
    if (r && !a.exempt.some((x) => x.id === e.id && x.dir === e.dir)) out.push({ file: e.file, rule: e.id, text: r.line.text, note: `${e.dir || "the whole project"} is exempt from it now` });
  }
  return out;
}

// ── circles ─────────────────────────────────────────────────────────────────────────────────────

export interface ImportCycle {
  /** The file whose import closed it, and where. */
  file: string;
  line: number;
  to: string;
  /** From the file (or folder) back to itself. */
  cycle: string[];
}
const folderOf = (f: string) => (f.includes("/") ? f.slice(0, f.lastIndexOf("/")) : "");
/** The graph circles are looked for in: the app's own code, without imports of types only (nothing of them is left when it runs). */
function circleGraph(edges: readonly Edge[], folders: boolean): { next: Map<string, Map<string, Edge>>; name: (f: string) => string } {
  const next = new Map<string, Map<string, Edge>>();
  const name = folders ? folderOf : (f: string) => f;
  for (const e of edges) {
    if (e.to === undefined || e.type || isTestFile(e.from) || isTestFile(e.to)) continue;
    const [a, b] = [name(e.from), name(e.to)];
    // a folder and one inside it are one place
    if (a === b || (folders && (inDir(a, b) || inDir(b, a)))) continue;
    let to = next.get(a);
    if (!to) next.set(a, (to = new Map()));
    if (!to.has(b)) to.set(b, e);
  }
  return { next, name };
}
/** The shortest way from `a` to `b`, both named; undefined when there is none. */
function way(next: ReadonlyMap<string, ReadonlyMap<string, Edge>>, a: string, b: string): string[] | undefined {
  const from = new Map<string, string | undefined>([[a, undefined]]);
  for (const at of from.keys()) {
    if (at === b) {
      const out: string[] = [];
      for (let x: string | undefined = b; x !== undefined; x = from.get(x)) out.unshift(x);
      return out;
    }
    for (const to of next.get(at)?.keys() ?? []) if (!from.has(to)) from.set(to, at);
  }
  return undefined;
}
/** Circles that imports of `mine` closed: the two ends didn't reach each other both ways before. */
export function newCycles(before: readonly Edge[], now: readonly Edge[], mine: ReadonlySet<string>, folders: boolean): ImportCycle[] {
  const was = circleGraph(before, folders);
  const is = circleGraph(now, folders);
  const out: ImportCycle[] = [];
  const seen = new Set<string>();
  const looked = new Set<string>();
  for (const e of now) {
    if (e.to === undefined || !mine.has(e.from)) continue;
    const [a, b] = [is.name(e.from), is.name(e.to)];
    if (!is.next.get(a)?.has(b) || looked.has(`${a}\n${b}`)) continue;
    // the import that is told is one of the change's, not an older one between the same folders
    if (e.type || isTestFile(e.from)) continue;
    looked.add(`${a}\n${b}`);
    const back = way(is.next, b, a);
    if (!back || (way(was.next, a, b) && way(was.next, b, a))) continue;
    const key = [...back].sort().join("\n");
    if (!seen.has(key)) seen.add(key), out.push({ file: e.from, line: e.line, to: e.to, cycle: [a, ...back] });
  }
  return out;
}
/** Whether an import still closes a circle, and that circle now. */
export function cycleNow(edges: readonly Edge[], file: string, to: string, folders: boolean): string[] | undefined {
  const { next, name } = circleGraph(edges, folders);
  if (!edges.some((e) => e.from === file && e.to === to && !e.type) || !next.get(name(file))?.has(name(to))) return undefined;
  const back = way(next, name(to), name(file));
  return back && [name(file), ...back];
}
/** The circles there are, each once (the shortest through some import of it), up to `max`. */
export function cyclesIn(edges: readonly Edge[], folders: boolean, max = 100): string[][] {
  const { next } = circleGraph(edges, folders);
  // only what is in a circle at all is walked: Tarjan's components, without recursion
  const part = components(next);
  const out = new Map<string, string[]>();
  for (const [a, tos] of next)
    for (const b of tos.keys()) {
      if (out.size >= max || part.get(a) !== part.get(b)) continue;
      const back = way(next, b, a);
      const key = back && [...back].sort().join("\n");
      if (!back || out.has(key!)) continue;
      // written from the first name on, so it reads the same each time
      const first = back.indexOf([...back].sort()[0]!);
      const round = [...back.slice(first), ...back.slice(0, first)];
      out.set(key!, [...round, round[0]!]);
    }
  return [...out.values()].sort((a, b) => a.length - b.length || (a[0]! < b[0]! ? -1 : 1));
}
function components(next: ReadonlyMap<string, ReadonlyMap<string, Edge>>): Map<string, number> {
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const part = new Map<string, number>();
  const stack: string[] = [];
  let n = 0;
  for (const root of next.keys()) {
    if (index.has(root)) continue;
    const work: { at: string; it: Iterator<string> }[] = [];
    const enter = (at: string) => {
      index.set(at, n);
      low.set(at, n++);
      stack.push(at);
      work.push({ at, it: (next.get(at) ?? new Map<string, Edge>()).keys() });
    };
    enter(root);
    while (work.length) {
      const { at, it } = work.at(-1)!;
      const to = it.next();
      if (!to.done) {
        if (!index.has(to.value)) enter(to.value);
        else if (!part.has(to.value)) low.set(at, Math.min(low.get(at)!, index.get(to.value)!));
        continue;
      }
      work.pop();
      const up = work.at(-1)?.at;
      if (up) low.set(up, Math.min(low.get(up)!, low.get(at)!));
      if (low.get(at) === index.get(at)) for (let x = stack.pop()!; ; x = stack.pop()!) {
        part.set(x, index.get(at)!);
        if (x === at) break;
      }
    }
  }
  return part;
}

/** How many of the project's files each file imports, or is imported by (types count: it is what depends on what). */
export function importCounts(edges: readonly Edge[], by: boolean): Map<string, number> {
  const sets = new Map<string, Set<string>>();
  for (const e of edges) {
    if (e.to === undefined || e.to === e.from || isTestFile(e.from)) continue;
    const [k, v] = by ? [e.to, e.from] : [e.from, e.to];
    let s = sets.get(k);
    if (!s) sets.set(k, (s = new Set()));
    s.add(v);
  }
  return new Map([...sets].map(([k, s]) => [k, s.size]));
}

// ── packages ────────────────────────────────────────────────────────────────────────────────────

const GROUPS = ["dependencies", "optionalDependencies", "peerDependencies", "devDependencies"] as const;
/** The packages a package.json lists, with their group and version; the project's own (`workspace:`, `file:`) aren't any. */
export function packagesOf(text: string | undefined, dev: boolean): Map<string, string> {
  const out = new Map<string, string>();
  try {
    const j = JSON.parse(text ?? "{}") as Record<string, unknown>;
    for (const g of GROUPS) {
      if (g === "devDependencies" && !dev) continue;
      const deps = j[g];
      if (!deps || typeof deps !== "object") continue;
      for (const [name, v] of Object.entries(deps)) if (typeof v === "string" && !/^(?:workspace|file|link|portal):/.test(v) && !out.has(name)) out.set(name, `${g === "dependencies" ? "" : `${g} `}${v}`);
    }
  } catch {
    /* not JSON (half written) */
  }
  return out;
}
export const isPackageJson = (f: string) => f === "package.json" || f.endsWith("/package.json");
export function newPackages(before: Readonly<Record<string, string>>, now: Readonly<Record<string, string>>, mine: ReadonlySet<string>, dev: boolean): { file: string; to: string; note: string }[] {
  return Object.keys(now).filter((f) => mine.has(f)).flatMap((file) => {
    const had = packagesOf(before[file], dev);
    return [...packagesOf(now[file], dev)].filter(([name]) => !had.has(name)).map(([to, note]) => ({ file, to, note }));
  });
}

import type { GraphNode, Snapshot } from "@pervidere/schema";
import type { CallRow } from "../graph/callTree.ts";
import type { StackNode } from "../graph/renderStack.ts";
import { elementRange, importedNames } from "./baseDelta.ts";
import { declarationsIn, type RemovedDeclaration } from "./changedElements.ts";
import { diffLines } from "./lineDiff.ts";

/*
 * A file's diff in its Call tree and Render tree (contract IDE-134): what each of its declarations
 * calls and renders, read from the file's text then and now by the same patterns, put beside the
 * tree's rows. New and changed ones mark their row; one that is gone gets a row where it was. What a
 * tree has no row for (a text, a style, a type) is counted, so the view can say it isn't there.
 * Pure: tested in test/treeDiff.test.ts.
 */

export type Sign = "+" | "-" | "~";

/** A call or an element as a text writes it. `inside`: the element around it (its place in the list). */
interface Written {
  /** As written: `useCart`, `api.get`, `Card.Header`. */
  name: string;
  /** With its arguments or props, a function's body as `{…}`. */
  text: string;
  line: number;
  inside?: number;
}

/** One place of a declaration's calls (or elements), then and now, in the order the two texts have them. */
interface Step {
  now?: Written;
  was?: Written;
  /** The step of the element around it, then. */
  inside?: Step;
}

/** What a tree's row says of the diff. */
export interface TreeMark {
  sign: Sign;
  /** As written now (`-`: as it was). */
  text: string;
  /** `~`: as it was. */
  was?: string;
  /** The line now to show in Code: its own, or where it was. */
  line: number;
}

/** A declaration of the file the diff touches. */
export interface DeclarationDiff {
  change: "added" | "changed";
  added: number;
  removed: number;
  /** Its first changed line now. */
  line: number;
  calls: Step[];
  tags: Step[];
}

export interface FileTreeDiff {
  file: string;
  hosts: Map<string, DeclarationDiff>;
  /** Declarations the file no longer has; `next`: the one of now that came after it. */
  gone: (RemovedDeclaration & { next?: string })[];
  /** Changed lines (imports and empty ones aside), each with the declarations it is in (ids; a gone one's name). */
  lines: string[][];
  /** The first changed line in no declaration, else the first of all. */
  first: number;
}

const HOSTS = new Set(["component", "hook", "function", "serverAction"]);
const NOT_CALLS = new Set(["if", "for", "while", "switch", "return", "function", "catch", "typeof", "await", "new", "super", "import"]);
const last = (name: string) => name.slice(name.lastIndexOf(".") + 1);
const squash = (s: string) => s.replace(/\s+/g, " ").trim();

/** Comments as spaces: every other character keeps its place. */
const withoutComments = (src: string) => src.replace(/\/\*[\s\S]*?\*\/|(?<![:\\"'`/])\/\/[^\n]*/g, (m) => m.replace(/[^\n]/g, " "));

/** The place after the bracket that closes the one at `from` (strings skipped). */
function closing(src: string, from: number): number {
  let depth = 0;
  let quote: string | undefined;
  for (let i = from; i < src.length; i++) {
    const c = src[i]!;
    if (quote) {
      if (c === "\\") i++;
      else if (c === quote || (c === "\n" && quote !== "`")) quote = undefined;
    } else if (c === '"' || c === "'" || c === "`") quote = c;
    else if (c === "(" || c === "{" || c === "[") depth++;
    else if ((c === ")" || c === "}" || c === "]") && --depth === 0) return i + 1;
  }
  return src.length;
}

/** Where an opening tag's `>` is, and whether it closes itself. */
function tagEnd(src: string, from: number): { end: number; alone: boolean } {
  for (let i = from; i < src.length; i++) {
    const c = src[i]!;
    if (c === "{") i = closing(src, i) - 1;
    else if (c === '"' || c === "'") {
      const to = src.indexOf(c, i + 1);
      if (to < 0) break;
      i = to;
    } else if (c === ">" && src[i - 1] !== "=") return { end: i + 1, alone: src[i - 1] === "/" };
  }
  return { end: src.length, alone: true };
}

/** A piece of code on one line, the bodies of the functions in it left out: what they do has rows of its own. */
function inline(src: string): string {
  let out = "";
  for (let i = 0; i < src.length; ) {
    const m = /=>\s*\{/y;
    m.lastIndex = i;
    const hit = m.exec(src);
    if (!hit) {
      out += src[i++];
      continue;
    }
    out += "=> {…}";
    i = closing(src, i + hit[0].length - 1);
  }
  return squash(out);
}

/** The line (1-based) of each offset asked for, in order. */
const lineAt = (src: string) => {
  let line = 1;
  let at = 0;
  return (offset: number) => {
    for (; at < offset; at++) if (src[at] === "\n") line++;
    return line;
  };
};

/** The calls a text writes: hooks, `fetch`, and what the file imports or declares at its top level. */
export function callsIn(text: string): Written[] {
  const src = withoutComments(text);
  const known = new Set([...importedNames(text), ...declarationsIn(text).top.map((d) => d.name), "fetch"]);
  const line = lineAt(src);
  const out: Written[] = [];
  for (const m of src.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*(?:\??\.[A-Za-z_$][\w$]*)*)\s*(?:<[^<>()]*>)?\(/g)) {
    const name = m[1]!.replace(/\?\./g, ".");
    const root = name.split(".")[0]!;
    if (NOT_CALLS.has(root) || (!known.has(root) && !/^use[A-Z]/.test(name))) continue;
    // (its own declaration isn't a call)
    if (/\bfunction\s*\*?\s*$/.test(src.slice(Math.max(0, m.index - 12), m.index))) continue;
    const open = m.index + m[0].length - 1;
    out.push({ name, text: inline(name + src.slice(open, closing(src, open))), line: line(m.index) });
  }
  return out;
}

/** The components a text renders, outer before inner (`<Card>` then the `<Row />` in it). HTML's own have no row in a tree. */
export function tagsIn(text: string): Written[] {
  const src = withoutComments(text);
  const line = lineAt(src);
  const out: Written[] = [];
  const open: { name: string; at: number }[] = [];
  for (const m of src.matchAll(/<\/([A-Za-z][\w.$]*)\s*>|(?<![\w$)\]])<([A-Za-z][\w.$]*)(?=[\s/>])/g)) {
    if (m[1]) {
      const k = open.map((o) => o.name).lastIndexOf(m[1]);
      if (k >= 0) open.length = k;
      continue;
    }
    const name = m[2]!;
    if (!/^[A-Z]|\./.test(name)) continue;
    const { end, alone } = tagEnd(src, m.index + 1);
    const inside = open.at(-1)?.at;
    out.push({ name, text: inline(src.slice(m.index, end)), line: line(m.index), ...(inside !== undefined ? { inside } : {}) });
    if (!alone) open.push({ name, at: out.length - 1 });
  }
  return out;
}

/** Most pairs compared for one declaration. */
const MAX_PAIRS = 1_000_000;

/** The two lists as one, in order: the longest run of the same names is what stayed. */
function steps(was: Written[], now: Written[]): Step[] {
  const n = was.length;
  const m = now.length;
  if (n * m > MAX_PAIRS) return [];
  const w = m + 1;
  const len = new Uint32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) len[i * w + j] = was[i]!.name === now[j]!.name ? len[(i + 1) * w + j + 1]! + 1 : Math.max(len[(i + 1) * w + j]!, len[i * w + j + 1]!);
  const out: Step[] = [];
  const ofWas = new Map<number, Step>();
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    const step: Step = i < n && j < m && was[i]!.name === now[j]!.name ? { was: was[i++], now: now[j++] } : j >= m || (i < n && len[(i + 1) * w + j]! >= len[i * w + j + 1]!) ? { was: was[i++] } : { now: now[j++] };
    if (step.was) {
      ofWas.set(i - 1, step);
      if (step.was.inside !== undefined) step.inside = ofWas.get(step.was.inside);
    }
    out.push(step);
  }
  return out;
}

const signOf = (s: Step): Sign | undefined => (!s.was ? "+" : !s.now ? "-" : s.was.text !== s.now.text ? "~" : undefined);
const markOf = (s: Step): TreeMark | undefined => {
  const sign = signOf(s);
  return sign && s.now && { sign, text: s.now.text, line: s.now.line, ...(sign === "~" ? { was: s.was!.text } : {}) };
};

/** What changed in a file, for its trees. `before`: its text then (undefined: the file is new). */
export function fileTreeDiff(snapshot: Snapshot, file: string, before: string | undefined, after: string): FileTreeDiff {
  const now = after.replace(/\r/g, "");
  const then = before?.replace(/\r/g, "");
  const nodes = Object.values(snapshot.nodes)
    .filter((n) => n.filePath === file && HOSTS.has(n.kind) && n.loc)
    .sort((a, b) => a.loc!.line - b.loc!.line);
  const range = (n: GraphNode) => ({ from: n.loc!.line, to: n.endLine ?? n.loc!.line });
  const old = new Map(nodes.map((n) => [n.id, then === undefined ? undefined : elementRange(then, n.name)]));
  const all = diffLines((then ?? "").split("\n"), now.split("\n"));
  const within = (l: number, r: { from: number; to: number } | undefined) => !!r && l >= r.from && l <= r.to;
  const written = { calls: { was: callsIn(then ?? ""), now: callsIn(now) }, tags: { was: tagsIn(then ?? ""), now: tagsIn(now) } };
  // a declaration's own: not what one declared inside it writes
  const own = (list: Written[], r: { from: number; to: number }, others: ({ from: number; to: number } | undefined)[]) => {
    const inner = others.filter((o) => o && o !== r && o.from >= r.from && o.to <= r.to && !(o.from === r.from && o.to === r.to));
    const at = new Map<number, number>();
    const out: Written[] = [];
    list.forEach((x, i) => {
      if (!within(x.line, r) || inner.some((o) => within(x.line, o))) return;
      at.set(i, out.length);
      const inside = x.inside === undefined ? undefined : at.get(x.inside);
      out.push({ name: x.name, text: x.text, line: x.line, ...(inside !== undefined ? { inside } : {}) });
    });
    return out;
  };
  const nowRanges = nodes.map(range);
  const oldRanges = nodes.map((n) => old.get(n.id));
  const hosts = new Map<string, DeclarationDiff>();
  const oldNames = declarationsIn(then ?? "").names;
  nodes.forEach((n, k) => {
    const r = nowRanges[k]!;
    const o = oldRanges[k];
    const adds = all.filter((l) => l.type === "add" && within(l.b, r));
    const dels = all.filter((l) => l.type === "del" && within(l.a, o));
    if (!adds.length && !dels.length) return;
    // (one whose name the text doesn't declare, a default export without one: only its lines tell)
    const isNew = then === undefined || (!o && !oldNames.has(n.name) && (declarationsIn(now).names.has(n.name) || adds.length === r.to - r.from + 1));
    const step = (of: { was: Written[]; now: Written[] }) => (o ? steps(own(of.was, o, oldRanges), own(of.now, r, nowRanges)) : []);
    const calls = step(written.calls);
    const tags = step(written.tags);
    const lineNow = adds[0]?.type === "add" ? adds[0].b : lineAfter(all, dels[0]!) ?? r.from;
    hosts.set(n.id, { change: isNew ? "added" : "changed", added: adds.length, removed: dels.length, line: lineNow, calls, tags });
  });
  const names = declarationsIn(now).names;
  const oldTop = declarationsIn(then ?? "").top;
  const nowTop = new Set(nodes.map((n) => n.name));
  const gone = oldTop.flatMap((d, i) => (names.has(d.name) ? [] : [{ ...d, next: oldTop.slice(i + 1).find((x) => nowTop.has(x.name))?.name }]));
  const goneAt = gone.map((d) => ({ name: d.name, r: then ? elementRange(then, d.name) : undefined }));
  const lines: string[][] = [];
  let first: number | undefined;
  const changed = all.filter((l) => l.type !== "same" && l.text.trim() && !/^\s*(import\b|\}\s*from\s)/.test(l.text));
  for (const l of changed) {
    const inIds = nodes.flatMap((n, k) => ((l.type === "add" && within(l.b, nowRanges[k])) || (l.type === "del" && within(l.a, oldRanges[k])) ? [n.id] : []));
    const inGone = l.type === "del" ? goneAt.filter((g) => within(l.a, g.r)).map((g) => g.name) : [];
    lines.push([...inIds, ...inGone]);
    if (!inIds.length && !inGone.length) first ??= l.type === "add" ? l.b : lineAfter(all, l);
  }
  const any = all.find((l) => l.type !== "same");
  return { file, hosts, gone, lines, first: first ?? (any?.type === "add" ? any.b : any && lineAfter(all, any)) ?? 1 };
}

/** The line now that follows a removed one. */
function lineAfter(all: ReturnType<typeof diffLines>, l: (typeof all)[number]): number | undefined {
  const near = all.slice(all.indexOf(l) + 1).find((x) => x.type !== "del") ?? all.findLast((x) => x.type !== "del");
  return near && "b" in near ? near.b : undefined;
}

/** How many changed lines a tree has no place for, `shown` being the declarations it has a row of. */
export const linesElsewhere = (d: FileTreeDiff, shown: ReadonlySet<string>): number => d.lines.filter((l) => !l.some((x) => shown.has(x))).length;

/** The rows still to come after a step, as the tree has them: where a removed one goes. */
const lineOf = (s: Step, later: Step[]) => later.find((x) => x.now)?.now?.line ?? s.was!.line;

/** The rows of a call tree with the diff in them: a removed call as a `was` row where it was. */
export interface MarkedCalls {
  rows: CallRow[];
  marks: Map<CallRow, TreeMark>;
  /** The declarations of the file with a row (or the tree's own start). */
  shown: Set<string>;
}

/**
 * `start`: what the rows are the calls of. `module`: they are a file's declarations; a changed one that
 * calls nothing (any more) gets its row too, and one the file no longer has.
 */
export function markCalls(snapshot: Snapshot, rows: CallRow[], d: FileTreeDiff, start: { id: string; module: boolean }): MarkedCalls {
  const marks = new Map<CallRow, TreeMark>();
  const shown = new Set<string>(start.module ? [] : [start.id]);
  const nameOf = (r: CallRow) => (r.kind === "el" ? (r.member ?? snapshot.nodes[r.id]?.name) : r.kind === "lib" ? r.name : r.kind === "context" ? "useContext" : r.kind === "api" ? "fetch" : r.kind === "db" ? r.call.op : undefined);
  const lineIn = (r: CallRow, host: string) =>
    r.kind === "el" ? (r.site?.from === host ? r.site.line : undefined) : r.kind === "api" || r.kind === "db" ? (r.owner === host ? r.call.line : undefined) : r.kind === "lib" || r.kind === "context" ? (r.owner === host ? r.line : undefined) : undefined;
  const under = (kids: CallRow[], host: string): CallRow[] => {
    const h = d.hosts.get(host);
    const out = kids.map((r): CallRow => {
      if (r.kind !== "el" || !r.kids.length) return r;
      shown.add(r.id);
      const deeper = under(r.kids, r.id);
      return deeper === r.kids ? r : { ...r, kids: deeper };
    });
    for (const r of kids) if (r.kind === "el") shown.add(r.id);
    if (!h?.calls.length) return same(out, kids);
    const rowOf = new Map<Step, CallRow>();
    out.forEach((r) => {
      const line = lineIn(r, host);
      if (!line) return;
      const here = h.calls.filter((s) => s.now?.line === line && !rowOf.has(s));
      const name = last(nameOf(r) ?? "");
      const s = here.find((x) => last(x.now!.name) === name) ?? (here.length === 1 ? here[0] : undefined);
      if (!s) return;
      rowOf.set(s, r);
      const m = markOf(s);
      if (m) marks.set(r, m);
    });
    place(h.calls, rowOf, out, (s, later) => {
      const line = lineOf(s, later);
      const row: CallRow = { kind: "was", text: s.was!.text, name: s.was!.name, owner: host };
      marks.set(row, { sign: "-", text: s.was!.text, line });
      return row;
    });
    return same(out, kids);
  };
  if (!start.module) return { rows: under(rows, start.id), marks, shown };
  const out = rows.map((r): CallRow => {
    if (r.kind !== "el") return r;
    if (r.id !== start.id) shown.add(r.id);
    const kids = under(r.kids, r.id);
    return kids === r.kids ? r : { ...r, kids };
  });
  const lineOfRow = (r: CallRow) => (r.kind === "el" && r.id !== start.id ? (snapshot.nodes[r.id]?.loc?.line ?? 0) : 0);
  const insert = (row: CallRow, line: number) => {
    const i = out.findIndex((r) => lineOfRow(r) > line);
    out.splice(i < 0 ? out.length : i, 0, row);
  };
  for (const id of d.hosts.keys()) {
    const n = snapshot.nodes[id];
    // (one declared inside another isn't a row of the file)
    if (shown.has(id) || !n?.loc || [...d.hosts.keys()].some((o) => o !== id && inside(n, snapshot.nodes[o]))) continue;
    shown.add(id);
    insert({ kind: "el", id, via: "call", kids: under([], id), site: { from: id, line: n.loc.line } }, n.loc.line);
  }
  for (const g of d.gone) {
    if (g.kind !== "component" && g.kind !== "hook" && g.kind !== "function") continue;
    const next = g.next && Object.values(snapshot.nodes).find((n) => n.filePath === d.file && n.name === g.next && n.loc);
    const row: CallRow = { kind: "was", text: `function ${g.name}()`, name: g.name, owner: start.id };
    const line = next ? next.loc!.line : Number.MAX_SAFE_INTEGER;
    marks.set(row, { sign: "-", text: row.text, line: next ? line : d.first });
    shown.add(g.name);
    insert(row, line - 1);
  }
  return { rows: out, marks, shown };
}

const same = <T>(a: T[], b: T[]) => (a.length === b.length && a.every((x, i) => x === b[i]) ? b : a);
const inside = (n: GraphNode, o: GraphNode | undefined) => !!o?.loc && o.loc.line <= n.loc!.line && (o.endLine ?? 0) >= (n.endLine ?? n.loc!.line) && (o.loc.line < n.loc!.line || (o.endLine ?? 0) > (n.endLine ?? 0));

/** Puts a row for each step that is gone before the row of the next one that isn't (else last). */
function place<T>(all: Step[], rowOf: Map<Step, T>, out: T[], row: (s: Step, later: Step[]) => T) {
  all.forEach((s, i) => {
    if (s.now) return;
    const next = all.slice(i + 1).find((x) => rowOf.has(x) && out.includes(rowOf.get(x)!));
    const at = next ? out.indexOf(rowOf.get(next)!) : out.length;
    out.splice(at, 0, row(s, all.slice(i + 1)));
  });
}

export interface MarkedStacks {
  trees: StackNode[];
  marks: Map<StackNode, TreeMark>;
  shown: Set<string>;
}

/** The render trees of a file with the diff in them: a removed element as a node (`gone:<name>`) where it was. */
export function markStacks(snapshot: Snapshot, trees: StackNode[], d: FileTreeDiff): MarkedStacks {
  const marks = new Map<StackNode, TreeMark>();
  const shown = new Set<string>();
  const nameOf = (n: StackNode) => n.tag ?? snapshot.nodes[n.id]?.name ?? "";
  const ghost = (text: string, name: string, line: number, uid?: number): StackNode => {
    const g: StackNode = { id: `gone:${name}`, tag: name, via: "renders", kids: [], leaves: 1, ...(uid !== undefined ? { handedAs: [{ uid, prop: "children" }] } : {}) };
    marks.set(g, { sign: "-", text, line });
    return g;
  };
  /** Copies a tree, and collects who writes each element: JSX handed to a component is its caller's. */
  const copy = (n: StackNode, writer: Writing | undefined, givers: ReadonlyMap<number, Writing | undefined>): StackNode => {
    const by = n.handedAs?.length ? givers.get(n.handedAs[0]!.uid) : writer;
    const out: StackNode = { ...n };
    if (by && n.via === "renders") by.nodes.push(out);
    const el = snapshot.nodes[n.id];
    const h = d.hosts.get(n.id);
    if (el?.filePath === d.file) shown.add(n.id);
    // (a library's element isn't followed: what is in it is written where it is)
    const own: Writing | undefined = el && el.kind !== "component" ? by : { diff: h, node: out, nodes: [] };
    const gives = n.uid !== undefined ? new Map([...givers, [n.uid, by]]) : givers;
    out.kids = n.kids.map((k) => copy(k, own, gives));
    if (own && own !== by) finish(own);
    return out;
  };
  const finish = (w: Writing) => {
    if (!w.diff?.tags.length) return;
    const rowOf = new Map<Step, StackNode>();
    for (const n of w.nodes) {
      const line = n.sites?.find((s) => s.file === d.file)?.line;
      const left = w.diff.tags.filter((s) => s.now && !rowOf.has(s) && (line === undefined || s.now.line === line));
      const s = left.find((x) => x.now!.name === nameOf(n)) ?? (line !== undefined && left.length === 1 ? left[0] : undefined);
      if (!s) continue;
      rowOf.set(s, n);
      const m = markOf(s);
      if (m) marks.set(n, m);
    }
    // each gone one in the element it was in that is still there, else in the component's own
    const all = w.diff.tags;
    all.forEach((s, i) => {
      if (s.now) return;
      let around = s.inside;
      while (around && !rowOf.has(around)) around = around.inside;
      const to = around ? rowOf.get(around)! : w.node;
      const next = all.slice(i + 1).flatMap((x) => (rowOf.has(x) ? [rowOf.get(x)!] : []));
      const has = (k: StackNode): boolean => next.includes(k) || k.kids.some(has);
      const at = to.kids.findIndex(has);
      const g = ghost(s.was!.text, s.was!.name, lineOf(s, all.slice(i + 1)), around ? to.uid : undefined);
      to.kids.splice(at < 0 ? to.kids.length : at, 0, g);
      rowOf.set(s, g);
    });
  };
  const out = trees.map((t) => copy(t, undefined, new Map()));
  for (const g of d.gone) {
    if (g.kind !== "component") continue;
    shown.add(g.name);
    out.push(ghost(`function ${g.name}()`, g.name, d.first));
  }
  return { trees: out, marks, shown };
}

interface Writing {
  diff?: DeclarationDiff;
  node: StackNode;
  nodes: StackNode[];
}

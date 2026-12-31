import type { GitStatusFile, GraphNode, Snapshot } from "@pervidere/schema";
import type { StackNode } from "../graph/renderStack.ts";
import type { ChangedElement, ChangedLines, RemovedDeclaration } from "./changedElements.ts";

/*
 * Show all changes (components/git/ChangesModal.tsx): what the window is looking at, its own Back /
 * Forward through it, the order "next change" walks, and the render tree's shared layouts. Pure.
 */

export type ChangesViewKind = "diagram" | "render" | "calls" | "code" | "preview";

/** What the window is about: every change, one file, one declaration, or one the change removed. */
export type ChangesScope = { kind: "all" } | { kind: "file"; path: string } | { kind: "el"; id: string; path: string } | { kind: "gone"; path: string; name: string; line: number };

/** A place in the window's history: what's picked and the view it's seen in. */
export interface ChangesPlace {
  scope: ChangesScope;
  view: ChangesViewKind;
}

export interface ChangesHistory {
  stack: ChangesPlace[];
  i: number;
}

/** Most places kept (the oldest drop off). */
export const HISTORY_MAX = 100;

export function sameScope(a: ChangesScope, b: ChangesScope): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "all") return true;
  if (a.kind === "file") return a.path === (b as typeof a).path;
  if (a.kind === "el") return a.id === (b as typeof a).id;
  return a.path === (b as typeof a).path && a.name === (b as typeof a).name;
}

const samePlace = (a: ChangesPlace, b: ChangesPlace) => a.view === b.view && sameScope(a.scope, b.scope);

/** Goes to a place: a new entry after the current one (dropping what Forward had), none for the same place. */
export function pushPlace(h: ChangesHistory, p: ChangesPlace): ChangesHistory {
  if (samePlace(h.stack[h.i]!, p)) return h;
  const stack = [...h.stack.slice(0, h.i + 1), p].slice(-HISTORY_MAX);
  return { stack, i: stack.length - 1 };
}

export const goBackIn = (h: ChangesHistory): ChangesHistory => (h.i > 0 ? { ...h, i: h.i - 1 } : h);
export const goForwardIn = (h: ChangesHistory): ChangesHistory => (h.i < h.stack.length - 1 ? { ...h, i: h.i + 1 } : h);

/** The files by folder, folders and files sorted by path (the left list's order). */
export function filesByFolder<T extends { path: string }>(files: T[]): [string, T[]][] {
  const m = new Map<string, T[]>();
  for (const f of [...files].sort((a, b) => a.path.localeCompare(b.path))) {
    const dir = f.path.includes("/") ? f.path.slice(0, f.path.lastIndexOf("/")) : "";
    m.set(dir, [...(m.get(dir) ?? []), f]);
  }
  return [...m];
}

/** Every pick in the left list's order (each file, then its declarations, then what it removed): what Next / Previous change walk. */
export function pickOrder(files: GitStatusFile[], byFile: Map<string, ChangedElement[]> | undefined, removed: Map<string, RemovedDeclaration[]> | undefined): ChangesScope[] {
  const out: ChangesScope[] = [];
  for (const [, of] of filesByFolder(files)) {
    for (const f of of) {
      out.push({ kind: "file", path: f.path });
      for (const e of byFile?.get(f.path) ?? []) out.push({ kind: "el", id: e.node.id, path: f.path });
      for (const r of removed?.get(f.path) ?? []) out.push({ kind: "gone", path: f.path, name: r.name, line: r.line });
    }
  }
  return out;
}

/** The pick `step` places away from `at` in `order` (all changes: the first or the last). */
export function stepPick(order: ChangesScope[], at: ChangesScope, step: 1 | -1): ChangesScope | undefined {
  if (!order.length) return undefined;
  const i = order.findIndex((s) => sameScope(s, at));
  if (i < 0) return step > 0 ? order[0] : order[order.length - 1];
  return order[i + step];
}

/**
 * Route entries (a route row, its stack under it) that start with the same layout are drawn once:
 * the layout, then each route with what it renders inside that layout. Others stay as they are.
 */
export function groupSharedLayouts(entries: StackNode[]): StackNode[] {
  const by = new Map<string, StackNode[]>();
  const order: (StackNode | string)[] = [];
  for (const e of entries) {
    const layout = e.via === "root" && e.kids.length === 1 ? e.kids[0]!.id : undefined;
    if (!layout) {
      order.push(e);
      continue;
    }
    if (!by.has(layout)) order.push(layout);
    by.set(layout, [...(by.get(layout) ?? []), e]);
  }
  return order.flatMap((o) => {
    if (typeof o !== "string") return [o];
    const group = by.get(o)!;
    if (group.length < 2) return group;
    const first = group[0]!.kids[0]!;
    return [{ ...first, via: "root", kids: group.map((e) => ({ ...e, kids: e.kids[0]!.kids })) } as StackNode];
  });
}

/** Changed files whose old text used a removed declaration's name (and whose text now doesn't): where it was used. */
export function wasUsedIn(name: string, from: string, before: Map<string, string>, now: Map<string, string>): string[] {
  const word = new RegExp(`(^|[^\\w$])${name.replace(/\$/g, "\\$")}([^\\w$]|$)`);
  return [...before].filter(([path, text]) => path !== from && word.test(text) && !word.test(now.get(path) ?? "")).map(([path]) => path);
}

/** Files whose old text rendered `<Name …` and whose text now doesn't (the removed component's own file included). */
export function wasRenderedIn(name: string, before: Map<string, string>, now: Map<string, string>): string[] {
  const tag = new RegExp(`<${name.replace(/\$/g, "\\$")}(?=[\\s/>.])`);
  return [...before].filter(([path, text]) => tag.test(text) && !tag.test(now.get(path) ?? "")).map(([path]) => path);
}

/** What the window's diagram can draw of a project: every scanned element of its own files (no libraries, routes or assets). */
export const isProjectElement = (n: GraphNode) => n.kind !== "external" && n.kind !== "route" && !n.asset && !n.id.startsWith("asset:") && !!n.filePath;

/** The project's scanned files (paths), sorted. */
export function projectFiles(snapshot: Snapshot): string[] {
  const out = new Set<string>();
  for (const n of Object.values(snapshot.nodes)) if (isProjectElement(n)) out.add(n.filePath);
  return [...out].sort();
}

/** Lock files: written by a package manager, long, and rarely read. */
const LOCK_FILE = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|deno\.lock|composer\.lock|Gemfile\.lock|Podfile\.lock|Cargo\.lock|poetry\.lock|uv\.lock|Pipfile\.lock|pdm\.lock|go\.sum|pubspec\.lock|mix\.lock|flake\.lock|gradle\.lockfile|packages\.lock\.json|Package\.resolved)$/;
export const isLockFile = (path: string) => LOCK_FILE.test(path);

/** The elements added to the window's diagram without one (a file: with everything of it). */
export function takeOff(snapshot: Snapshot, added: ReadonlySet<string>, id: string): Set<string> {
  const n = snapshot.nodes[id];
  const whole = n && (n.kind === "module" || n.file) ? n.filePath : undefined;
  return new Set([...added].filter((x) => x !== id && (!whole || snapshot.nodes[x]?.filePath !== whole)));
}

/**
 * Where a removed declaration was written in a file's old text: the top-level declaration it was in
 * (`host`), its offset, the elements open around it there (outer first: `<Card>` holding
 * `<Gone />`), and where the host's text first wrote each tag (`<Name`) and each call (`name(`).
 * What the trees use to put a removed element back where it was, not at the end.
 */
export interface OldSpot {
  host?: string;
  at: number;
  inside: string[];
  tags: Map<string, number>;
  calls: Map<string, number>;
}

const escapeName = (name: string) => name.replace(/[$.]/g, (c) => `\\${c}`);
const TAG_AT = /<\/([A-Za-z][\w.$]*)\s*>|<([A-Za-z][\w.$]*)(?=[\s/>])/g;
const CALL_AT = /(?:^|[^\w$])([A-Za-z_$][\w$]*)\s*(?:<[^<>()]*>)?\s*\(/g;

/** Where an opening tag starting at `from` ends, and whether it closes itself (`/>`): braces and strings skipped. */
function tagEnd(text: string, from: number): { end: number; selfClosing: boolean } {
  let depth = 0;
  let quote: string | undefined;
  for (let i = from; i < text.length; i++) {
    const c = text[i]!;
    if (quote) {
      if (c === quote && text[i - 1] !== "\\") quote = undefined;
    } else if (c === '"' || c === "'" || c === "`") quote = c;
    else if (c === "{") depth++;
    else if (c === "}") depth--;
    else if (c === ">" && depth <= 0) return { end: i + 1, selfClosing: text[i - 1] === "/" };
  }
  return { end: text.length, selfClosing: true };
}

/**
 * The spot of `name` in `text` (the old side of a changed file): rendered (`<Name`) or used (a call
 * `name(`, else any mention outside imports and its own declaration). None when the text doesn't
 * write it.
 */
export function oldSpot(text: string, name: string, how: "render" | "use"): OldSpot | undefined {
  const src = text.replace(/\r/g, "");
  const n = escapeName(name);
  const patterns = how === "render" ? [new RegExp(`<${n}(?=[\\s/>.])`, "g")] : [new RegExp(`(?<![\\w$])${n}\\s*(?:<[^<>()]*>)?\\s*\\(`, "g"), new RegExp(`(?<![\\w$])${n}(?![\\w$])`, "g")];
  const lineStart = (i: number) => src.lastIndexOf("\n", i - 1) + 1;
  const ownLine = (i: number) => {
    const line = src.slice(lineStart(i), src.indexOf("\n", i) < 0 ? undefined : src.indexOf("\n", i));
    return /^\s*import\b/.test(line) || /^\s*export\s*\{/.test(line) || new RegExp(`(function\\*?|const|let|var|class|interface|type|enum)\\s+${n}(?![\\w$])`).test(line);
  };
  let at: number | undefined;
  for (const re of patterns) {
    for (const m of src.matchAll(re)) {
      if (how === "use" && ownLine(m.index)) continue;
      at = m.index;
      break;
    }
    if (at !== undefined) break;
  }
  if (at === undefined) return undefined;
  // the top-level declaration around it: the last one starting at or above its line
  const line = src.slice(0, at).split("\n").length;
  const tops = declarationsAt(src);
  let host: (typeof tops)[number] | undefined;
  for (const t of tops) if (t.line <= line) host = t;
  const from = host?.offset ?? 0;
  const next = tops.find((t) => t.offset > from);
  const to = next?.offset ?? src.length;
  // the elements open around it, from its host's start
  const open: string[] = [];
  const tags = new Map<string, number>();
  for (const m of src.slice(from, to).matchAll(TAG_AT)) {
    const i = from + m.index;
    if (m[2]) {
      if (!tags.has(m[2])) tags.set(m[2], i);
      if (i >= at) continue;
      const { end, selfClosing } = tagEnd(src, i + 1);
      if (!selfClosing && end <= at) open.push(m[2]);
    } else if (i < at) {
      const k = open.lastIndexOf(m[1]!);
      if (k >= 0) open.length = k;
    }
  }
  const calls = new Map<string, number>();
  for (const m of src.slice(from, to).matchAll(CALL_AT)) {
    const i = from + m.index + m[0].indexOf(m[1]!);
    if (!calls.has(m[1]!)) calls.set(m[1]!, i);
  }
  return { host: host?.name, at, inside: open, tags, calls };
}

const TOP_DECL = /^(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:async\s+)?(?:function\*?|const|let|var|class|abstract\s+class|interface|type|enum)\s+([A-Za-z_$][\w$]*)/gm;
function declarationsAt(src: string): { name: string; line: number; offset: number }[] {
  return [...src.matchAll(TOP_DECL)].map((m) => ({ name: m[1]!, line: src.slice(0, m.index).split("\n").length, offset: m.index }));
}

/**
 * `item` among `list` where the old text had it: before the first one the old text wrote after it
 * (ones it didn't write, new since, keep their places), else last.
 */
export function placeByOld<T>(list: readonly T[], item: T, at: number, offsetOf: (x: T) => number | undefined): T[] {
  const i = list.findIndex((x) => {
    const o = offsetOf(x);
    return o !== undefined && o > at;
  });
  return i < 0 ? [...list, item] : [...list.slice(0, i), item, ...list.slice(i)];
}

/**
 * A removed element hung back into a render tree branch where it was: down through the elements
 * the old text had open around it (`spot.inside`, the ones the branch still shows), then among
 * their children by the old order. Copies only the path it changes.
 */
export function hangGone(n: StackNode, ghost: StackNode, spot: OldSpot, nameOf: (k: StackNode) => string | undefined, inside = spot.inside): StackNode {
  for (let i = 0; i < inside.length; i++) {
    const k = n.kids.findIndex((x) => nameOf(x) === inside[i]);
    if (k < 0) continue;
    const kids = [...n.kids];
    kids[k] = hangGone(kids[k]!, ghost, spot, nameOf, inside.slice(i + 1));
    return { ...n, kids };
  }
  return { ...n, kids: placeByOld(n.kids, ghost, spot.at, (x) => {
    const name = nameOf(x);
    return name ? spot.tags.get(name) : undefined;
  }) };
}

/**
 * The files listed with "Hide whitespace changes" on (IDE-205): without those where only whitespace
 * changed, the others counted without it. One in `keep` (it has comments), a renamed one and one that
 * couldn't be read stay.
 */
export function withoutWhitespace(files: GitStatusFile[], lines: ReadonlyMap<string, ChangedLines>, keep: ReadonlySet<string> = new Set()): GitStatusFile[] {
  return files.flatMap((f) => {
    const l = lines.get(f.path);
    if (!l?.counts) return [f];
    const { additions, deletions } = l.counts;
    if (!additions && !deletions && f.status === "modified" && l.before !== l.after && !keep.has(f.path)) return [];
    return additions === f.additions && deletions === f.deletions ? [f] : [{ ...f, additions, deletions }];
  });
}

/** Elsewhere in the repository than the project's folder (contract IDE-207). */
export const isOutside = (path: string): boolean => path.startsWith("../");

/** Every changed file of the repository: the project's, then those elsewhere in it. One that was moved out of the project is listed once, where it is now. */
export function everyFile<T extends { path: string; from?: string }>(files: T[], outside: T[] | undefined): T[] {
  if (!outside?.length) return files;
  const moved = new Set(outside.map((f) => f.from));
  return [...files.filter((f) => !moved.has(f.path)), ...outside];
}

/** A path of the project as one on the computer, its `../` followed. */
export function absolutePath(rootDir: string, path: string): string {
  const out = rootDir.replace(/\/$/, "").split("/");
  for (const p of path.split("/")) if (p === "..") out.pop();
    else if (p) out.push(p);
  return out.join("/");
}

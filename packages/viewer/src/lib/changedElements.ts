import { nodesOfFile } from "../graph/byFile.ts";
import type { GitStatusFile, GraphNode, Snapshot } from "@pervidere/schema";
import { fetchSource } from "./api.ts";
import { diffLines } from "./lineDiff.ts";

/*
 * Which declarations a working-tree change touches, from a file's text then (HEAD or the merge-base)
 * and now. Shared by the Changes view (the elements under each file) and the Show all changes
 * window (what its Diagram, Render tree and Call tree mark). Pure, apart from `loadFileLines`.
 */

export type ElementChange = "added" | "changed";

/** The lines a file's changes touch, on the side of the file as it is now. */
export interface ChangedLines {
  /** Lines added (or rewritten). */
  added: Set<number>;
  /** Lines next to a deletion (the end of a declaration, or the next one). */
  touched: Set<number>;
  /** The whole file is new. */
  all?: boolean;
  /** The file as it was (HEAD or the merge-base), when it existed: what was declared then decides added or changed. */
  before?: string;
  /** The file as it is now (with `before`). */
  after?: string;
  /** Top-level declarations the file had then and no longer has (a deleted file: all of them). */
  removed?: RemovedDeclaration[];
  /** Its lines added and removed when whitespace doesn't count (a file there then and now). */
  counts?: { additions: number; deletions: number };
}

/** A declaration the change removed: read from the old text, so only its name, a guessed kind and its old line. */
export interface RemovedDeclaration {
  name: string;
  kind: "component" | "hook" | "function" | "type" | "class" | "value";
  /** Its line in the old file. */
  line: number;
}

export interface ChangedElement {
  node: GraphNode;
  change: ElementChange;
  /** Where its change starts (its first line when it's new). */
  line: number;
}

const IDENT = /^[A-Za-z_$][\w$]*$/;
// `function a`, `const a =`, `class A`, `type A`, `interface A`, `enum A`, after `export` / `default` / `async` / `declare`
const DECLARED = /^([ \t]*)(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:async\s+)?(function\*?|const|let|var|class|abstract\s+class|interface|type|enum)\s+([A-Za-z_$][\w$]*)/gm;

/** The names a text declares (any depth) and its top-level declarations with their lines. */
export function declarationsIn(text: string): { names: Set<string>; top: RemovedDeclaration[] } {
  const names = new Set<string>();
  const top: RemovedDeclaration[] = [];
  const src = text.replace(/\r/g, "");
  for (const m of src.matchAll(DECLARED)) {
    const [, indent, keyword, name] = m as unknown as [string, string, string, string];
    names.add(name);
    if (indent) continue;
    const line = src.slice(0, m.index).split("\n").length;
    const kind: RemovedDeclaration["kind"] =
      keyword === "interface" || keyword === "type" || keyword === "enum" ? "type" : keyword.endsWith("class") ? "class" : /^use[A-Z]/.test(name) ? "hook" : /^[A-Z]/.test(name) ? "component" : keyword.startsWith("function") ? "function" : "value";
    top.push({ name, kind, line });
  }
  return { names, top };
}

/** The lines `now` adds or touches compared with `before`. */
export function changedLines(before: string, now: string): ChangedLines {
  const added = new Set<number>();
  const touched = new Set<number>();
  let lastB = 0;
  let pending = false;
  const a = before.replace(/\r/g, "").split("\n");
  const b = now.replace(/\r/g, "").split("\n");
  const counts = { additions: 0, deletions: 0 };
  // the empty "line" after a final newline is none
  const last = (text: string, at: number, of: string[]) => text === "" && at === of.length;
  for (const r of diffLines(a, b)) {
    if (r.type === "del") {
      pending = true;
      if (!last(r.text, r.a, a)) counts.deletions++;
    } else {
      if (r.type === "add") {
        added.add(r.b);
        if (!last(r.text, r.b, b)) counts.additions++;
      }
      if (pending) {
        touched.add(r.b);
        if (lastB) touched.add(lastB);
        pending = false;
      }
      lastB = r.b;
    }
  }
  if (pending && lastB) touched.add(lastB);
  const then = declarationsIn(before);
  const names = declarationsIn(now).names;
  const removed = then.top.filter((d) => !names.has(d.name));
  return { added, touched, before, after: now, removed, counts };
}

/**
 * A file's declarations its changed lines fall in: `added` when it is new, else `changed`. New means
 * the old file didn't declare its name; without the old text (or for names it can't tell), every
 * line of it being new. A line diff alone can't decide: an edited function followed by a new one
 * often pairs the old closing brace with the new one's, so the edited one looks wholly new.
 * In file order (a component before the functions inside it).
 */
export function changedDeclarations(snapshot: Snapshot, path: string, lines: ChangedLines): ChangedElement[] {
  const out: ChangedElement[] = [];
  const oldNames = lines.before !== undefined ? declarationsIn(lines.before).names : new Set<string>();
  for (const n of Object.values(snapshot.nodes)) {
    if (n.filePath !== path || n.kind === "module" || !n.loc || !n.endLine) continue;
    const from = n.loc.line;
    const to = n.endLine;
    if (lines.all) {
      out.push({ node: n, change: "added", line: from });
      continue;
    }
    let adds = 0;
    let first: number | undefined;
    for (let l = from; l <= to; l++) {
      if (lines.added.has(l)) {
        adds++;
        first ??= l;
      } else if (lines.touched.has(l)) first ??= l;
    }
    if (first === undefined) continue;
    let added = adds === to - from + 1;
    if (lines.before !== undefined && IDENT.test(n.name)) {
      if (oldNames.has(n.name)) added = false;
      // not declared then, nor even mentioned: new, whatever the line diff paired up
      else if (!new RegExp(`(^|[^\\w$])${n.name.replace(/\$/g, "\\$")}([^\\w$]|$)`).test(lines.before)) added = true;
    }
    out.push(added ? { node: n, change: "added", line: from } : { node: n, change: "changed", line: first });
  }
  return out.sort((a, b) => a.node.loc!.line - b.node.loc!.line);
}

/**
 * Reads a changed file then (`sha`) and now (`head`: the working tree, or a commit when comparing)
 * (read only) and returns the lines its changes touch. A deleted file has none.
 */
export async function loadFileLines(rootDir: string, sha: string, f: GitStatusFile, head = "worktree"): Promise<ChangedLines> {
  if (f.status === "deleted") {
    const before = await fetchSource(rootDir, sha, f.path).catch(() => undefined);
    return { added: new Set(), touched: new Set(), removed: before && !before.missing ? declarationsIn(before.text).top : [] };
  }
  if (f.status === "added" || f.status === "untracked") return { added: new Set(), touched: new Set(), all: true };
  const [before, now] = await Promise.all([fetchSource(rootDir, sha, f.from ?? f.path), fetchSource(rootDir, head, f.path)]);
  if (before.missing) return { added: new Set(), touched: new Set(), all: true };
  return changedLines(before.text, now.text);
}

/** The project's file node of a path (a module, or a declaration standing for its file), if scanned. */
export function fileNodeOf(snapshot: Snapshot, path: string): GraphNode | undefined {
  return nodesOfFile(snapshot.nodes, path).find((n) => n.kind === "module" || !!n.file);
}

/**
 * Every declaration the working tree's changes touch (the Changes view's files against `sha`, HEAD or
 * the merge-base): id → added / changed. A file that can't be read counts as unchanged.
 */
export async function changedInWorkingTree(snapshot: Snapshot, sha: string, files: GitStatusFile[]): Promise<Map<string, ElementChange>> {
  const out = new Map<string, ElementChange>();
  // only files with a declaration changedDeclarations could mark, a few reads at a time: a switch can
  // change thousands of files, and one request each at once runs the browser out of sockets
  const declared = declaredFiles(snapshot);
  await eachAtMost(
    files.filter((f) => declared.has(f.path)),
    READS_AT_ONCE,
    async (f) => {
      try {
        for (const e of changedDeclarations(snapshot, f.path, await loadFileLines(snapshot.rootDir, sha, f))) out.set(e.node.id, e.change);
      } catch {
        /* unchanged, as far as this knows */
      }
    },
  );
  return out;
}

/** How many file reads the change marks run at once. */
export const READS_AT_ONCE = 8;

/** The files changedDeclarations can mark something in: a declaration with its lines. */
export function declaredFiles(snapshot: Snapshot): Set<string> {
  const out = new Set<string>();
  for (const n of Object.values(snapshot.nodes)) if (n.filePath && n.kind !== "module" && n.loc && n.endLine) out.add(n.filePath);
  return out;
}

/** Runs `fn` on every item, at most `n` at a time. */
export async function eachAtMost<T>(items: readonly T[], n: number, fn: (item: T) => Promise<void>): Promise<void> {
  let i = 0;
  const lane = async () => {
    while (i < items.length) await fn(items[i++]!);
  };
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, lane));
}

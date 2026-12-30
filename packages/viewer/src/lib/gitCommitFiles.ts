import type { GitCommitFile } from "@pervidere/schema";

/*
 * A commit's changed files as rows for the Commit pane (spec F7): a tree with single-child folder
 * chains compacted ("src/odd dir"), or a flat list; files outside the opened project folder in a
 * dimmed group of their own. Pure; tested in test/gitCommitFiles.test.ts.
 */

export type FileRow =
  | { kind: "dir"; path: string; label: string; depth: number; open: boolean }
  | { kind: "file"; file: GitCommitFile; label: string; depth: number }
  | { kind: "outside"; count: number; open: boolean };

interface Dir {
  dirs: Map<string, Dir>;
  files: GitCommitFile[];
}

const OUTSIDE = "\0outside";
export const OUTSIDE_KEY = OUTSIDE;

/** Rows for `files`: `flat` (paths) or a tree; `closed` folders (and OUTSIDE_KEY) folded. */
export function fileRows(files: readonly GitCommitFile[], opts: { flat?: boolean; closed?: ReadonlySet<string> } = {}): FileRow[] {
  const closed = opts.closed ?? new Set<string>();
  const inside = files.filter((f) => !f.outside);
  const outside = files.filter((f) => f.outside);
  const rows: FileRow[] = opts.flat ? [...inside].sort((a, b) => a.path.localeCompare(b.path)).map((file) => ({ kind: "file", file, label: file.path, depth: 0 })) : treeRows(inside, closed);
  if (outside.length) {
    const open = !closed.has(OUTSIDE);
    rows.push({ kind: "outside", count: outside.length, open });
    if (open) for (const file of [...outside].sort((a, b) => a.path.localeCompare(b.path))) rows.push({ kind: "file", file, label: file.path, depth: 1 });
  }
  return rows;
}

function treeRows(files: readonly GitCommitFile[], closed: ReadonlySet<string>): FileRow[] {
  const root: Dir = { dirs: new Map(), files: [] };
  for (const f of files) {
    const parts = f.path.split("/");
    let d = root;
    for (const p of parts.slice(0, -1)) {
      let next = d.dirs.get(p);
      if (!next) d.dirs.set(p, (next = { dirs: new Map(), files: [] }));
      d = next;
    }
    d.files.push(f);
  }
  const out: FileRow[] = [];
  const walk = (d: Dir, prefix: string, depth: number) => {
    for (const [name, sub] of [...d.dirs].sort(([a], [b]) => a.localeCompare(b))) {
      // a folder holding only one folder: one row "a/b/c"
      let label = name;
      let node = sub;
      while (node.files.length === 0 && node.dirs.size === 1) {
        const [n, s] = [...node.dirs][0]!;
        label += `/${n}`;
        node = s;
      }
      const path = prefix ? `${prefix}/${label}` : label;
      const open = !closed.has(path);
      out.push({ kind: "dir", path, label, depth, open });
      if (open) walk(node, path, depth + 1);
    }
    for (const f of [...d.files].sort((a, b) => a.path.localeCompare(b.path))) out.push({ kind: "file", file: f, label: f.path.slice(f.path.lastIndexOf("/") + 1), depth });
  };
  walk(root, "", 0);
  return out;
}

/** Every folder path of a tree (Collapse all). */
export function allDirs(files: readonly GitCommitFile[]): string[] {
  return fileRows(files, {}).flatMap((r) => (r.kind === "dir" ? [r.path] : []));
}

/** The status letter (the Changes view's). */
export const LETTER: Record<GitCommitFile["status"], string> = { modified: "M", added: "A", untracked: "U", deleted: "D", renamed: "R" };

/** "2,100 files changed: showing the first 2,000", else "3 files changed". */
export const countFiles = (n: number) => `${n.toLocaleString("en-US")} ${n === 1 ? "file" : "files"}`;
export function filesTitle(shown: number, total?: number): string {
  const fmt = (n: number) => n.toLocaleString("en-US");
  if (total && total > shown) return `${fmt(total)} files changed: showing the first ${fmt(shown)}`;
  return `${fmt(shown)} ${shown === 1 ? "file" : "files"} changed`;
}

/**
 * The file a file history (F10) is about in this commit's list: the history's path, its name here
 * before a rename (`nameHere`), a file it was renamed from, or the first file under a folder history.
 */
export function historyFile(files: readonly GitCommitFile[], historyOf: string | undefined, nameHere?: string): string | undefined {
  if (!historyOf) return undefined;
  const names = [historyOf, ...(nameHere ? [nameHere] : [])];
  return files.find((f) => names.includes(f.path) || (!!f.from && names.includes(f.from)) || f.path.startsWith(`${historyOf}/`))?.path;
}

/**
 * The next file row from `from` in `rows` going `delta` (±1): folders and the outside group are
 * passed over, so ↑ ↓ in the Commit changes dialog always land on a file and show its diff. The
 * same index when there is none that way.
 */
export function nextFileRow(rows: readonly FileRow[], from: number, delta: 1 | -1): number {
  for (let i = from + delta; i >= 0 && i < rows.length; i += delta) if (rows[i]!.kind === "file") return i;
  return from;
}

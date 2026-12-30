import type { Snapshot } from "@pervidere/schema";
import { useEffect, useMemo, useRef, useState } from "react";
import { create } from "zustand";
import { fetchSource } from "./api.ts";
import type { RowMark } from "./changeStrip.ts";
import { type GroupSide, setTabDiff, useCodeEditor } from "./codeEditor.ts";
import { isComparison } from "./diff.ts";
import { useGitStatus } from "./gitStatus.ts";
import { type FileTreeDiff, fileTreeDiff, type TreeMark } from "./treeDiff.ts";
import { useExplorer } from "../store.ts";

/*
 * Show diff in a file's Call tree and Render tree (contract IDE-134): the file's two texts read for
 * lib/treeDiff.ts, and the walk between its changes that the path row's count and arrows, F7 and a
 * row's menu share. Compared with what the Changes view compares with, as in Code.
 */

/** The tree's changes in each group: how many, which one was gone to, and how to go to another. */
interface Walk {
  file: string;
  count: number;
  at: number;
  go: (by: 1 | -1) => void;
}
export const useTreeWalk = create<Partial<Record<GroupSide, Walk>>>(() => ({}));

/** The diff of the file a tree shows, while Show diff is on (undefined: off, or being read). */
export function useFileTreeDiff(snapshot: Snapshot | undefined, file: string | undefined): FileTreeDiff | undefined {
  const on = useCodeEditor((s) => !!file && !!s.diff[file]) && !!snapshot && !isComparison(snapshot);
  const root = snapshot?.rootDir;
  const sha = useGitStatus((s) => (s.dir === root ? s.status?.compared?.sha : undefined));
  const listed = useGitStatus((s) => (s.dir === root ? s.status?.files.find((f) => f.path === file) : undefined));
  const key = on && sha && listed ? `${root}|${sha}|${file}|${listed.from ?? ""}|${listed.status}${listed.additions}/${listed.deletions}|${snapshot.createdAt}` : undefined;
  const [texts, setTexts] = useState<{ key: string; before?: string; after: string }>();
  useEffect(() => {
    if (!key || !root || !sha || !file || !listed) return;
    let live = true;
    const isNew = listed.status === "added" || listed.status === "untracked";
    Promise.all([isNew ? undefined : fetchSource(root, sha, listed.from ?? file), fetchSource(root, "worktree", file)])
      .then(([then, now]) => live && setTexts({ key, before: then && !then.missing ? then.text : undefined, after: now.missing ? "" : now.text }))
      .catch((e: Error) => {
        if (live) useExplorer.getState().notify(`Can't show the diff of ${file}: its earlier version couldn't be read from git (${e.message}). Press Show file, then Show diff to try again.`);
      });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` names everything asked
  }, [key]);
  return useMemo(() => (key && texts?.key === key && snapshot && file ? fileTreeDiff(snapshot, file, texts.before, texts.after) : undefined), [key, texts, snapshot, file]);
}

const KIND = { "+": "added", "-": "removed", "~": "changed" } as const;
export const markKind = (m: Pick<TreeMark, "sign">) => KIND[m.sign];

/** A row of a tree, open or not: `mark` when the diff has something to say there. */
export interface DiffRow {
  key: string;
  /** The keys of the branches it is under. */
  up: string[];
  mark?: { kind: RowMark["kind"]; label: string };
  id?: string;
}

/** The keys that must be open for every change to be on screen. */
export const opensFor = (rows: readonly DiffRow[]): Set<string> => new Set(rows.flatMap((r) => (r.mark ? r.up : [])));

/** The marks beside the scrollbar while the diff is on: a change's row, or the closed branch that hides some. */
export function diffRowMarks(rows: readonly DiffRow[], shown: ReadonlySet<string>): Map<string, RowMark> {
  const out = new Map<string, RowMark>();
  const hidden = new Map<string, number>();
  for (const r of rows) {
    if (!r.mark) continue;
    if (shown.has(r.key)) out.set(r.key, { ...r.mark, inside: false, id: r.id });
    else {
      const at = r.up.findLast((k) => shown.has(k));
      if (at) hidden.set(at, (hidden.get(at) ?? 0) + 1);
    }
  }
  for (const [key, n] of hidden) if (!out.has(key)) out.set(key, { kind: "changed", label: `${n} change${n === 1 ? "" : "s"} in here`, inside: true, id: rows.find((r) => r.key === key)?.id });
  return out;
}

/**
 * Next / previous change of the tree: opens the branches it is under, brings its row (`data-tdiff-key`)
 * on screen. F7 / ⇧F7 do it from anywhere but a text field, in the group worked in; Esc in the tree leaves the diff.
 */
export function useTreeWalkOf(side: GroupSide, file: string | undefined, on: boolean, rows: readonly DiffRow[], box: () => HTMLElement | null, open: (keys: string[]) => void) {
  const [at, setAt] = useState<{ key: string; n: number }>();
  const marked = useMemo(() => (on ? rows.filter((r) => r.mark) : []), [on, rows]);
  const i = at ? marked.findIndex((r) => r.key === at.key) : -1;
  const go = (by: 1 | -1) => {
    if (!marked.length) return;
    const next = marked[i < 0 ? (by > 0 ? 0 : marked.length - 1) : (i + by + marked.length) % marked.length]!;
    open(next.up);
    setAt({ key: next.key, n: (at?.n ?? 0) + 1 });
  };
  const latest = useRef({ go, box });
  useEffect(() => {
    latest.current = { go, box };
  });
  // on: the first change on screen (the row it's on may only just be drawn)
  useEffect(() => {
    const key = at?.key ?? marked[0]?.key;
    const row = on && key ? latest.current.box()?.querySelector<HTMLElement>(`[data-tdiff-key="${CSS.escape(key)}"]`) : undefined;
    row?.scrollIntoView({ block: at ? "center" : "nearest" });
    if (at) row?.focus({ preventScroll: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per step, and when the diff comes on
  }, [at, on, file]);
  const count = marked.length;
  useEffect(() => {
    if (!on || !file) return;
    useTreeWalk.setState({ [side]: { file, count, at: i + 1, go: (by: 1 | -1) => latest.current.go(by) } });
    return () => useTreeWalk.setState({ [side]: undefined });
  }, [side, file, on, count, i]);
  useEffect(() => {
    if (!on || !file) return;
    const keys = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.altKey || e.metaKey || e.ctrlKey || useCodeEditor.getState().side !== side) return;
      const el = e.target as HTMLElement | null;
      if (el?.closest("input, textarea, select, [contenteditable], [role=menu], [role=dialog]") || document.querySelector("[role=menu], [role=dialog]")) return;
      if (e.key === "F7") latest.current.go(e.shiftKey ? -1 : 1);
      else if (e.key === "Escape" && latest.current.box()?.contains(el)) setTabDiff(file, false);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  }, [side, file, on]);
}

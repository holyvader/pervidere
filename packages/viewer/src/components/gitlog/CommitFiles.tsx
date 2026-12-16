import { SegmentedControl } from "@rae/design-system";
import { IconChevronDown, IconChevronRight, IconFolder } from "@rae/design-system/icons";
import type { GitCommitFile } from "@rae/schema";
import { type KeyboardEvent, useMemo, useRef, useState } from "react";
import { fileNodeOf } from "../../lib/changedElements.ts";
import { allDirs, fileRows, filesTitle, LETTER, OUTSIDE_KEY } from "../../lib/gitCommitFiles.ts";
import { useGitLog } from "../../lib/gitLog.ts";
import { usePersistentState } from "../../lib/settings.ts";
import { rowHeight, useWindow } from "../../lib/useWindow.ts";
import { isAway } from "../../lib/workspace.ts";
import { useExplorer } from "../../store.ts";
import { ChangesCode } from "../git/ChangesCode.tsx";
import { openMenu } from "../menus/menuHost.ts";
import { commitFileMenu, commitFolderMenu, diffRowMenu, outsideGroupMenu } from "./gitLogMenus.tsx";

/*
 * A commit's changed files (spec F7): a tree (folder chains compacted) or a flat list, each with its
 * status letter and + / − counts, renames "old → new", files outside the project dimmed in a group
 * of their own; windowed (a 2,000-file commit). A click (or Enter) shows that file's diff here
 * (ChangesCode against the parent the list is against, read from git).
 */

export function CommitFiles({ sha, base, files, total, wide }: { sha: string; base: string; files: GitCommitFile[]; total?: number; wide: boolean }) {
  const [flat, setFlat] = usePersistentState("rae.gitLog.filesFlat", false);
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const historyOf = useGitLog((s) => s.filters.file);
  const dir = useGitLog((s) => s.dir);
  // a file history: that file's diff first (F10)
  // (before a rename the log names the file's old path in this commit)
  const nameHere = useGitLog((s) => (s.index.has(sha) ? s.commits[s.index.get(sha)!]?.path : undefined));
  const [picked, setPicked] = useState<string | undefined>(() => {
    if (!historyOf) return undefined;
    const names = [historyOf, ...(nameHere ? [nameHere] : [])];
    return files.find((f) => names.includes(f.path) || (!!f.from && names.includes(f.from)) || f.path.startsWith(`${historyOf}/`))?.path;
  });
  const rows = useMemo(() => fileRows(files, { flat, closed }), [files, flat, closed]);
  const [cursor, setCursor] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const rowH = rowHeight(22);
  const win = useWindow(list, rows.length, rowH, 10);
  const snapshot = useExplorer((s) => s.snapshot);
  const elementOf = (path: string) => (snapshot && dir && snapshot.rootDir === dir && !isAway(snapshot) ? fileNodeOf(snapshot, path)?.id : undefined);
  const toggle = (key: string) => setClosed((c) => (c.has(key) ? new Set([...c].filter((x) => x !== key)) : new Set([...c, key])));
  const expandAll = () => setClosed(new Set());
  const collapseAll = () => setClosed(new Set([...allDirs(files), OUTSIDE_KEY]));
  const file = picked ? files.find((f) => f.path === picked) : undefined;

  const activate = (i: number) => {
    const r = rows[i];
    if (!r) return;
    setCursor(i);
    if (r.kind === "file") setPicked(r.file.path);
    else toggle(r.kind === "dir" ? r.path : OUTSIDE_KEY);
  };
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const stop = () => (e.preventDefault(), e.stopPropagation());
    if (e.key === "ArrowDown") return stop(), setCursor((c) => Math.min(rows.length - 1, c + 1));
    if (e.key === "ArrowUp") return stop(), setCursor((c) => Math.max(0, c - 1));
    if (e.key === "Enter" || e.key === " ") return stop(), activate(cursor);
    const r = rows[cursor];
    if (e.key === "ArrowLeft" && r && r.kind !== "file" && r.open) return stop(), toggle(r.kind === "dir" ? r.path : OUTSIDE_KEY);
    if (e.key === "ArrowRight" && r && r.kind !== "file" && !r.open) return stop(), toggle(r.kind === "dir" ? r.path : OUTSIDE_KEY);
  };
  const outsidePaths = files.filter((f) => f.outside).map((f) => f.path);

  const listEl = (
    <div style={{ display: "flex", flexDirection: "column", minHeight: 0, flex: wide ? "0 0 45%" : file ? "0 0 auto" : 1, maxHeight: wide || !file ? undefined : "40%" }}>
      <div className="rae-gitlog__fhead">
        <span data-files-title="">{filesTitle(files.length, total)}</span>
        <span style={{ marginLeft: "auto" }}>
          <SegmentedControl compact label="Files as" value={flat ? "flat" : "tree"} options={[{ value: "tree", label: "Tree" }, { value: "flat", label: "Flat" }]} onValueChange={(v) => setFlat(v === "flat")} />
        </span>
      </div>
      <div
        ref={list}
        className="rae-gitlog__flist"
        role={flat ? "list" : "tree"}
        aria-label="Changed files"
        tabIndex={0}
        aria-activedescendant={rows[cursor] ? `rae-glf-${cursor}` : undefined}
        style={{ ["--gl-trow" as string]: `${rowH}px` }}
        onKeyDown={onKey}
      >
        {!files.length && <p className="rae-gitlog__empty">No files changed (an empty commit).</p>}
        <div style={{ height: win.top }} />
        {rows.slice(win.start, win.end).map((r, k) => {
          const i = win.start + k;
          const pad = 10 + (r.kind === "outside" ? 0 : r.depth * 14);
          if (r.kind === "outside")
            return (
              <div key="outside" id={`rae-glf-${i}`} role={flat ? "listitem" : "treeitem"} aria-expanded={r.open} data-menu="" tabIndex={-1} className="rae-gitlog__frow" data-outside-head="" style={{ paddingLeft: 10 }} onClick={() => activate(i)} onContextMenu={(e) => openMenu(e, outsideGroupMenu(outsidePaths, { open: r.open, toggle: () => toggle(OUTSIDE_KEY) }))}>
                {r.open ? <IconChevronDown size={12} /> : <IconChevronRight size={12} />}
                Outside this project ({r.count})
              </div>
            );
          if (r.kind === "dir")
            return (
              <div key={`d:${r.path}`} id={`rae-glf-${i}`} role="treeitem" aria-level={r.depth + 1} aria-expanded={r.open} aria-selected={i === cursor} data-menu="" tabIndex={-1} className="rae-gitlog__frow" data-dir={r.path} style={{ paddingLeft: pad }} onClick={() => activate(i)} onContextMenu={(e) => openMenu(e, commitFolderMenu(r.path, { expandAll, collapseAll }))}>
                {r.open ? <IconChevronDown size={12} /> : <IconChevronRight size={12} />}
                <IconFolder size={12} />
                <span className="rae-gitlog__fname">{r.label}</span>
              </div>
            );
          const f = r.file;
          return (
            <div
              key={`f:${f.path}`}
              id={`rae-glf-${i}`}
              role={flat ? "listitem" : "treeitem"}
              aria-level={flat ? undefined : r.depth + 1}
              aria-selected={f.path === picked}
              data-menu=""
              tabIndex={-1}
              className="rae-gitlog__frow"
              data-file={f.path}
              data-outside={f.outside || undefined}
              style={{ paddingLeft: pad + 14 }}
              title={f.from ? `${f.from} → ${f.path}` : f.path}
              onClick={() => activate(i)}
              onContextMenu={(e) => openMenu(e, commitFileMenu(f, { sha, showDiff: () => setPicked(f.path), elementId: elementOf(f.path) }))}
            >
              <span className="rae-gitlog__fletter" data-s={f.status}>
                {LETTER[f.status]}
              </span>
              <span className="rae-gitlog__fname">{f.status === "renamed" && f.from ? `${flat ? f.from : f.from.slice(f.from.lastIndexOf("/") + 1)} → ${r.label}` : r.label}</span>
              <span className="rae-gitlog__fnums">
                {f.additions > 0 && <span data-t="add">+{f.additions}</span>} {f.deletions > 0 && <span data-t="del">−{f.deletions}</span>}
              </span>
            </div>
          );
        })}
        <div style={{ height: win.bottom }} />
      </div>
    </div>
  );
  return (
    <div style={{ display: "flex", flexDirection: wide ? "row" : "column", flex: 1, minHeight: 0 }}>
      {listEl}
      {file && dir && (
        <div
          className="rae-gitlog__diff"
          data-diff={file.path}
          onContextMenu={(e) => {
            const row = (e.target as HTMLElement).closest<HTMLElement>("tr[data-type]");
            if (row) return openMenu(e, diffRowMenu(row, file.path, e.target));
            openMenu(e, commitFileMenu(file, { sha, showDiff: () => {}, elementId: elementOf(file.path) }));
          }}
        >
          <ChangesCode key={`${sha}:${base}:${file.path}`} rootDir={dir} sha={base} head={sha} files={[file]} focus={{ kind: "file", path: file.path }} onPickFile={() => {}} />
        </div>
      )}
    </div>
  );
}

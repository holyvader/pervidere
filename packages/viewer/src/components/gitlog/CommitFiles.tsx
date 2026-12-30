import { SegmentedControl } from "@pervidere/design-system";
import { IconChevronDown, IconChevronRight, IconFile, IconFolder } from "@pervidere/design-system/icons";
import type { GitCommitFile } from "@pervidere/schema";
import { type KeyboardEvent, type MouseEvent, useLayoutEffect, useMemo, useRef, useState } from "react";
import { fileNodeOf } from "../../lib/changedElements.ts";
import { allDirs, countFiles, type FileRow, fileRows, filesTitle, historyFile, LETTER, nextFileRow, OUTSIDE_KEY } from "../../lib/gitCommitFiles.ts";
import { FILE_TONE } from "../../lib/changesList.ts";
import { useGitLog } from "../../lib/gitLog.ts";
import { usePersistentState } from "../../lib/settings.ts";
import { scrollToRow, useRowHeight, useWindow } from "../../lib/useWindow.ts";
import { isAway } from "../../lib/workspace.ts";
import { useExplorer } from "../../store.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { commitFileMenu, commitFolderMenu, filesListMenu, outsideGroupMenu } from "./gitLogMenus.tsx";

/*
 * A commit's changed files (spec F7): a tree (folder chains compacted) or a flat list, each with its
 * status letter and + / − counts, renames "old → new", files outside the project dimmed in a group
 * of their own; windowed (a 2,000-file commit). Used twice (round 2, Bart 2026-12-16): in the Commit
 * pane a click, Enter or a double-click on a file calls `onOpen` (the Commit changes dialog at that
 * file); in that dialog (`follow`) the same list picks the file whose diff shows beside it, and ↑ ↓
 * go from file to file (folders passed over), each showing its diff.
 */

export function CommitFiles({ sha, files, total, picked: pickedProp, onOpen, follow = false, autoFocus = false }: {
  sha: string;
  files: GitCommitFile[];
  total?: number;
  /** The file marked as picked (the dialog's shown diff); the pane marks a file history's file. */
  picked?: string;
  /** A file activated (click, Enter, double-click, the row menu's Show diff); `row` is its row. */
  onOpen: (path: string, row: HTMLElement | null) => void;
  /** The dialog's list: ↑ ↓ move from file to file and open each. */
  follow?: boolean;
  autoFocus?: boolean;
}) {
  const [flat, setFlat] = usePersistentState("pervidere.gitLog.filesFlat", false);
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const historyOf = useGitLog((s) => s.filters.file);
  const dir = useGitLog((s) => s.dir);
  // a file history: that file marked first (F10; before a rename the log names its old path here)
  const nameHere = useGitLog((s) => (s.index.has(sha) ? s.commits[s.index.get(sha)!]?.path : undefined));
  const picked = pickedProp ?? historyFile(files, historyOf, nameHere);
  const rows = useMemo(() => fileRows(files, { flat, closed }), [files, flat, closed]);
  const pickedRow = picked ? rows.findIndex((r) => r.kind === "file" && r.file.path === picked) : -1;
  const [cursor, setCursor] = useState(() => Math.max(0, pickedRow));
  const list = useRef<HTMLDivElement>(null);
  const rowH = useRowHeight();
  const win = useWindow(list, rows.length, rowH, 10);
  const snapshot = useExplorer((s) => s.snapshot);
  const elementOf = (path: string) => (snapshot && dir && snapshot.rootDir === dir && !isAway(snapshot) ? fileNodeOf(snapshot, path)?.id : undefined);
  const toggle = (key: string) => setClosed((c) => (c.has(key) ? new Set([...c].filter((x) => x !== key)) : new Set([...c, key])));
  const expandAll = () => setClosed(new Set());
  const collapseAll = () => setClosed(new Set([...allDirs(files), OUTSIDE_KEY]));
  const rowEl = (i: number) => document.getElementById(`${idBase}-${i}`);
  const idBase = follow ? "pv-glfm" : "pv-glf";

  // the cursor row kept in view (the list is windowed: a row out of view isn't in the DOM)
  const moveTo = (i: number) => {
    setCursor(i);
    const el = list.current;
    if (!el) return;
    const top = scrollToRow(i, el.scrollTop, el.clientHeight, rowH);
    if (top !== undefined) el.scrollTop = top;
  };
  useLayoutEffect(() => {
    // opened at a file: its row in view (and focused, in the dialog)
    if (pickedRow >= 0) moveTo(pickedRow);
    if (autoFocus) list.current?.focus({ preventScroll: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const activate = (i: number) => {
    const r = rows[i];
    if (!r) return;
    setCursor(i);
    if (r.kind === "file") onOpen(r.file.path, rowEl(i));
    else toggle(r.kind === "dir" ? r.path : OUTSIDE_KEY);
  };
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const stop = () => (e.preventDefault(), e.stopPropagation());
    // focus given back to a row (the dialog closed): the list takes it again, the cursor on that row
    if (e.target !== list.current && (e.target as HTMLElement).closest(".pv-gitlog__frow")) list.current?.focus({ preventScroll: true });
    if (follow && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
      stop();
      const i = nextFileRow(rows, cursor, e.key === "ArrowDown" ? 1 : -1);
      moveTo(i);
      const r = rows[i];
      if (r?.kind === "file" && r.file.path !== picked) onOpen(r.file.path, null);
      return;
    }
    if (e.key === "ArrowDown") return stop(), moveTo(Math.min(rows.length - 1, cursor + 1));
    if (e.key === "ArrowUp") return stop(), moveTo(Math.max(0, cursor - 1));
    if (e.key === "Home") return stop(), moveTo(0);
    if (e.key === "End") return stop(), moveTo(rows.length - 1);
    if (e.key === "Enter" || e.key === " ") return stop(), activate(cursor);
    const r = rows[cursor];
    if (e.key === "ArrowLeft" && r && r.kind !== "file" && r.open) return stop(), toggle(r.kind === "dir" ? r.path : OUTSIDE_KEY);
    if (e.key === "ArrowRight" && r && r.kind !== "file" && !r.open) return stop(), toggle(r.kind === "dir" ? r.path : OUTSIDE_KEY);
  };
  const outsidePaths = files.filter((f) => f.outside).map((f) => f.path);
  const rowMenu = (e: MouseEvent, r: FileRow | undefined, i: number) => {
    if (!r) return openMenu(e, filesListMenu({ flat, setFlat, expandAll, collapseAll }));
    if (r.kind === "outside") return openMenu(e, outsideGroupMenu(outsidePaths, { open: r.open, toggle: () => toggle(OUTSIDE_KEY) }));
    if (r.kind === "dir") return openMenu(e, commitFolderMenu(r.path, { expandAll, collapseAll }));
    const f = r.file;
    openMenu(e, commitFileMenu(f, { sha, showDiff: () => onOpen(f.path, rowEl(i)), elementId: elementOf(f.path) }));
  };
  // the list itself (only ⇧F10 / the Menu key lands there: empty space is the filler): the cursor
  // row's menu at its rect; the filler's right-click: the list's own (Tree / Flat, expand / collapse)
  const onListMenu = (e: MouseEvent<HTMLDivElement>) => {
    const t = e.target as HTMLElement;
    if (t !== e.currentTarget && !t.hasAttribute("data-empty")) return;
    const el = rowEl(cursor);
    if (t === e.currentTarget && rows[cursor] && el) {
      e.preventDefault();
      e.stopPropagation();
      const b = el.getBoundingClientRect();
      const at = { clientX: b.left + 24, clientY: b.top + b.height / 2, target: el, preventDefault() {}, stopPropagation() {} };
      return rowMenu(at as unknown as MouseEvent, rows[cursor], cursor);
    }
    rowMenu(e, undefined, -1);
  };

  return (
    <div className="pv-gitlog__fwrap" data-files-list={follow ? "dialog" : "pane"}>
      <div className="pv-gitlog__fhead" onContextMenu={(e) => openMenu(e, filesListMenu({ flat, setFlat, expandAll, collapseAll }))}>
        <span data-files-title="" title={filesTitle(files.length, total)}>
          <b>{countFiles(total && total > files.length ? total : files.length)}</b>
          {!!total && total > files.length && ` first ${files.length.toLocaleString("en-US")} shown`}
        </span>
        <span className="pv-gitlog__fswitch">
          <SegmentedControl look="line" label="Files as" value={flat ? "flat" : "tree"} options={[{ value: "tree", label: "Tree" }, { value: "flat", label: "Flat" }]} onValueChange={(v) => setFlat(v === "flat")} />
        </span>
      </div>
      <div
        ref={list}
        className="pv-gitlog__flist"
        role={flat ? "list" : "tree"}
        aria-label="Changed files"
        tabIndex={0}
        data-menu=""
        aria-activedescendant={rows[cursor] ? `${idBase}-${cursor}` : undefined}
        style={{ ["--gl-trow" as string]: `${rowH}px` }}
        onKeyDown={onKey}
        onContextMenu={onListMenu}
      >
        <div data-empty="" style={{ minHeight: "100%" }}>
          {!files.length && (
            <p className="pv-gitlog__empty" data-empty="">
              No files changed (an empty commit).
            </p>
          )}
          <div data-empty="" style={{ height: win.top }} />
          {rows.slice(win.start, win.end).map((r, k) => {
            const i = win.start + k;
            const pad = 10 + (r.kind === "outside" ? 0 : r.depth * 14);
            const common = {
              id: `${idBase}-${i}`,
              "data-menu": "",
              "data-cursor": i === cursor || undefined,
              tabIndex: -1,
              className: "pv-gitlog__frow",
              // the list keeps the focus (aria-activedescendant), never the row
              onMouseDown: (e: MouseEvent) => (e.preventDefault(), list.current?.focus({ preventScroll: true })),
              onClick: () => activate(i),
              onContextMenu: (e: MouseEvent) => (setCursor(i), rowMenu(e, r, i)),
            };
            if (r.kind === "outside")
              return (
                <div key="outside" {...common} role={flat ? "listitem" : "treeitem"} aria-expanded={r.open} data-outside-head="" style={{ paddingLeft: 10 }}>
                  {r.open ? <IconChevronDown size={12} /> : <IconChevronRight size={12} />}
                  Outside this project ({r.count})
                </div>
              );
            if (r.kind === "dir")
              return (
                <div key={`d:${r.path}`} {...common} role="treeitem" aria-level={r.depth + 1} aria-expanded={r.open} aria-selected={false} data-dir={r.path} style={{ paddingLeft: pad }}>
                  {r.open ? <IconChevronDown size={12} /> : <IconChevronRight size={12} />}
                  <IconFolder size={12} />
                  <span className="pv-gitlog__fname">{r.label}</span>
                </div>
              );
            const f = r.file;
            return (
              <div
                key={`f:${f.path}`}
                {...common}
                role={flat ? "listitem" : "treeitem"}
                aria-level={flat ? undefined : r.depth + 1}
                aria-selected={f.path === picked}
                data-file={f.path}
                data-outside={f.outside || undefined}
                style={{ paddingLeft: pad + 14 }}
                title={f.from ? `${f.from} → ${f.path}` : f.path}
                onDoubleClick={() => onOpen(f.path, rowEl(i))}
              >
                <IconFile size={13} />
                <span className="pv-gitlog__fname" data-change={FILE_TONE[f.status]}>{f.status === "renamed" && f.from ? `${flat ? f.from : f.from.slice(f.from.lastIndexOf("/") + 1)} → ${r.label}` : r.label}</span>
                <span className="pv-gitlog__fnums">
                  {f.additions > 0 && <span data-t="add">+{f.additions}</span>} {f.deletions > 0 && <span data-t="del">−{f.deletions}</span>}
                </span>
                <span className="pv-gitlog__fletter" data-s={f.status}>
                  {LETTER[f.status]}
                </span>
              </div>
            );
          })}
          <div data-empty="" style={{ height: win.bottom }} />
        </div>
      </div>
    </div>
  );
}

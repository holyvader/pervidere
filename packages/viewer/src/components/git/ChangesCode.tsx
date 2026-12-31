import { FILE_TONE as TONE } from "../../lib/changesList.ts";
import { Spinner } from "@pervidere/design-system";
import { IconChevronDown, IconChevronRight, IconFile } from "@pervidere/design-system/icons";
import type { GitStatusFile, GraphNode, ReviewThread } from "@pervidere/schema";
import { Fragment, useContext, useEffect, useMemo, useRef, useState } from "react";
import { copyText, groups } from "../menus/menuParts.ts";
import { ReviewThreadView } from "../review/ReviewThreads.tsx";
import { type CodeReview, CodeReviewContext } from "./codeReview.ts";
import type { DraftComment, LineComment } from "../../lib/review.ts";
import { type ChangesScope, isLockFile } from "../../lib/allChanges.ts";
import { fetchSource } from "../../lib/api.ts";
import { useDiskVersion } from "../../lib/diskFiles.ts";
import { type DiffLine, diffLines, firstRows, foldUnchanged } from "../../lib/lineDiff.ts";
import { type NodeDiff, useColoured } from "../../lib/nodeDiff.ts";
import { plural } from "../../lib/text.ts";
import { InlineRow } from "../DiffCode.tsx";
import { lineWords, useChangesCov } from "./changesCoverage.ts";
import "../nodeDiff.css";
import { openMenu } from "../../lib/menuHost.ts";
import { isEditable, selectedTextAt, selectionGroup } from "../menus/textMenu.tsx";

/*
 * Show all changes → Code: the changed files' diffs, read only, each file in its own rounded box
 * (header: name, folder, + / −, status), unchanged lines folded. Always every file: a pick scrolls to
 * its file, an element's lines (unfolded, marked, its own + / − in the header) or a removed
 * declaration's deleted lines. The file at the top of the scroll is reported (`onVisible`) so the
 * list can mark it. A file's header picks that file in the dialog (it never leaves it); its arrow
 * collapses it, a lock file starts collapsed, a pick opens it. A long diff starts with its first
 * `FIRST_LINES` lines and a Show all under them. The texts
 * are read from git (then) and the disk (now), read only.
 */


/** Lines of a file drawn at first (contract IDE-173). */
export const FIRST_LINES = 300;

/** The files collapsed or opened by hand (path → collapsed); the others are as they start. */
export type FileFolds = ReadonlyMap<string, boolean>;

/** Where a diff row is, for comments: the head's line, or the base's for a removed one. */
const placeOf = (l: DiffLine): { side: "new" | "old"; line: number } => (l.type === "del" ? { side: "old", line: l.a } : { side: "new", line: l.b });
const placeKey = (side: "new" | "old", line: number) => `${side}:${line}`;

const NO_FOLDS: FileFolds = new Map();
const LETTER: Record<GitStatusFile["status"], string> = { modified: "M", added: "A", untracked: "A", deleted: "D", renamed: "R" };
const baseName = (p: string) => p.slice(p.lastIndexOf("/") + 1);
const dirName = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
/** A text's lines: a final newline ends the last line, it doesn't start an empty one. */
const split = (t: string) => {
  const lines = t.replace(/\r/g, "").split("\n");
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  return lines;
};

/** A file's diff, then (HEAD or the merge-base) against now. */
async function loadFileDiff(rootDir: string, sha: string, f: GitStatusFile, head: string, whitespace: boolean): Promise<NodeDiff> {
  const isNew = f.status === "added" || f.status === "untracked";
  // a binary side (an image, a font) has no lines to compare: say so (the file list still lists it)
  const text = (r: { text: string; missing?: boolean; binary?: boolean }) => {
    if (r.binary) throw new Error("Not a text file");
    return r.missing ? undefined : r.text;
  };
  const [before, after] = await Promise.all([
    isNew ? Promise.resolve(undefined) : fetchSource(rootDir, sha, f.from ?? f.path).then(text),
    f.status === "deleted" ? Promise.resolve(undefined) : fetchSource(rootDir, head, f.path).then(text),
  ]);
  const lines = diffLines(before === undefined ? [] : split(before), after === undefined ? [] : split(after), 1, 1, whitespace);
  return { lines, before, after, added: lines.filter((l) => l.type === "add").length, removed: lines.filter((l) => l.type === "del").length };
}

/** Only an element's lines (now `from`–`to`), with what was removed inside or right after them. */
function linesWithin(lines: DiffLine[], from: number, to: number): DiffLine[] {
  const out: DiffLine[] = [];
  let lastB = 0;
  for (const l of lines) {
    if (l.type === "del") {
      if (lastB >= from - 1 && lastB <= to) out.push(l);
    } else {
      lastB = l.b;
      if (l.b >= from && l.b <= to) out.push(l);
    }
  }
  return out;
}

export function ChangesCode({
  rootDir,
  sha,
  head,
  files,
  unchanged,
  focus,
  element,
  onPickFile,
  onVisible,
  folds: keptFolds,
  whitespace = false,
}: {
  rootDir: string;
  sha: string;
  /** Where the files are now: "worktree", or the compared head commit. */
  head: string;
  files: GitStatusFile[];
  /** Files that didn't change, picked on the diagram: shown folded to their header until picked or opened. */
  unchanged?: string[];
  focus: ChangesScope;
  element?: GraphNode;
  onPickFile: (path: string) => void;
  onVisible?: (path: string | undefined) => void;
  /** What's collapsed, kept by the window while another of its views is shown. */
  folds?: [FileFolds, (next: FileFolds) => void];
  /** Lines where only whitespace changed are changes too. */
  whitespace?: boolean;
}) {
  const ownFolds = useState<FileFolds>(NO_FOLDS);
  const [folds, setFolds] = keptFolds ?? ownFolds;
  const foldsNow = useRef(folds);
  useEffect(() => {
    foldsNow.current = folds;
  });
  // picked: opened, also when it was collapsed by hand
  const pick = focus.kind === "all" ? "" : `${focus.path}|${focus.kind}|${focus.kind === "el" ? focus.id : focus.kind === "gone" ? focus.name : ""}`;
  const focusFile = focus.kind === "all" ? undefined : focus.path;
  useEffect(() => {
    if (focusFile !== undefined) setFolds(new Map(foldsNow.current).set(focusFile, false));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a new pick opens its file
  }, [pick]);
  const flip = (path: string, collapsed: boolean) => {
    // two at once ("Collapse all files" presses every arrow): each on top of the one before
    foldsNow.current = new Map(foldsNow.current).set(path, collapsed);
    setFolds(foldsNow.current);
  };
  const box = useRef<HTMLDivElement>(null);
  // the file at the top of the scroll
  useEffect(() => {
    const el = box.current;
    if (!el || !onVisible) return;
    let raf = 0;
    const measure = () => {
      raf = 0;
      const top = el.getBoundingClientRect().top + 8;
      const at = [...el.querySelectorAll<HTMLElement>("[data-path]")].find((s) => s.getBoundingClientRect().bottom > top);
      onVisible(at?.dataset.path);
    };
    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(measure);
    };
    measure();
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      el.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(raf);
      onVisible(undefined);
    };
  }, [onVisible, files, unchanged]);
  const focusPath = focus.kind === "all" ? undefined : focus.path;
  // a thread or draft picked in the Comments list: brought into sight once its file is in
  const flash = useContext(CodeReviewContext)?.flash;
  useEffect(() => {
    if (!flash) return;
    const t = setTimeout(() => box.current?.querySelector(`[data-thread="${CSS.escape(flash)}"]`)?.scrollIntoView({ block: "center" }), 250);
    return () => clearTimeout(t);
  }, [flash]);
  // in path order, an unchanged one between the changed
  const rows = useMemo(() => [...files.map((f) => ({ path: f.path, f })), ...(unchanged ?? []).map((path) => ({ path, f: undefined }))].sort((a, b) => a.path.localeCompare(b.path)), [files, unchanged]);
  return (
    <div className="pv-allch__scroll pv-allch__code" aria-label="Code of the changes" ref={box}>
      {rows.map(({ path, f }) =>
        !f ? (
          <PlainFile key={path} rootDir={rootDir} head={head} path={path} focused={focusPath === path} element={element?.filePath === path ? element : undefined} onPick={() => onPickFile(path)} />
        ) : (
        <FileDiff
          key={`${f.path}|${f.status}|${f.additions}/${f.deletions}`}
          rootDir={rootDir}
          sha={sha}
          head={head}
          file={f}
          whitespace={whitespace}
          focused={focusPath === f.path}
          element={element?.filePath === f.path ? element : undefined}
          goneLine={focus.kind === "gone" && focus.path === f.path ? focus.line : undefined}
          collapsed={folds.get(f.path) ?? (isLockFile(f.path) && focusPath !== f.path)}
          onCollapse={(c) => flip(f.path, c)}
          onPick={() => {
            flip(f.path, false);
            onPickFile(f.path);
          }}
        />
        ),
      )}
    </div>
  );
}

/** An unchanged file: its header, its text (read only) once opened or picked; an element's lines marked. */
function PlainFile({ rootDir, head, path, focused, element, onPick }: { rootDir: string; head: string; path: string; focused: boolean; element?: GraphNode; onPick: () => void }) {
  const [opened, setOpened] = useState(false);
  const open = opened || focused;
  const disk = useDiskVersion(rootDir, path, head);
  // (`disk`: the version read, so a change on disk reads it again)
  const [state, setState] = useState<{ diff?: NodeDiff; error?: string; disk: number }>();
  const read = state?.disk === disk;
  useEffect(() => {
    if (!open || read) return;
    let live = true;
    fetchSource(rootDir, head, path)
      .then((r) => {
        if (!live) return;
        if (r.missing || r.binary) return setState({ disk, error: r.binary ? "Not a text file." : "Not in this commit." });
        const lines = diffLines(split(r.text), split(r.text));
        setState({ disk, diff: { lines, before: r.text, after: r.text, added: 0, removed: 0 } });
      })
      .catch((e: Error) => live && setState({ disk, error: e.message }));
    return () => {
      live = false;
    };
  }, [open, read, disk, rootDir, head, path]);
  const coloured = useColoured(state?.diff);
  const lines = useMemo(() => state?.diff?.lines ?? [], [state]);
  const from = element?.loc?.line;
  const to = element?.endLine ?? from;
  const section = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!focused || !state) return;
    const target = section.current?.querySelector("[data-mark]") ?? section.current;
    target?.scrollIntoView({ block: target === section.current ? "start" : "center" });
  }, [focused, state, element]);
  return (
    <section className="pv-allch__file" aria-label={path} data-path={path} data-focus={focused || undefined} data-unchanged="" ref={section}>
      <button type="button" className="pv-allch__file-head" data-m-file={path} title={`${path} · unchanged · pick this file`} onClick={() => (focused ? setOpened((o) => !o) : (setOpened(true), onPick()))}>
        <IconFile size={14} />
        <span className="pv-allch__file-name">{baseName(path)}</span>
        <span className="pv-allch__file-dir">{dirName(path)}</span>
        {element && <span className="pv-allch__file-el">· {element.name}</span>}
        <span className="pv-scm__counts pv-allch__file-dir">unchanged</span>
      </button>
      {open &&
        (!state ? (
          <div className="pv-allch__file-note">
            <Spinner size="xs" /> Reading…
          </div>
        ) : state.error ? (
          <div className="pv-allch__file-note">{state.error}</div>
        ) : (
          <div className="pv-cdiff pv-allch__file-code" data-mode="inline">
            <table>
              <tbody>
                {lines.map((l, k) => (
                  <InlineRow key={k} line={l} coloured={coloured} mark={from !== undefined && l.type !== "del" && l.b >= from && l.b <= (to ?? from)} />
                ))}
              </tbody>
            </table>
          </div>
        ))}
    </section>
  );
}

/** The rows a pick marks: an element's lines (now) with what was removed inside them, or the deleted run starting at a removed declaration's old line. */
function markedRows(lines: DiffLine[], element?: GraphNode, goneLine?: number): Set<number> {
  const out = new Set<number>();
  if (element?.loc && element.endLine) {
    const within = new Set(linesWithin(lines, element.loc.line, element.endLine));
    lines.forEach((l, i) => within.has(l) && out.add(i));
  } else if (goneLine !== undefined) {
    const start = lines.findIndex((l) => l.type === "del" && l.a === goneLine);
    for (let i = start; start >= 0 && i < lines.length && lines[i]!.type === "del"; i++) out.add(i);
  }
  return out;
}

/**
 * Scrolls to a pick and keeps it there while the files above it are still being read (the window opened
 * at a file: they grow and push it away), for 2 s at most or until the user moves.
 */
function keepInPlace(target: Element, block: "start" | "center"): () => void {
  const go = () => target.scrollIntoView({ block });
  go();
  const box = target.closest(".pv-allch__code");
  if (!box) return () => undefined;
  const sizes = new ResizeObserver(go);
  for (const el of box.children) sizes.observe(el);
  const moves = ["wheel", "pointerdown", "keydown", "touchstart"] as const;
  const stop = () => {
    clearTimeout(timer);
    sizes.disconnect();
    for (const m of moves) window.removeEventListener(m, stop, true);
  };
  const timer = setTimeout(stop, 2000);
  for (const m of moves) window.addEventListener(m, stop, { capture: true, passive: true });
  return stop;
}

function FileDiff({ rootDir, sha, head, file: f, whitespace, focused, element, goneLine, collapsed, onCollapse, onPick }: { rootDir: string; sha: string; head: string; file: GitStatusFile; whitespace: boolean; focused: boolean; element?: GraphNode; goneLine?: number; collapsed: boolean; onCollapse: (collapsed: boolean) => void; onPick: () => void }) {
  const [state, setState] = useState<{ diff?: NodeDiff; error?: string }>();
  // every line of the file, or every changed one with its context past the first 300
  const [showAll, setShowAll] = useState(false);
  const [whole, setWhole] = useState(false);
  const disk = useDiskVersion(rootDir, f.path, head);
  // a collapsed file is read once it's opened (a lock file is long)
  const [seen, setSeen] = useState(!collapsed);
  if (!collapsed && !seen) setSeen(true);
  useEffect(() => {
    if (!seen) return;
    let live = true;
    loadFileDiff(rootDir, sha, f, head, whitespace)
      .then((diff) => live && setState({ diff }))
      .catch((e: Error) => live && setState({ error: e.message }));
    return () => {
      live = false;
    };
  }, [rootDir, sha, head, f, disk, seen, whitespace]);
  const coloured = useColoured(state?.diff);
  const lines = useMemo(() => state?.diff?.lines ?? [], [state]);
  const marked = useMemo(() => markedRows(lines, element, goneLine), [lines, element, goneLine]);
  const review = useContext(CodeReviewContext);
  // the window's Coverage switch (F17): each new-side row's mark, ⚠ on changed lines that didn't fully run
  const covLines = useChangesCov()?.lines.get(f.path);
  const covOf = (l: DiffLine) => {
    if (l.type === "del") return undefined;
    const m = covLines?.get(l.b);
    return m ? { ...m, title: m.risk ? `⚠ ${lineWords(f.path, l.b, m)}: changed and not fully run` : lineWords(f.path, l.b, m) } : undefined;
  };
  // this file's threads and drafts by where they are (threads on lines the code moved past: at the top)
  const { at, loose } = useMemo(() => reviewPlaces(review, f), [review, f]);
  const [composing, setComposing] = useState<string>();
  // an element's lines stay unfolded (with the usual context around them), and so do lines with comments
  const { parts, hidden } = useMemo(() => {
    const rows = lines.map((line, i) => ({ line, mark: marked.has(i) }));
    const need = (r: { line: DiffLine; mark: boolean }) => {
      const p = placeOf(r.line);
      const k = placeKey(p.side, p.line);
      return r.mark || at.has(k) || composing === k;
    };
    if (showAll) return { parts: [{ type: "rows" as const, rows }], hidden: 0 };
    const folded = foldUnchanged(rows, (r) => r.line.type !== "same" || need(r));
    return whole ? { parts: folded, hidden: 0 } : firstRows(folded, FIRST_LINES, need);
  }, [lines, marked, showAll, whole, at, composing]);
  const own = useMemo(() => {
    if (!element) return undefined;
    let add = 0;
    let del = 0;
    marked.forEach((i) => (lines[i]!.type === "add" ? add++ : lines[i]!.type === "del" && del++));
    return { add, del };
  }, [element, marked, lines]);
  // picked: brought into sight once its diff is in (the element's lines or the removed ones, else its header)
  const section = useRef<HTMLElement>(null);
  const loaded = !!state;
  useEffect(() => {
    if (!focused || !loaded || collapsed) return;
    const target = section.current?.querySelector("[data-mark]") ?? section.current;
    return target ? keepInPlace(target, target === section.current ? "start" : "center") : undefined;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a pick is brought into sight, not a file opened by its arrow
  }, [focused, loaded, element, goneLine]);
  const comments = loose.length + [...at.values()].reduce((n, x) => n + x.threads.length + x.drafts.length, 0);
  return (
    <section className="pv-allch__file" aria-label={f.path} data-path={f.path} data-focus={focused || undefined} data-collapsed={collapsed || undefined} ref={section}>
      <div className="pv-allch__file-bar" data-m-file={f.path}>
      <button type="button" className="pv-allch__file-fold" data-menu="" aria-expanded={!collapsed} aria-label={`${collapsed ? "Expand" : "Collapse"} ${baseName(f.path)}`} title={collapsed ? "Expand" : "Collapse"} onClick={() => onCollapse(!collapsed)}>
        {collapsed ? <IconChevronRight size={14} /> : <IconChevronDown size={14} />}
      </button>
      <button type="button" className="pv-allch__file-head" data-menu="" title={`${f.path}${f.from ? ` (from ${f.from})` : ""} · pick this file`} onClick={onPick}>
        <IconFile size={14} />
        <span className="pv-allch__file-name" data-change={TONE[f.status]}>
          {baseName(f.path)}
        </span>
        <span className="pv-allch__file-dir">{f.from && f.status === "renamed" ? `← ${f.from}` : dirName(f.path)}</span>
        {element && (
          <span className="pv-allch__file-el">
            · {element.name}
            {own && (own.add > 0 || own.del > 0) && (
              <>
                {" "}
                {own.add > 0 && <span className="pv-scm__add">+{own.add}</span>} {own.del > 0 && <span className="pv-scm__del">−{own.del}</span>}
              </>
            )}
          </span>
        )}
        {collapsed && comments > 0 && <span className="pv-allch__file-dir">· {comments} {plural(comments, "comment", { word: true })}</span>}
        <span className="pv-scm__counts">
          {f.additions > 0 && <span className="pv-scm__add">+{f.additions}</span>}
          {f.deletions > 0 && <span className="pv-scm__del">−{f.deletions}</span>}
        </span>
        <span className="pv-tree__change pv-scm__letter" data-change={TONE[f.status]}>
          {LETTER[f.status]}
        </span>
      </button>
      </div>
      {!collapsed && review && loose.length > 0 && (
        <div className="pv-allch__file-loose">
          {loose.map((t) => (
            <ReviewThreadView key={t.id} thread={t} where actions={review.actions} flash={review.flash === t.id} />
          ))}
        </div>
      )}
      {collapsed ? null : !state ? (
        <div className="pv-allch__file-note">
          <Spinner size="xs" /> Reading…
        </div>
      ) : state.error ? (
        <div className="pv-allch__file-note">{state.error}</div>
      ) : !lines.length ? (
        <div className="pv-allch__file-note">{f.status === "deleted" ? "Deleted (it was empty)." : "No line changes (whitespace or mode only)."}</div>
      ) : (
        <div className="pv-cdiff pv-allch__file-code" data-mode="inline">
          <table>
            <tbody>
              {parts.map((p, i) =>
                p.type === "fold" ? (
                  <tr key={i} className="pv-cdiff__fold">
                    <td colSpan={4}>
                      <button type="button" onClick={() => setShowAll(true)} title="Show every line of the file">
                        ⋯ {p.count} unchanged {plural(p.count, "line", { word: true })}
                      </button>
                    </td>
                  </tr>
                ) : (
                  <Fragment key={i}>
                    {p.rows.map((r, k) => {
                      if (!review) return <InlineRow key={k} line={r.line} coloured={coloured} mark={r.mark} cov={covOf(r.line)} />;
                      const pl = placeOf(r.line);
                      const key = placeKey(pl.side, pl.line);
                      const here = at.get(key);
                      return (
                        <Fragment key={k}>
                          <InlineRow
                            line={r.line}
                            coloured={coloured}
                            mark={r.mark}
                            cov={covOf(r.line)}
                            gutter={
                              <button type="button" className="pv-cdiff__add" aria-label={`Comment on line ${pl.line}${pl.side === "old" ? " (base)" : ""}`} title="Comment on this line" onClick={() => setComposing(key)}>
                                +
                              </button>
                            }
                          />
                          {(here || composing === key) && (
                            <tr className="pv-cdiff__thread">
                              <td colSpan={4}>
                                <div className="pv-cdiff-elsewhere">
                                  {here?.threads.map((t) => <ReviewThreadView key={t.id} thread={t} actions={review.actions} flash={review.flash === t.id} />)}
                                  {here?.drafts.map((d) => <DraftView key={d.id} draft={d} review={review} flash={review.flash === d.id} />)}
                                  {composing === key && <NewComment file={f} side={pl.side} line={pl.line} review={review} onDone={() => setComposing(undefined)} />}
                                </div>
                              </td>
                            </tr>
                          )}
                        </Fragment>
                      );
                    })}
                  </Fragment>
                ),
              )}
              {hidden > 0 && (
                <tr className="pv-cdiff__fold pv-cdiff__rest">
                  <td colSpan={4}>
                    <button type="button" onClick={() => setWhole(true)} title="Show the rest of this file's diff">
                      Show all · {hidden.toLocaleString("en")} more {plural(hidden, "line", { word: true })}
                    </button>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/** A file's threads and drafts by line (`side:line`); threads with no line (outdated): `loose`. */
function reviewPlaces(review: CodeReview | undefined, f: GitStatusFile): { at: Map<string, { threads: ReviewThread[]; drafts: DraftComment[] }>; loose: ReviewThread[] } {
  const at = new Map<string, { threads: ReviewThread[]; drafts: DraftComment[] }>();
  const loose: ReviewThread[] = [];
  if (!review) return { at, loose };
  const get = (k: string) => at.get(k) ?? (at.set(k, { threads: [], drafts: [] }), at.get(k)!);
  for (const t of review.threads) {
    if (t.path !== f.path && t.path !== f.from) continue;
    if (t.line === undefined || t.outdated) loose.push(t);
    else get(placeKey(t.side, t.line)).threads.push(t);
  }
  for (const d of review.drafts) if (d.file === f.path) get(placeKey(d.side, d.line)).drafts.push(d);
  return { at, loose };
}

/** A new comment on a line: kept for the review (Submit review) or posted now. */
function NewComment({ file: f, side, line, review, onDone }: { file: GitStatusFile; side: "new" | "old"; line: number; review: CodeReview; onDone: () => void }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const c: LineComment = { file: f.path, ...(f.from ? { from: f.from } : {}), line, side, body: text };
  const go = async (now: boolean) => {
    if (!text.trim()) return;
    setBusy(true);
    setError(undefined);
    try {
      await review.add(c, now);
      onDone();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="pv-thread" data-draft="">
      <div className="pv-thread__head">
        <span className="pv-thread__where">
          {f.path}:{line}
          {side === "old" ? " (base)" : ""}
        </span>
      </div>
      <textarea
        className="pv-thread__input"
        aria-label="New comment"
        placeholder="Leave a comment (⌘Enter adds it to the review)"
        rows={3}
        autoFocus
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void go(e.shiftKey);
          if (e.key === "Escape") {
            e.stopPropagation();
            onDone();
          }
        }}
      />
      {error && (
        <div className="pv-thread__error" role="alert">
          {error}
        </div>
      )}
      <div className="pv-thread__actions">
        <button type="button" className="pv-thread__btn" data-primary="" disabled={!text.trim() || busy} onClick={() => void go(false)} title="Kept with the review: sent together by Submit review">
          Add to review
        </button>
        <button type="button" className="pv-thread__btn" disabled={!text.trim() || busy} onClick={() => void go(true)} title="Posted on the request now, on its own (⇧⌘Enter)">
          {busy ? "Posting…" : "Comment now"}
        </button>
        <button type="button" className="pv-thread__btn" onClick={onDone}>
          Cancel
        </button>
      </div>
    </div>
  );
}

/** A draft kept for the review: edit or delete it (Claude's suggestions are marked until edited). */
function DraftView({ draft: d, review, flash }: { draft: DraftComment; review: CodeReview; flash?: boolean }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(d.body);
  return (
    <article
      className="pv-thread"
      data-draft=""
      data-flash={flash || undefined}
      data-thread={d.id}
      onContextMenu={(e) => {
        if (isEditable(e.target)) return;
        openMenu(e, () =>
          groups(
            selectionGroup(selectedTextAt(e.target)),
            [
              { type: "item", value: "edit", label: "Edit", disabled: editing, onSelect: () => setEditing(true) },
              { type: "item", value: "copy", label: "Copy comment", onSelect: () => copyText(d.body, "the comment") },
            ],
            [{ type: "item", value: "delete", label: "Delete draft", onSelect: () => review.removeDraft(d.id) }],
          ),
        );
      }}
    >
      <header className="pv-thread__head">
        <span className="pv-thread__state" data-state={d.fromClaude ? "claude" : "draft"}>
          {d.fromClaude ? "Assistant's suggestion" : "Pending"}
        </span>
        <span className="pv-thread__where">not posted yet: Submit review sends it</span>
      </header>
      {editing ? (
        <textarea className="pv-thread__input" aria-label="Edit comment" rows={3} autoFocus value={text} onChange={(e) => setText(e.target.value)} />
      ) : (
        <div className="pv-thread__body">{d.body}</div>
      )}
      <div className="pv-thread__actions">
        {editing ? (
          <>
            <button
              type="button"
              className="pv-thread__btn"
              data-primary=""
              disabled={!text.trim()}
              onClick={() => {
                review.editDraft(d.id, text);
                setEditing(false);
              }}
            >
              Save
            </button>
            <button type="button" className="pv-thread__btn" onClick={() => (setText(d.body), setEditing(false))}>
              Cancel
            </button>
          </>
        ) : (
          <button type="button" className="pv-thread__btn" onClick={() => setEditing(true)}>
            Edit
          </button>
        )}
        <button type="button" className="pv-thread__btn" onClick={() => review.removeDraft(d.id)}>
          Delete
        </button>
      </div>
    </article>
  );
}

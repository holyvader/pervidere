import { Button, EmptyState } from "@pervidere/design-system";
import { IconFilter, IconHistory } from "@pervidere/design-system/icons";
import type { GitCommit, GitRequest } from "@pervidere/schema";
import { type KeyboardEvent, type MouseEvent, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { openAllChanges } from "../../lib/compareDialog.ts";
import { LANE_PITCH } from "../../lib/gitGraph.ts";
import { clearFilter, clearFilters, goToCommit, loadMore, loadToEnd, markUserInput, moveCursor, select, useGitLog } from "../../lib/gitLog.ts";
import { fullDate, hasFilters, inLogOrder, LOADED_MAX, PREFETCH_ROWS, shortDate, shortSha } from "../../lib/gitLogModel.ts";
import { useGitStatus } from "../../lib/gitStatus.ts";
import { readSetting, usePersistentState, writeSetting } from "../../lib/settings.ts";
import { rowHeight, scrollToRow, useRowHeight, useWindow } from "../../lib/useWindow.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { copyText } from "../menus/menuParts.ts";
import { CAP_TEXT, capRowMenu, childOf, columnHeaderMenu, commitMenu, emptyLogMenu, headerMenu, newCommitsMenu, panelHooks, uncommittedMenu } from "./gitLogMenus.tsx";
import { GraphCell, UncommittedCell } from "./GraphCell.tsx";
import { type LogColumn, type LogColumns, logColumns, rowId, rowName } from "./gitLogView.ts";
import { RefChips } from "./RefChips.tsx";

/*
 * The log (spec F4): a virtualised grid of commits, newest first, the graph in the
 * subject column, the ref pills after the subject. One focus target (the grid) with a roving aria-activedescendant: rows leave the
 * DOM as they scroll. Keys: ↑ ↓ PageUp PageDown Home End (⇧ extends), ⌘-click toggles, ← → child /
 * parent, Enter the Commit pane, ⌘C full hashes. Every key it handles is stopped (A14).
 */

const COLS_KEY = "pervidere.gitLog.cols";
const HIDDEN_KEY = "pervidere.gitLog.hiddenCols";
const DEFAULT_COLS = { author: 132, date: 92 };
const MIN_COLS = { author: 72, date: 64 };
const HASH_W = 72;

type Line = { kind: "uncommitted"; files: number } | { kind: "commit"; i: number } | { kind: "loading" } | { kind: "cap" };


export function LogTable() {
  const commits = useGitLog((s) => s.commits);
  const rows = useGitLog((s) => s.rows);
  const more = useGitLog((s) => s.more);
  const pageLoading = useGitLog((s) => s.pageLoading);
  const selected = useGitLog((s) => s.selected);
  const cursor = useGitLog((s) => s.cursor);
  const filtered = useGitLog((s) => s.filtered);
  const filters = useGitLog((s) => s.filters);
  const jump = useGitLog((s) => s.jump);
  const head = useGitLog((s) => s.refs?.head?.sha);
  const dir = useGitLog((s) => s.dir);
  const requests = useGitLog((s) => s.requests?.requests);
  const newOnTop = useGitLog((s) => s.newOnTop);
  // the Changes store's files, when it's of this project (A27)
  const dirty = useGitStatus((s) => (dir && s.dir === dir ? (s.status?.files.length ?? 0) : 0));
  const [cols, setCols] = useState<{ author: number; date: number; graph?: number }>(() => ({ ...DEFAULT_COLS, ...readSetting<Partial<typeof DEFAULT_COLS> & { graph?: number }>(COLS_KEY, {}) }));
  const [hidden, setHidden] = usePersistentState<LogColumn[]>(HIDDEN_KEY, []);
  const [hl, setHl] = useState<number>();
  const ref = useRef<HTMLDivElement>(null);
  const rowH = useRowHeight();

  const lines = useMemo<Line[]>(() => {
    const out: Line[] = [];
    if (dirty > 0 && !hasFilters(filters)) out.push({ kind: "uncommitted", files: dirty });
    for (let i = 0; i < commits.length; i++) out.push({ kind: "commit", i });
    if (commits.length >= LOADED_MAX) out.push({ kind: "cap" });
    else if (more && pageLoading) out.push({ kind: "loading" });
    return out;
  }, [commits.length, dirty, filters, more, pageLoading]);
  const offset = lines[0]?.kind === "uncommitted" ? 1 : 0;
  const win = useWindow(ref, lines.length, rowH);

  // the graph column: as wide as the widest row so far, up to 12 lanes (then a fade; drag for more)
  const maxLanes = useMemo(() => rows.reduce((m, r) => Math.max(m, r.width), 1), [rows]);
  const graphW = cols.graph ?? Math.min(maxLanes, 12) * LANE_PITCH + 6;
  const fade = cols.graph === undefined && maxLanes > 12;

  // the grid's own width (its scrollbar not counted) and that scrollbar's: header and rows are laid
  // out from it (logColumns), so they line up whatever the font, the text size or the scrollbars
  const [box, setBox] = useState({ w: 0, sb: 0 });
  const hasGrid = lines.length > 0 || pageLoading;
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setBox((b) => (b.w === el.clientWidth && b.sb === el.offsetWidth - el.clientWidth ? b : { w: el.clientWidth, sb: el.offsetWidth - el.clientWidth }));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [hasGrid]);
  // the hash is 7 mono characters: its column follows the text size (it was a fixed 72 px)
  const shownCols = logColumns(box.w || 800, graphW, cols, Math.round(rowHeight(HASH_W)), hidden);

  // the next page when the window comes within PREFETCH_ROWS of the loaded end (F4)
  useEffect(() => {
    if (more && !pageLoading && commits.length - (win.end - offset) < PREFETCH_ROWS) void loadMore();
  }, [win.end, commits.length, more, pageLoading, offset]);

  // scroll anchoring (D8): rows inserted above keep the first visible row where it was
  const prev = useRef({ commits, offset });
  useLayoutEffect(() => {
    const el = ref.current;
    const was = prev.current;
    prev.current = { commits, offset };
    if (!el || was.commits === commits || el.scrollTop <= 0) return;
    const first = Math.floor(el.scrollTop / rowH);
    const sha = was.commits[first - was.offset]?.sha;
    const i = sha ? commits.findIndex((c) => c.sha === sha) : -1;
    if (i >= 0) el.scrollTop = (i + offset) * rowH + (el.scrollTop - first * rowH);
  }, [commits, offset, rowH]);

  // a jump (Go to, a parent link): the row centred
  useEffect(() => {
    const el = ref.current;
    if (!jump || !el) return;
    const i = useGitLog.getState().index.get(jump.sha);
    if (i === undefined) return;
    const top = scrollToRow(i + offset, el.scrollTop, el.clientHeight, rowH, true);
    if (top !== undefined) el.scrollTop = top;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jump]);

  const reveal = (sha: string) => {
    const el = ref.current;
    const i = useGitLog.getState().index.get(sha);
    if (!el || i === undefined) return;
    const top = scrollToRow(i + offset, el.scrollTop, el.clientHeight, rowH);
    if (top !== undefined) el.scrollTop = top;
  };
  const step = (delta: number, extend: boolean) => {
    moveCursor(delta, extend);
    const c = useGitLog.getState().cursor;
    if (c) reveal(c);
  };
  const jumpTo = async (sha: string | undefined) => {
    if (sha && (await goToCommit(sha))) reveal(sha);
  };

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    markUserInput();
    const mod = e.metaKey || e.ctrlKey;
    const page = Math.max(1, Math.floor((ref.current?.clientHeight ?? 240) / rowH) - 1);
    const s = useGitLog.getState();
    const handled = () => {
      e.preventDefault();
      e.stopPropagation();
    };
    if (e.key === "ArrowDown" && !mod) return handled(), step(1, e.shiftKey);
    if (e.key === "ArrowUp" && !mod) return handled(), step(-1, e.shiftKey);
    if (e.key === "PageDown") return handled(), step(page, e.shiftKey);
    if (e.key === "PageUp") return handled(), step(-page, e.shiftKey);
    if (e.key === "Home") return handled(), step(-s.commits.length, e.shiftKey);
    if (e.key === "End") {
      handled();
      step(s.commits.length, e.shiftKey);
      // End keeps loading pages to the cap (F4.3), awaiting each one; the cursor follows the new last
      // row while it stays on the last one (an arrow key or a click meanwhile ends the loop)
      let last = useGitLog.getState().cursor;
      void loadToEnd(() => {
        if (useGitLog.getState().cursor !== last) return false;
        step(useGitLog.getState().commits.length, e.shiftKey);
        last = useGitLog.getState().cursor;
      });
      return;
    }
    if (e.key === "ArrowRight" && !mod && s.cursor) return handled(), void jumpTo(s.commits[s.index.get(s.cursor) ?? -1]?.parents[0]);
    if (e.key === "ArrowLeft" && !mod && s.cursor) return handled(), void jumpTo(childOf(s.cursor));
    if (e.key === " " && mod && s.cursor) return handled(), select(s.cursor, "toggle");
    if (e.key === "Enter") {
      handled();
      if (!s.selected.length && dirty > 0 && offset) return openAllChanges();
      return panelHooks.focusDetails?.();
    }
    if (mod && e.key.toLowerCase() === "c" && !e.shiftKey && !e.altKey && !window.getSelection()?.toString()) {
      if (!s.selected.length) return;
      handled();
      // full hashes, newest first, one per line (Q2)
      const shas = inLogOrder(s.index, s.selected);
      copyText(shas.join("\n"), shas.length === 1 ? "the hash" : `${shas.length} hashes`);
    }
  };

  const onRowClick = (e: MouseEvent, sha: string) => {
    ref.current?.focus({ preventScroll: true });
    select(sha, e.metaKey || e.ctrlKey ? "toggle" : e.shiftKey ? "range" : "single");
  };
  const onRowMenu = (e: MouseEvent, sha: string) => {
    if (!useGitLog.getState().selected.includes(sha)) select(sha);
    openMenu(e, () => commitMenu(useGitLog.getState().selected.length ? inLogOrder(useGitLog.getState().index, useGitLog.getState().selected) : [sha]));
  };
  // the grid itself: ⇧F10 (the selected row's menu at its rect, A12), else the panel's
  const onGridMenu = (e: MouseEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget && !(e.target as HTMLElement).hasAttribute("data-empty")) return;
    const s = useGitLog.getState();
    const sha = s.cursor && s.selected.includes(s.cursor) ? s.cursor : s.selected[0];
    if (e.target === e.currentTarget && sha) {
      reveal(sha);
      const r = document.getElementById(rowId(sha))?.getBoundingClientRect();
      e.preventDefault();
      e.stopPropagation();
      const at = new globalThis.MouseEvent("contextmenu", { clientX: r ? r.left + 24 : e.clientX, clientY: r ? r.top + r.height / 2 : e.clientY });
      return openMenu(at, commitMenu(inLogOrder(s.index, s.selected)));
    }
    openMenu(e, headerMenu());
  };

  const resizeCol = (key: "author" | "date" | "graph", startX: number, startW: number, el: HTMLElement, pointer: number) => {
    el.setPointerCapture(pointer);
    el.dataset.dragging = "";
    const dir = key === "graph" ? 1 : -1;
    const move = (ev: PointerEvent) => setCols((c) => ({ ...c, [key]: Math.max(key === "graph" ? 20 : MIN_COLS[key], Math.round(startW + dir * (ev.clientX - startX))) }));
    // ends on pointerup, and on a cancel or a lost capture too (touch, a window switch: code review N9)
    const up = () => {
      delete el.dataset.dragging;
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      el.removeEventListener("lostpointercapture", up);
      setCols((c) => {
        writeSetting(COLS_KEY, { author: c.author, date: c.date, ...(c.graph !== undefined ? { graph: c.graph } : {}) });
        return c;
      });
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
    el.addEventListener("lostpointercapture", up);
  };
  const resetCols = () => {
    setCols({ ...DEFAULT_COLS });
    writeSetting(COLS_KEY, undefined);
  };

  const requestsAt = useMemo(() => requestsBySha(requests), [requests]);
  const cursorRow = cursor ? rowId(cursor) : undefined;
  const sel = useMemo(() => new Set(selected), [selected]);
  const headCol = head !== undefined ? rows[useGitLog.getState().index.get(head) ?? -1]?.col : undefined;
  const now = Date.now();

  if (!lines.length && !pageLoading)
    return (
      <div className="pv-gitlog__state" data-no-match="" onContextMenu={(e) => openMenu(e, emptyLogMenu())}>
        {filters.file && filters.follow ? (
          <EmptyState icon={<IconHistory />} title="No commits changed this file yet">
            <Button size="xs" variant="outline" onClick={() => clearFilter("file")}>
              Clear the filter
            </Button>
          </EmptyState>
        ) : (
          <EmptyState icon={<IconFilter />} title="No commits match" description="Nothing in this history matches the filters.">
            <Button size="xs" variant="outline" onClick={clearFilters}>
              Clear all
            </Button>
          </EmptyState>
        )}
      </div>
    );

  return (
    <>
      <div role="row" className="pv-gitlog__cols" style={{ paddingRight: box.sb }} onContextMenu={(e) => openMenu(e, columnHeaderMenu(resetCols, hidden, (c) => setHidden(hidden.includes(c) ? hidden.filter((x) => x !== c) : [...hidden, c])))}>
        <div role="columnheader" className="pv-gitlog__col pv-gitlog__col--subject" style={{ flex: 1, minWidth: 0, paddingLeft: 0 }}>
          <span style={{ width: graphW, flexShrink: 0, position: "relative", alignSelf: "stretch" }}>
            <span className="pv-gitlog__col-grip" aria-hidden="true" onPointerDown={(e) => resizeCol("graph", e.clientX, graphW, e.currentTarget, e.pointerId)} onDoubleClick={resetCols} />
          </span>
          Subject
        </div>
        {shownCols.author !== undefined && (
          <div role="columnheader" className="pv-gitlog__col pv-gitlog__col--author" style={{ width: shownCols.author, flexShrink: 0 }}>
            <span className="pv-gitlog__col-grip" style={{ left: -3, right: "auto" }} aria-hidden="true" onPointerDown={(e) => resizeCol("author", e.clientX, shownCols.author!, e.currentTarget, e.pointerId)} onDoubleClick={resetCols} />
            Author
          </div>
        )}
        {shownCols.date !== undefined && (
          <div role="columnheader" className="pv-gitlog__col pv-gitlog__col--date" style={{ width: shownCols.date, flexShrink: 0 }}>
            <span className="pv-gitlog__col-grip" style={{ left: -3, right: "auto" }} aria-hidden="true" onPointerDown={(e) => resizeCol("date", e.clientX, shownCols.date!, e.currentTarget, e.pointerId)} onDoubleClick={resetCols} />
            Date
          </div>
        )}
        {shownCols.hash !== undefined && (
          <div role="columnheader" className="pv-gitlog__col pv-gitlog__col--hash" style={{ width: shownCols.hash, flexShrink: 0 }}>
            Hash
          </div>
        )}
      </div>
      {newOnTop > 0 && win.scrollTop > rowH && (
        <div className="pv-gitlog__newpill" onContextMenu={(e) => openMenu(e, newCommitsMenu(() => toTop(ref.current)))}>
          <Button size="2xs" variant="subtle" data-menu="" onClick={() => toTop(ref.current)}>
            {newOnTop} new {newOnTop === 1 ? "commit" : "commits"} ↑
          </Button>
        </div>
      )}
      <div
        ref={ref}
        role="grid"
        aria-label="Commits"
        aria-rowcount={more ? -1 : lines.length}
        aria-multiselectable="true"
        aria-activedescendant={cursorRow}
        tabIndex={0}
        data-menu=""
        className="pv-gitlog__grid"
        style={{ ["--gl-row" as string]: `${rowH}px` }}
        onKeyDown={onKey}
        onContextMenu={onGridMenu}
        onMouseLeave={() => setHl(undefined)}
      >
        <div data-empty="" style={{ minHeight: "100%" }}>
          <div style={{ height: win.top }} />
          {lines.slice(win.start, win.end).map((line, k) => {
            const at = win.start + k;
            if (line.kind === "uncommitted")
              return (
                <div
                  key="uncommitted"
                  role="row"
                  aria-rowindex={at + 1}
                  aria-label={`Uncommitted changes, ${line.files} ${line.files === 1 ? "file" : "files"}`}
                  className="pv-gitlog__row"
                  data-uncommitted=""
                  onClick={() => ref.current?.focus({ preventScroll: true })}
                  onDoubleClick={openAllChanges}
                  onContextMenu={(e) => openMenu(e, uncommittedMenu())}
                >
                  <div role="gridcell" className="pv-gitlog__subject" style={{ flex: 1 }}>
                    <UncommittedCell col={headCol ?? 0} h={rowH} width={graphW} />
                    <span className="pv-gitlog__subject-text">Uncommitted changes ({line.files} {line.files === 1 ? "file" : "files"})</span>
                  </div>
                </div>
              );
            if (line.kind === "loading")
              return (
                <div key="loading" role="row" aria-rowindex={at + 1} className="pv-gitlog__row pv-gitlog__row--info" aria-busy="true">
                  <span style={{ width: graphW }} />
                  <span style={{ display: "block", width: 180, height: 8, borderRadius: 4, background: "var(--chakra-colors-bg-muted)" }} />
                </div>
              );
            if (line.kind === "cap")
              return (
                <div key="cap" role="row" aria-rowindex={at + 1} tabIndex={-1} data-menu="" className="pv-gitlog__row pv-gitlog__row--info" data-cap="" onContextMenu={(e) => openMenu(e, capRowMenu())}>
                  {CAP_TEXT}
                  {hasFilters(filters) && (
                    <Button size="2xs" variant="ghost" onClick={clearFilters}>
                      Clear filters
                    </Button>
                  )}
                </div>
              );
            const c = commits[line.i]!;
            const r = rows[line.i]!;
            const flash = jump?.sha === c.sha;
            return (
              <Row
                key={flash ? `${c.sha}:${jump!.n}` : c.sha}
                c={c}
                r={r}
                at={at}
                rowH={rowH}
                graphW={graphW}
                fade={fade}
                cols={shownCols}
                selected={sel.has(c.sha)}
                cursor={c.sha === cursor}
                head={c.sha === head && !filtered}
                hl={hl}
                flash={flash}
                now={now}
                requests={requestsAt.get(c.sha)}
                onClick={onRowClick}
                onMenu={onRowMenu}
                onHover={setHl}
              />
            );
          })}
          <div style={{ height: win.bottom }} />
        </div>
      </div>
    </>
  );
}

function toTop(el: HTMLElement | null) {
  if (el) el.scrollTop = 0;
  useGitLog.setState({ newOnTop: 0 });
}

/** Requests by the sha of their head (a chip on that commit's row). */
function requestsBySha(list: readonly GitRequest[] | undefined): Map<string, GitRequest[]> {
  const m = new Map<string, GitRequest[]>();
  for (const r of list ?? []) if (r.sha) m.set(r.sha, [...(m.get(r.sha) ?? []), r]);
  return m;
}

function Row(p: {
  c: GitCommit;
  r: import("../../lib/gitGraph.ts").GraphRow;
  at: number;
  rowH: number;
  graphW: number;
  fade: boolean;
  cols: LogColumns;
  selected: boolean;
  cursor: boolean;
  head: boolean;
  hl?: number;
  flash: boolean;
  now: number;
  requests?: GitRequest[];
  onClick: (e: MouseEvent, sha: string) => void;
  onMenu: (e: MouseEvent, sha: string) => void;
  onHover: (c: number | undefined) => void;
}) {
  const { c, r } = p;
  return (
    <div
      id={rowId(c.sha)}
      role="row"
      aria-rowindex={p.at + 1}
      aria-selected={p.selected}
      aria-label={rowName(c, r.merge)}
      className="pv-gitlog__row"
      data-sha={c.sha}
      data-col={r.col}
      data-lanes={r.width}
      data-top={r.top.map((l) => `${l.from}-${l.to}`).join(" ")}
      data-bottom={r.bottom.map((l) => `${l.from}-${l.to}`).join(" ")}
      data-merge={r.merge || undefined}
      data-root={r.root || undefined}
      data-cursor={p.cursor || undefined}
      data-flash={p.flash || undefined}
      title={`${c.subject}\n${c.author} · ${fullDate(c.authorDate)} · ${shortSha(c.sha)}`}
      onClick={(e) => p.onClick(e, c.sha)}
      onDoubleClick={() => panelHooks.focusDetails?.()}
      onContextMenu={(e) => p.onMenu(e, c.sha)}
      onMouseEnter={() => p.onHover(r.color)}
    >
      <div role="gridcell" className="pv-gitlog__subject">
        <GraphCell row={r} h={p.rowH} width={p.graphW} fade={p.fade} head={p.head} hl={p.hl} />
        <span className="pv-gitlog__subject-text">{c.subject}</span>
        <RefChips refs={c.refs} color={r.color} requests={p.requests} />
      </div>
      {p.cols.author !== undefined && (
        <div role="gridcell" className="pv-gitlog__cell pv-gitlog__author" style={{ width: p.cols.author }}>
          {c.author}
        </div>
      )}
      {p.cols.date !== undefined && (
        <div role="gridcell" className="pv-gitlog__cell pv-gitlog__date" style={{ width: p.cols.date }} title={fullDate(c.authorDate)}>
          {shortDate(c.authorDate, p.now)}
        </div>
      )}
      {p.cols.hash !== undefined && (
        <div role="gridcell" className="pv-gitlog__cell pv-gitlog__hash" style={{ width: p.cols.hash }}>
          {shortSha(c.sha)}
        </div>
      )}
    </div>
  );
}


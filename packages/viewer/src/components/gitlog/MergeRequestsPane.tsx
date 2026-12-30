import { useEngine } from "../../lib/agent.ts";
import { nameOf } from "../../lib/assistants.ts";
import { ActionIconButton, Button, EmptyState, SegmentedControl } from "@pervidere/design-system";
import { IconAgent, IconBranch, IconComment, IconDiff, IconNewTab, IconPullRequest, IconRescan } from "@pervidere/design-system/icons";
import type { HostCiState, HostRequestDetail, HostRequestRow } from "@pervidere/schema";
import { type KeyboardEvent, type PointerEvent, useEffect, useMemo, useRef } from "react";
import { useGitLog } from "../../lib/gitLog.ts";
import { ago, AUTO_MS, checkoutTarget, CI_WORD, filterCounts, filterRows, loadMergeRequests, MR_FILTERS, type MrFilter, mrMark, mrNoun, pickRequest, setMrFilter, useMergeRequests } from "../../lib/mergeRequests.ts";
import { openInBrowser } from "../../lib/pluginLinks.ts";
import { usePersistentState } from "../../lib/settings.ts";
import { Markdown } from "../agent/Markdown.tsx";
import { openMenu } from "../../lib/menuHost.ts";
import { selectedTextAt } from "../menus/textMenu.tsx";
import { askReview, checkOut, openMr, openMrFile, refreshMrs } from "./mrActions.ts";
import { mrCheckMenu, mrCommentMenu, mrFileMenu, mrListMenu, mrMenu } from "./mrMenus.tsx";
import { TEST_DATA_TEXT } from "./gitLogMenus.tsx";

/*
 * The Git workspace's Merge requests tab (GT3): the list (filters Mine · Review requested · All,
 * Refresh, each row: number, title, draft, CI, author, branch → target, comments, updated) on the
 * left, its width dragged and kept; the picked request's preview on the right (description as
 * Markdown, CI checks, changed files, comments) with Open in Compare, Check out branch, Open in
 * browser, Ask Claude to review. Read again when shown (if older than a minute), on window focus and
 * every two minutes while shown; never while hidden.
 */

const LIST_W = 440;
const LIST_MIN = 300;

export function MergeRequestsPane({ dir, active }: { dir: string | undefined; active: boolean }) {
  const list = useMergeRequests((s) => (s.dir === dir ? s.list : undefined));
  const loading = useMergeRequests((s) => s.loading);
  const at = useMergeRequests((s) => s.at);
  const filter = useMergeRequests((s) => s.filter);
  const picked = useMergeRequests((s) => s.picked);
  const [width, setWidth] = usePersistentState("pervidere.gitMrs.listWidth", LIST_W);
  const drag = useRef<{ x: number; w: number }>(undefined);
  const listRef = useRef<HTMLDivElement>(null);

  // shown: read (when stale), then every AUTO_MS and on window focus while it stays shown
  useEffect(() => {
    if (!active || !dir) return;
    void loadMergeRequests(dir);
    const timer = setInterval(() => document.visibilityState === "visible" && void loadMergeRequests(dir, true), AUTO_MS);
    const onFocus = () => void loadMergeRequests(dir);
    window.addEventListener("focus", onFocus);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", onFocus);
    };
  }, [active, dir]);

  const rows = useMemo(() => filterRows(list?.requests ?? [], filter, list?.me), [list, filter]);
  const counts = useMemo(() => filterCounts(list?.requests ?? [], list?.me), [list]);
  const pickedRow = list?.requests.find((r) => r.number === picked);

  const onListKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp" && e.key !== "Enter" && e.key !== "Home" && e.key !== "End") return;
    e.preventDefault();
    if (!rows.length) return;
    const i = rows.findIndex((r) => r.number === picked);
    if (e.key === "Enter") return void (pickedRow && openMr(pickedRow));
    const next = e.key === "Home" ? 0 : e.key === "End" ? rows.length - 1 : Math.max(0, Math.min(rows.length - 1, i < 0 ? 0 : i + (e.key === "ArrowDown" ? 1 : -1)));
    pickRequest(rows[next]!.number);
    listRef.current?.querySelector<HTMLElement>(`[data-mr="${rows[next]!.number}"]`)?.scrollIntoView({ block: "nearest" });
  };

  const clamp = (w: number) => Math.round(Math.max(LIST_MIN, Math.min(w, Math.max(LIST_MIN, window.innerWidth * 0.6))));
  const onSashDown = (e: PointerEvent<HTMLDivElement>) => {
    drag.current = { x: e.clientX, w: width };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  return (
    <div className="pv-mrs" data-testid="merge-requests">
      <div className="pv-mrs__side" style={{ width }}>
        <div className="pv-mrs__bar" tabIndex={-1} data-menu="" onContextMenu={(e) => openMenu(e, mrListMenu())}>
          <SegmentedControl
            look="line"
            label="Which requests"
            value={filter}
            onValueChange={(v) => setMrFilter(v as MrFilter)}
            options={MR_FILTERS.map((f) => ({ value: f.value, label: `${f.label} ${counts[f.value]}`, ...(f.value !== "all" && !list?.me && list && !list.unavailable ? { tooltip: "Who you are on the host is unknown: only All lists requests" } : {}) }))}
            onSegmentContextMenu={(_, e) => openMenu(e, mrListMenu())}
          />
          <span className="pv-gitlog__spacer" />
          <span className="pv-mrs__when" role="status" aria-live="polite">
            {loading ? "Reading…" : at ? `Updated ${ago(new Date(at).toISOString())}` : ""}
          </span>
          <ActionIconButton label="Refresh the list" icon={<IconRescan />} size="2xs" color="fg.subtle" disabled={loading} onClick={refreshMrs} />
        </div>
        {list?.fake && (
          <div className="pv-mrs__note" title={TEST_DATA_TEXT}>
            Test data (fake {list.source ?? "CLI"})
          </div>
        )}
        <div
          ref={listRef}
          className="pv-mrs__list"
          role="listbox"
          aria-label={`Open ${mrNoun(list?.provider)}s`}
          tabIndex={0}
          data-menu=""
          aria-activedescendant={picked !== undefined ? `mr-row-${picked}` : undefined}
          onKeyDown={onListKey}
          // a right-click on the empty part: the list's menu; ⇧F10 on the focused list: the picked row's
          onContextMenu={(e) => openMenu(e, pickedRow && e.button !== 2 ? mrMenu(pickedRow, { picked: true }) : mrListMenu())}
        >
          {!list ? (
            <ListState text={loading ? "Reading the open requests…" : ""} />
          ) : list.unavailable ? (
            <ListState text={list.unavailable} />
          ) : list.error ? (
            <ListState text={`Couldn't read the list: ${list.error}`} action="Try again" />
          ) : !rows.length ? (
            <ListState text={list.requests.length ? (filter === "mine" ? `No open ${mrNoun(list.provider)}s of yours.` : filter === "review" ? "Nobody asked you to review an open one." : "") : `No open ${mrNoun(list.provider)}s.`} />
          ) : (
            rows.map((r) => <Row key={r.number} r={r} picked={r.number === picked} />)
          )}
        </div>
      </div>
      <div
        className="pv-mrs__sash"
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize the list (double-click to reset)"
        onPointerDown={onSashDown}
        onPointerMove={(e) => drag.current && setWidth(clamp(drag.current.w + e.clientX - drag.current.x))}
        onPointerUp={() => (drag.current = undefined)}
        onDoubleClick={() => setWidth(LIST_W)}
        onContextMenu={(e) => openMenu(e, [{ type: "item", value: "reset", label: "Reset width", onSelect: () => setWidth(LIST_W) }])}
      />
      <div className="pv-mrs__main">{pickedRow ? <Preview r={pickedRow} /> : <NoPick provider={list?.provider} />}</div>
    </div>
  );
}

function ListState({ text, action }: { text: string; action?: string }) {
  return (
    <div className="pv-mrs__state">
      <span>{text}</span>
      {action && (
        <Button size="2xs" variant="outline" onClick={refreshMrs}>
          {action}
        </Button>
      )}
    </div>
  );
}

function NoPick({ provider }: { provider?: "github" | "gitlab" }) {
  return (
    <div className="pv-mrs__state pv-mrs__state--main" onContextMenu={(e) => openMenu(e, mrListMenu())}>
      <EmptyState icon={<IconPullRequest />} title={`Pick a ${mrNoun(provider)}`} description="Its description, CI, changed files and comments show here." />
    </div>
  );
}

function CiDot({ ci }: { ci?: HostCiState }) {
  if (!ci) return null;
  return <span className="pv-mrs__ci" data-ci={ci} title={CI_WORD[ci]} aria-label={CI_WORD[ci]} />;
}

function Row({ r, picked }: { r: HostRequestRow; picked: boolean }) {
  return (
    <div
      id={`mr-row-${r.number}`}
      className="pv-mrs__row"
      role="option"
      aria-selected={picked}
      data-mr={r.number}
      data-menu=""
      onClick={() => pickRequest(r.number)}
      onDoubleClick={() => openMr(r)}
      onContextMenu={(e) => {
        e.stopPropagation();
        openMenu(e, mrMenu(r, { picked }));
      }}
    >
      <div className="pv-mrs__line">
        <span className="pv-mrs__num">{mrMark(r)}</span>
        <span className="pv-mrs__title" title={r.title}>
          {r.title ?? r.headBranch ?? r.ref}
        </span>
        {r.draft && <span className="pv-mrs__draft">Draft</span>}
        <CiDot ci={r.ci} />
      </div>
      <div className="pv-mrs__line pv-mrs__meta">
        <span className="pv-mrs__author">{r.author ?? "?"}</span>
        <span className="pv-mrs__branches" title={`${r.headBranch ?? "?"} → ${r.baseBranch ?? "?"}`}>
          {r.headBranch ?? "?"} → {r.baseBranch ?? "?"}
        </span>
        {r.comments !== undefined && r.comments > 0 && (
          <span className="pv-mrs__comments" title={`${r.comments} ${r.comments === 1 ? "comment" : "comments"}`}>
            <IconComment size={11} /> {r.comments}
          </span>
        )}
        <span className="pv-mrs__updated" title={r.updatedAt}>
          {ago(r.updatedAt)}
        </span>
      </div>
    </div>
  );
}

const FILE_LETTER = { added: "A", modified: "M", deleted: "D", renamed: "R" } as const;

function Preview({ r }: { r: HostRequestRow }) {
  const engine = useEngine();
  const detail = useMergeRequests((s) => s.details[r.number]);
  const refs = useGitLog((s) => s.refs);
  const d: HostRequestDetail | undefined = detail && detail !== "loading" ? detail : undefined;
  const full = d?.request ?? r;
  const target = checkoutTarget(r, refs);
  const noun = mrNoun(r.provider);
  const state = full.state === "merged" ? "Merged" : full.state === "closed" ? "Closed" : full.draft ? "Draft" : "Open";
  return (
    <div
      className="pv-mrs__preview"
      data-preview={r.number}
      tabIndex={-1}
      data-menu=""
      onContextMenu={(e) => openMenu(e, mrMenu(r, { picked: true, selection: selectedTextAt(e.target) }))}
    >
      <header className="pv-mrs__phead">
        <h2 className="pv-mrs__ptitle">
          <span className="pv-mrs__num">{mrMark(r)}</span> {full.title}
        </h2>
        <div className="pv-mrs__pmeta">
          <span className="pv-mrs__state-chip" data-state={state.toLowerCase()}>
            {state}
          </span>
          <span>
            <b>{full.author ?? "?"}</b> wants to merge <code>{full.headBranch ?? "?"}</code> into <code>{full.baseBranch ?? "?"}</code>
          </span>
          {full.updatedAt && <span title={full.updatedAt}>· updated {ago(full.updatedAt)}</span>}
          {d?.request?.additions !== undefined && (
            <span className="pv-mrs__delta">
              <span data-d="add">+{d.request.additions}</span> <span data-d="del">−{d.request.deletions ?? 0}</span>
            </span>
          )}
        </div>
        <div className="pv-mrs__actions">
          <Button size="xs" colorPalette="accent" onClick={() => openMr(r)}>
            <IconDiff size={14} /> Open in Compare
          </Button>
          <Button size="xs" variant="outline" disabled={"reason" in target || !!("current" in target && target.current)} title={"reason" in target ? target.reason : target.current ? `${target.branch} is checked out` : `Switch to ${target.branch}`} onClick={() => checkOut(r)}>
            <IconBranch size={14} /> {"branch" in target && target.current ? "Checked out" : "Check out branch"}
          </Button>
          {engine && <Button size="xs" variant="outline" onClick={() => void askReview(r)}>
            <IconAgent size={14} /> Ask {nameOf(engine)} to review
          </Button>}
          {r.url && <ActionIconButton label={`Open the ${noun} in the browser`} icon={<IconNewTab />} size="xs" color="fg.subtle" onClick={() => openInBrowser(r.url!)} />}
        </div>
      </header>
      {detail === "loading" || !detail ? (
        <div className="pv-mrs__state" aria-busy="true">
          Reading {mrMark(r)}…
        </div>
      ) : d?.error ? (
        <div className="pv-mrs__state">
          Couldn't read {mrMark(r)}: {d.error}
        </div>
      ) : (
        <div className="pv-mrs__body">
          <section className="pv-mrs__sec" aria-label="Description">
            {full && "body" in full && (full as { body?: string }).body?.trim() ? <Markdown text={(full as { body: string }).body} /> : <p className="pv-mrs__muted">No description.</p>}
          </section>
          <section className="pv-mrs__sec" aria-label="CI">
            <h3>
              CI <CiDot ci={full.ci} /> <span className="pv-mrs__muted">{full.ci ? CI_WORD[full.ci] : d!.checks.length ? "" : "no checks"}</span>
            </h3>
            {d!.checks.map((c, i) => (
              <div key={i} className="pv-mrs__check" data-menu="" tabIndex={-1} onContextMenu={(e) => (e.stopPropagation(), openMenu(e, mrCheckMenu(c)))}>
                <CiDot ci={c.state} />
                <span>{c.name}</span>
                <span className="pv-mrs__muted">{CI_WORD[c.state].replace("CI ", "")}</span>
              </div>
            ))}
          </section>
          <section className="pv-mrs__sec" aria-label="Changed files">
            <h3>
              Changed files <span className="pv-mrs__muted">{d!.files.length}{d!.filesMore ? "+" : ""}</span>
            </h3>
            {d!.files.map((f) => (
              <div key={f.path} className="pv-mrs__file" data-file={f.path} data-menu="" tabIndex={-1} title={f.from ? `${f.from} → ${f.path}` : f.path} onDoubleClick={() => openMrFile(r, f.path)} onContextMenu={(e) => (e.stopPropagation(), openMenu(e, mrFileMenu(r, f)))}>
                <span className="pv-mrs__fst" data-st={f.status}>
                  {FILE_LETTER[f.status]}
                </span>
                <span className="pv-mrs__fname">{f.path.split("/").pop()}</span>
                <span className="pv-mrs__fdir">{f.path.includes("/") ? f.path.slice(0, f.path.lastIndexOf("/")) : ""}</span>
                {f.additions !== undefined && (
                  <span className="pv-mrs__delta">
                    <span data-d="add">+{f.additions}</span> <span data-d="del">−{f.deletions ?? 0}</span>
                  </span>
                )}
              </div>
            ))}
          </section>
          <section className="pv-mrs__sec" aria-label="Comments">
            <h3>
              Comments <span className="pv-mrs__muted">{d!.comments.length}</span>
            </h3>
            {!d!.comments.length && <p className="pv-mrs__muted">No comments.</p>}
            {d!.comments.map((c, i) => (
              <div key={i} className="pv-mrs__comment" data-menu="" tabIndex={-1} onContextMenu={(e) => (e.stopPropagation(), openMenu(e, mrCommentMenu(r, c, selectedTextAt(e.target))))}>
                <div className="pv-mrs__cmeta">
                  <b>{c.author ?? "?"}</b> <span className="pv-mrs__muted">{ago(c.createdAt)}</span>
                </div>
                <Markdown text={c.body} />
              </div>
            ))}
          </section>
        </div>
      )}
    </div>
  );
}

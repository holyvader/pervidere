import { Alert, Button, PANEL_STRIP, Panel, SegmentedControl, Tooltip, ActionIconButton } from "@rae/design-system";
import { IconChevronLeft, IconChevronRight, IconCopy } from "@rae/design-system/icons";
import type { GitCommitDetails, GitRequest } from "@rae/schema";
import { Fragment, type MouseEvent, useEffect, useMemo, useRef, useState } from "react";
import { goToCommit, hostAsks, loadCommitRequests, loadDetails, panelProvider, retryCommitRequests, showAgainst, useGitLog } from "../../lib/gitLog.ts";
import { commitOf, compareWithWorktree, loadRelation, rangeAction, relationUnknown, selectionEnds, showCommitChanges, showRangeChanges, showRequestChanges, compareTwo, useRelations } from "../../lib/gitLogActions.ts";
import { fullDate, shortSha } from "../../lib/gitLogModel.ts";
import { ROOT_REASON, unknownRelationNote, unrelatedNote } from "../../lib/gitCompare.ts";
import { linkSegments, requestRefs, requestUrl } from "../../lib/gitRequestLinks.ts";
import { openRequestPage } from "../../lib/openPage.ts";
import { usePersistentState } from "../../lib/settings.ts";
import { useExplorer } from "../../store.ts";
import { copyText } from "../menus/elementMenu.tsx";
import { openMenu } from "../menus/menuHost.ts";
import { CommitFiles } from "./CommitFiles.tsx";
import { historyFile } from "../../lib/gitCommitFiles.ts";
import { branchByName, branchMenu, commitHeaderMenu, headerMenu, hostLineMenu, multiSummaryMenu, requestChipMenu, shaLinkMenu, sashMenu, stripMenu } from "./gitLogMenus.tsx";
import { RefChips, RequestChip } from "./RefChips.tsx";
import { COMMIT_DEFAULT_W, COMMIT_MIN_W } from "./gitLogView.ts";
import { CommitChangesModal } from "./CommitChangesModal.tsx";

/*
 * The Commit pane (spec F7): the selected commit's message (links for URLs and #N / !N), author,
 * dates, hash, parents (links into the log), refs, the branches containing it, the request it came
 * from; Show in All changes · Compare with working tree · Open changes; the changed files (a click,
 * Enter or a double-click opens the Commit changes dialog at that file: files │ diff, round 2). A
 * merge's files are against the first parent, a switch picks another. Several selected: a summary.
 * Nothing here changes the main view on a plain click (R4).
 */

const DEFAULT_W = COMMIT_DEFAULT_W;

/**
 * The pane's width, its sash's reach and whether it's open (folded for the session in a short,
 * narrow panel) come from the panel body (GitPanel's `Panes`, `fitPanes`), so it never pushes the
 * log or itself out of the panel.
 */
export function CommitPane({ stacked, width, max, setW, open, setOpen }: { stacked: boolean; width: number; max: number; setW: (w: number) => void; open: boolean; setOpen: (o: boolean) => void }) {
  const [h, setH] = usePersistentState("rae.gitLog.detailsHeight", 0.45);
  const shown = useGitLog((s) => s.shown);
  const content = <CommitBody />;
  const below = useRef<HTMLDivElement>(null);
  if (stacked)
    return (
      <>
        <div
          className="rae-gitlog__hsash"
          role="separator"
          aria-orientation="horizontal"
          aria-label="Resize the Commit pane (double-click to reset)"
          onPointerDown={(e) => {
            const el = e.currentTarget;
            const parent = el.parentElement!;
            el.setPointerCapture(e.pointerId);
            el.dataset.dragging = "";
            const move = (ev: PointerEvent) => {
              const r = parent.getBoundingClientRect();
              setH(Math.min(0.8, Math.max(140 / r.height, (r.bottom - ev.clientY) / r.height)));
            };
            const up = () => {
              delete el.dataset.dragging;
              el.removeEventListener("pointermove", move);
              el.removeEventListener("pointerup", up);
            };
            el.addEventListener("pointermove", move);
            el.addEventListener("pointerup", up);
          }}
          onDoubleClick={() => setH(0.45)}
          onContextMenu={(e) => openMenu(e, sashMenu({ reset: () => setH(0.45), collapse: () => setH(140 / Math.max(300, below.current?.parentElement?.clientHeight ?? 600)) }))}
        />
        <div ref={below} className="rae-gitlog__below" style={{ height: `${Math.round(h * 100)}%` }}>
          {content}
        </div>
      </>
    );
  return (
    <div
      style={{ display: "flex", height: "100%" }}
      // the sash (the Panel's separator) has its own menu
      onContextMenu={(e) => {
        if ((e.target as HTMLElement).closest?.("[role=separator]")) openMenu(e, sashMenu({ reset: () => setW(DEFAULT_W), collapse: () => setOpen(false) }));
      }}
    >
      <Panel
        resize={{ width, onWidthChange: setW, min: COMMIT_MIN_W, max, defaultWidth: DEFAULT_W }}
        collapse={{
          collapsed: !open,
          strip: (
            <div
              className="rae-gitlog__strip"
              data-commit-strip=""
              data-openable=""
              // the whole strip opens the pane, as a tool window's stripe does (test report m7)
              onClick={(e) => !(e.target as HTMLElement).closest("button") && setOpen(true)}
              onContextMenu={(e) => openMenu(e, stripMenu({ open: () => setOpen(true), reset: () => (setW(DEFAULT_W), setOpen(true)) }))}
            >
              <ActionIconButton label="Open the Commit pane" icon={<IconChevronLeft />} size="2xs" color="fg.subtle" data-menu="" onClick={() => setOpen(true)} />
              {shown && <span className="rae-gitlog__strip-sha">{shortSha(shown)}</span>}
            </div>
          ),
          width: PANEL_STRIP,
        }}
      >
        <div style={{ position: "relative", height: "100%" }}>
          <div style={{ position: "absolute", right: 4, top: 4, zIndex: 2 }}>
            <ActionIconButton label="Collapse the Commit pane" icon={<IconChevronRight />} size="2xs" color="fg.subtle" onClick={() => setOpen(false)} />
          </div>
          {content}
        </div>
      </Panel>
    </div>
  );
}

function CommitBody() {
  const shown = useGitLog((s) => s.shown);
  const against = useGitLog((s) => s.against);
  const selected = useGitLog((s) => s.selected);
  const d = useGitLog((s) => (s.shown ? s.details[s.against ? `${s.shown}:${s.against}` : s.shown] : undefined));
  const main = useGitLog((s) => (s.shown ? s.details[s.shown] : undefined));
  const region = (children: React.ReactNode, label: string, menu: (e: MouseEvent) => void) => (
    <div className="rae-gitlog__details" tabIndex={-1} role="region" aria-label={label} onContextMenu={menu}>
      {children}
    </div>
  );
  if (selected.length > 1) return region(<MultiSummary shas={selected} />, `${selected.length} commits selected`, (e) => openMenu(e, multiSummaryMenu(selected)));
  if (!shown) return region(<p className="rae-gitlog__empty">Select a commit to see what it changed</p>, "Commit", (e) => openMenu(e, headerMenu()));
  if (!d || !main)
    return region(
      <div className="rae-gitlog__skel" aria-busy="true">
        {Array.from({ length: 5 }, (_, i) => (
          <div key={i}>
            <span style={{ width: `${40 + ((i * 23) % 40)}%` }} />
          </div>
        ))}
      </div>,
      `Commit ${shortSha(shown)}`,
      (e) => openMenu(e, headerMenu()),
    );
  if ("error" in d && !("files" in d))
    return region(
      <div className="rae-gitlog__alert">
        <Alert status="error" title={`Couldn't read this commit: ${d.error}`}>
          <Button size="xs" variant="outline" mt="2" onClick={() => void loadDetails(shown, against, true)}>
            Retry
          </Button>
        </Alert>
      </div>,
      `Commit ${shortSha(shown)}`,
      (e) => openMenu(e, headerMenu()),
    );
  const det = d as GitCommitDetails;
  const head = ("commit" in main ? main.commit : undefined) ?? det.commit;
  return region(<Details key={`${shown}:${against ?? ""}`} sha={shown} details={det} head={head} />, `Commit ${shortSha(shown)}`, (e) => openMenu(e, commitHeaderMenu(shown, e.target)));
}

function Details({ sha, details, head }: { sha: string; details: GitCommitDetails; head: GitCommitDetails["commit"] }) {
  const repo = useGitLog((s) => s.refs?.repo);
  const requests = useGitLog((s) => s.requests?.requests);
  const notice = useGitLog((s) => s.notice);
  // the setting, the URL, or a CLI logged in to a self-hosted host (/tools)
  const provider = useGitLog((s) => panelProvider(s.refs, s.tools));
  const [changes, setChanges] = useState<{ path?: string }>();
  // a file history opens at its file (F10), else at the first file
  const historyOf = useGitLog((s) => s.filters.file);
  const nameHere = useGitLog((s) => (s.index.has(sha) ? s.commits[s.index.get(sha)!]?.path : undefined));
  const returnTo = useRef<HTMLElement | null>(null);
  const c = head ?? details.commit;
  const root = !!c && c.parents.length === 0;
  const fromText = useMemo(() => (c ? requestRefs(c.subject, c.body, provider) : []), [c, provider]);
  if (!c) return <p className="rae-gitlog__empty">Couldn't read this commit.</p>;
  const merge = c.parents.length > 1;
  const against = details.against ?? c.parents[0];
  const requestsHere = (requests ?? []).filter((r) => r.sha === sha);
  const known = (n: number): GitRequest | undefined => requests?.find((r) => r.number === n);
  const base = root ? sha : (against ?? c.parents[0]!);
  // the commit's changes in a dialog (round 2: no inline diff here), opened at a file
  const openChanges = (path?: string, from?: HTMLElement | null) => {
    returnTo.current = from ?? (document.activeElement as HTMLElement | null);
    setChanges({ path: path ?? historyFile(details.files, historyOf, nameHere) ?? firstFile(details.files) });
  };
  return (
    <>
      <div className="rae-gitlog__dhead" data-commit={sha}>
        {notice === sha && <div className="rae-gitlog__notice">{shortSha(sha)} isn't in the list shown.</div>}
        <div className="rae-gitlog__dsubject">{c.subject || "(no subject)"}</div>
        {c.body && (
          <pre className="rae-gitlog__dbody">
            <Linked text={c.body} provider={provider} remote={repo?.remote?.url} />
          </pre>
        )}
        <dl className="rae-gitlog__dmeta">
          <dt>Author</dt>
          <dd>
            {c.author} &lt;{c.email}&gt;
          </dd>
          <dt>Date</dt>
          <dd title={c.authorDate}>{fullDate(c.authorDate)}</dd>
          {(c.committer !== c.author || c.committerEmail !== c.email) && (
            <>
              <dt>Committer</dt>
              <dd>
                {c.committer} &lt;{c.committerEmail}&gt;
              </dd>
            </>
          )}
          {c.commitDate !== c.authorDate && (
            <>
              <dt>Committed</dt>
              <dd title={c.commitDate}>{fullDate(c.commitDate)}</dd>
            </>
          )}
          <dt>Hash</dt>
          <dd style={{ display: "flex", alignItems: "center", gap: 4 }}>
            <span className="rae-gitlog__mono" data-full-hash="">
              {sha}
            </span>
            <ActionIconButton label="Copy the hash" icon={<IconCopy />} size="2xs" color="fg.subtle" onClick={() => copyText(sha, "the hash")} />
          </dd>
          {c.parents.length > 0 && (
            <>
              <dt>{merge ? "Parents" : "Parent"}</dt>
              <dd style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                {c.parents.map((p) => (
                  <button key={p} type="button" className="rae-gitlog__link" data-parent={p} data-menu="" title={commitOf(p)?.subject} onClick={() => void goToCommit(p)} onContextMenu={(e) => openMenu(e, shaLinkMenu(p))}>
                    {shortSha(p)}
                  </button>
                ))}
              </dd>
            </>
          )}
          {/* a boolean, never a count: a bare 0 rendered as a text node in the grid and shifted every
              later label / value pair by one cell (Bart's "Parent … 0", "Branches" apart from its chips) */}
          {(!!c.refs?.length || requestsHere.length > 0) && (
            <>
              <dt>Refs</dt>
              <dd style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                <RefChips refs={c.refs} color={0} requests={requestsHere} />
              </dd>
            </>
          )}
          <dt>Branches</dt>
          <dd>
            <InBranches names={details.branches} more={details.branchesMore} />
          </dd>
          {fromText.length > 0 && (
            <>
              <dt>{provider === "gitlab" ? "Merge request" : "Pull request"}</dt>
              <dd style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }} data-from-text="">
                {fromText.map((n) => {
                  const r = known(n) ?? textRequest(n, provider, repo?.remote?.url);
                  return r ? <RequestChip key={n} r={r} /> : null;
                })}
              </dd>
            </>
          )}
        </dl>
        <HostLine sha={sha} />
        <div className="rae-gitlog__dactions">
          <Tooltip content={ROOT_REASON} disabled={!root}>
            <span>
              <Button size="xs" variant="outline" disabled={root} data-action="all-changes" onClick={() => showCommitChanges(sha)}>
                Show in All changes
              </Button>
            </span>
          </Tooltip>
          <Button size="xs" variant="ghost" data-action="worktree" onClick={() => compareWithWorktree(sha)}>
            Compare with working tree
          </Button>
          <Button size="xs" variant="ghost" data-action="open-changes" disabled={!details.files.length} onClick={(e) => openChanges(undefined, e.currentTarget)}>
            Open changes
          </Button>
        </div>
      </div>
      <div className="rae-gitlog__files">
        {merge && (
          <div className="rae-gitlog__fhead" data-merge-head="">
            <span>{against === c.parents[0] ? "Changes against the first parent (what the merge brought in)" : `Changes against parent ${c.parents.indexOf(against ?? "") + 1}`}</span>
            <SegmentedControl compact label="Parent" value={against ?? c.parents[0]!} options={c.parents.map((p, i) => ({ value: p, label: `Parent ${i + 1}`, title: shortSha(p) }))} onValueChange={(v) => showAgainst(sha, v === c.parents[0] ? undefined : v)} />
          </div>
        )}
        <CommitFiles sha={sha} files={details.files} total={details.filesTruncated} onOpen={(path, row) => openChanges(path, row)} />
      </div>
      {changes && (
        <CommitChangesModal
          sha={sha}
          base={base}
          subject={c.subject}
          byline={`${c.author} · ${fullDate(c.authorDate)}`}
          files={details.files}
          total={details.filesTruncated}
          path={changes.path}
          root={root}
          onClose={() => setChanges(undefined)}
          returnFocus={() => (returnTo.current?.isConnected ? returnTo.current : null)}
        />
      )}
    </>
  );
}

/** The first file of a commit's list (its order: the tree's first file is the list's first too). */
const firstFile = (files: readonly { path: string; outside?: boolean }[]) => (files.find((f) => !f.outside) ?? files[0])?.path;

/**
 * Which request brought the commit in, asked of the host (F9): a quiet line, never a toast. Only
 * when Auto picks gh / glab; once per sha for the session.
 */
function HostLine({ sha }: { sha: string }) {
  const tool = useGitLog((s) => hostAsks(s.tools));
  const look = useGitLog((s) => s.hosted[sha]);
  useEffect(() => {
    if (tool) void loadCommitRequests(sha);
  }, [sha, tool]);
  if (!tool || !look) return null;
  const host = tool === "gh" ? "GitHub" : "GitLab";
  if (look.phase === "asking") return (
      <div className="rae-gitlog__host" data-host-line="asking" data-menu="" tabIndex={0} onContextMenu={(e) => openMenu(e, hostLineMenu(`Asking ${host}…`))}>
        Asking {host}…
      </div>
    );
  if (look.phase === "error")
    return (
      <div className="rae-gitlog__host" data-host-line="error" data-menu="" tabIndex={0} onContextMenu={(e) => openMenu(e, hostLineMenu(`Couldn't ask ${host}: ${look.error}`, () => retryCommitRequests(sha)))}>
        Couldn't ask {host}: {look.error}
      </div>
    );
  if (!look.requests.length) return null;
  return (
    <div className="rae-gitlog__host" data-host-line="done">
      {look.requests.slice(0, 5).map((r) => (
        <div key={r.number} className="rae-gitlog__hostreq" data-host-request={r.number} onContextMenu={(e) => openMenu(e, requestChipMenu(r))}>
          <RequestChip r={r} />
          <span>
            {r.state ?? "open"}
            {r.title ? ` · ${r.title}` : ""}
          </span>
          <Button size="2xs" variant="ghost" onClick={() => showRequestChanges(r)}>
            Show its changes
          </Button>
          {r.url && (
            <Button size="2xs" variant="ghost" onClick={() => void openRequestPage(r.url!).catch((er: Error) => useExplorer.getState().notify(er.message))}>
              Open on {host}
            </Button>
          )}
        </div>
      ))}
    </div>
  );
}

/** A request named in the message, known only by its number (no host call): a chip with a built link. */
function textRequest(n: number, provider: "github" | "gitlab" | undefined, remote: string | undefined): GitRequest | undefined {
  if (!provider) return undefined;
  const url = requestUrl(remote, provider, n);
  return { number: n, provider, ref: provider === "github" ? `refs/pull/${n}/head` : `refs/merge-requests/${n}/head`, sha: "", ...(url ? { url } : {}) };
}

function Linked({ text, provider, remote }: { text: string; provider?: "github" | "gitlab"; remote?: string }) {
  const segs = useMemo(() => linkSegments(text, provider), [text, provider]);
  return (
    <>
      {segs.map((s, i) =>
        "url" in s ? (
          <a key={i} href={s.url} onClick={(e) => (e.preventDefault(), void openRequestPage(s.url).catch((er: Error) => useExplorer.getState().notify(er.message)))} rel="noreferrer">
            {s.text}
          </a>
        ) : "request" in s ? (
          <RequestLink key={i} n={s.request} text={s.text} provider={provider} remote={remote} />
        ) : (
          <Fragment key={i}>{s.text}</Fragment>
        ),
      )}
    </>
  );
}

function RequestLink({ n, text, provider, remote }: { n: number; text: string; provider?: "github" | "gitlab"; remote?: string }) {
  const url = requestUrl(remote, provider, n);
  const r = textRequest(n, provider, remote);
  if (!url || !r) return <>{text}</>;
  return (
    <a href={url} data-request-link={n} onClick={(e) => (e.preventDefault(), void openRequestPage(url).catch((er: Error) => useExplorer.getState().notify(er.message)))} onContextMenu={(e) => openMenu(e, requestChipMenu(r))}>
      {text}
    </a>
  );
}

/** "In N branches": the first 5 as chips, "+N" with the rest; each chip has the branch's menu. */
function InBranches({ names, more }: { names: string[]; more?: boolean }) {
  if (!names.length) return <span>In no branch</span>;
  const first = names.slice(0, 5);
  const rest = names.slice(5);
  return (
    <span style={{ display: "inline-flex", gap: 4, flexWrap: "wrap", alignItems: "center" }} data-in-branches={names.length}>
      <span>
        In {names.length}
        {more ? "+" : ""} {names.length === 1 ? "branch" : "branches"}:
      </span>
      {first.map((n) => (
        <BranchChip key={n} name={n} />
      ))}
      {rest.length > 0 && (
        <span className="rae-gitlog__pill-more" title={rest.join(", ")}>
          +{rest.length}
          {more ? "+" : ""}
        </span>
      )}
    </span>
  );
}

function BranchChip({ name }: { name: string }) {
  const b = branchByName(name);
  return (
    <span className="rae-gitlog__pill" data-kind={b?.remote ? "remote" : "local"} tabIndex={0} data-menu="" data-branch-chip={name} onContextMenu={(e) => b && openMenu(e, branchMenu(b))}>
      {name}
    </span>
  );
}

function MultiSummary({ shas }: { shas: string[] }) {
  const { order } = selectionEnds(shas);
  const authors = [...new Set(order.map((s) => commitOf(s)?.author).filter(Boolean))];
  useRelations(); // the server's answer for a filtered log redraws the words (impl review N5)
  const range = rangeAction(shas, " in All changes");
  const key = shas.join(",");
  useEffect(() => void loadRelation(key.split(",")), [key]);
  return (
    <div className="rae-gitlog__dhead" data-multi={shas.length}>
      <div className="rae-gitlog__dsubject">{shas.length} commits selected</div>
      <div>{authors.join(", ")}</div>
      {range.related === false && range.newest && range.oldest && (
        // two commits not on one line: say what the range shows (test report m6)
        <div className="rae-gitlog__unrelated" data-unrelated="">
          {unrelatedNote(range.newest, range.oldest.sha)}
        </div>
      )}
      {relationUnknown(shas) && range.newest && range.oldest && (
        <div className="rae-gitlog__unrelated" data-unrelated="unknown">
          {unknownRelationNote(range.newest, range.oldest.sha)}
        </div>
      )}
      <div className="rae-gitlog__dactions">
        <Tooltip content={ROOT_REASON} disabled={!range.disabled}>
          <span>
            <Button size="xs" variant="outline" disabled={range.disabled} onClick={() => showRangeChanges(shas)}>
              {range.label}
            </Button>
          </span>
        </Tooltip>
        <Button size="xs" variant="ghost" onClick={() => compareTwo(shas)}>
          Compare the two
        </Button>
      </div>
    </div>
  );
}

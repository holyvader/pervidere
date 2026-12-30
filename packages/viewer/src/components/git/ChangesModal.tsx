import { FILE_TONE as TONE } from "../../lib/changesList.ts";
import { useInsideFiles } from "../../lib/insideFiles.ts";
import { ChangedEndpoints } from "../backends/OutsideCallers.tsx";
import { ActionIconButton, Button, ContextMenu, type MenuEntry, Modal, SegmentedControl, Spinner, Switch, useColorMode } from "@pervidere/design-system";
import { IconBack, IconChevronDown, IconChevronRight, IconFile, IconFiles, IconForward, IconOpen, IconPlay, IconRescan, IconStop } from "@pervidere/design-system/icons";
import type { GitStatus, GitStatusFile, GraphNode, ReviewThread, Snapshot, SnapshotDiff } from "@pervidere/schema";
import { applyNodeChanges, Background, BackgroundVariant, type Edge, type NodeChange, ReactFlow, ReactFlowProvider, useReactFlow, useStore } from "@xyflow/react";
import { type CSSProperties, Fragment, type RefObject, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { runMenuEntries } from "./runMenu.tsx";
import { type CallRow, CALLERS, callersOf, callTree } from "../../graph/callTree.ts";
import { collapseFrames } from "../../graph/collapse.ts";
import { type DrawnGraph, drawnGraph } from "../../graph/drawn.ts";
import type { GraphIndex } from "../../graph/relations.ts";
import { renderForest, renderStack, type StackNode } from "../../graph/renderStack.ts";
import type { PlacedElement } from "../../graph/layout.ts";
import { layoutOffThread } from "../../graph/layoutOffThread.ts";
import { withFiles } from "../../lib/diff.ts";
import { rowFor, useCoverage } from "../../lib/coverage.ts";
import { runChangedFiles, useTests } from "../../lib/tests.ts";
import { patchLine, patchRuleLine } from "@pervidere/schema/coverage";
import { type ChangesCov, ChangesCovContext, changesElementCov, coverageUnavailable, riskCount, useChangesCoverage, useChangesCov } from "./changesCoverage.ts";
import { CovGlyph } from "../coverage/CovGlyph.tsx";
import { ARROW, callMark, type CompareData, coverageSource, type DeltaMark, elementMark, elementRows, otherRuns, renderMark, totalsDelta, totalsText } from "../../lib/coverageCompare.ts";
import { type ElementCov, elementCoverage } from "../../lib/coverageLens.ts";
import { type CompareMarks, CompareMarksContext, useCompareMarks } from "./compareMarks.ts";
import { ensureRunFiles, fetchRunFiles, fetchRunSummary, runFileOf } from "../../lib/coverage.ts";
import { useRunChooser } from "../../lib/coverageCompareOpen.ts";
import { compareElementMenu, type CompareFilter, type CompareMenuContext, compareWindowMenu } from "../coverage/compareMenus.tsx";
import { CompareFileList, CompareHeader } from "./CompareRunsParts.tsx";
import { CoverageCompare } from "./CoverageCompare.tsx";
import type { CoverageSummary } from "@pervidere/schema/coverage";
import { type ChangesHistory, type ChangesPlace, type ChangesScope, type ChangesViewKind, filesByFolder, isProjectElement, type ListedFile, listedFiles, projectFiles, goBackIn, goForwardIn, pickOrder, pushPlace, sameScope, stepPick, wasRenderedIn, wasUsedIn, groupSharedLayouts, hangGone, oldSpot, type OldSpot, placeByOld } from "../../lib/allChanges.ts";
import { type ChangedElement, type ChangedLines, changedDeclarations, type ElementChange, fileNodeOf, loadFileLines, type RemovedDeclaration } from "../../lib/changedElements.ts";
import { formatCondition } from "../../lib/conditions.ts";
import { displayName } from "../../lib/displayName.ts";
import { KIND_META } from "../../lib/kinds.tsx";
import { useGitStatus } from "../../lib/gitStatus.ts";
import { closeCompareDialog, type Comparison, openRunsCompare, refreshComparison, useCompareDialog } from "../../lib/compareDialog.ts";
import { runBranch, runnableSha, stopBranchRun, useBranchRun } from "../../lib/branchRun.ts";
import { openInBrowser } from "../../lib/pluginLinks.ts";
import { copyText } from "../menus/menuParts.ts";
import { FileIcon } from "../views/HitCode.tsx";
import { usePersistentState } from "../../lib/settings.ts";
import { useExplorer, useRelationFilter, type ViewMode } from "../../store.ts";
import { VIEWS } from "../../lib/views.tsx";
import { RelationFilters } from "../canvas/CanvasChrome.tsx";
import { useCanvasEdges } from "../canvas/edges.ts";
import { EdgeLabelLayer } from "../canvas/edgeLabelLayer.ts";
import { useCanvasNodes, useRelated } from "../canvas/nodes.ts";
import { ConditionEdge } from "../ConditionEdge.tsx";
import { edgeHoverProps } from "../canvas/edgeHover.ts";
import { LodContext, lodOf } from "../lod.ts";
import { NodeIcon } from "../NodeIcon.tsx";
import { DiagramCovProvider } from "../coverage/diagramCovStore.tsx";
import { CardNode } from "../nodes/CardNode.tsx";
import { FrameNode } from "../nodes/FrameNode.tsx";
import type { ElementFlowNode } from "../nodes/types.ts";
import { ChangesCode } from "./ChangesCode.tsx";
import { ComparePreview } from "./ComparePreview.tsx";
import { staticPageOf } from "../../lib/comparePreview.ts";
import { type CodeReview, CodeReviewContext } from "./codeReview.ts";
import { ReviewPanel } from "./ReviewPanel.tsx";
import { type ChangesMenuContext, changesMenuAt, goneKey } from "./changesMenu.tsx";
import { openMenu } from "../../lib/menuHost.ts";
import { ReviewPopover } from "../review/ReviewThreads.tsx";
import { addDraft, type DraftComment, loadDrafts, loadReview, removeDraft, reviewKey, updateDraft, useDrafts, useReview, writeReview } from "../../lib/review.ts";
import "../canvas.css";
import { CodeFind } from "../CodeFind.tsx";
import "../picker/picker.css";
import "../views/views.css";
import { FolderRow } from "./FolderLabel.tsx";
import "./git.css";

/*
 * Show all changes: every working-tree change (the Changes view's list) in one read-only window.
 * Left, the changed files, the declarations their changes touch and the ones they removed. Picking
 * one FOCUSES the views on it, it doesn't cut them down: each view keeps every change and goes to
 * the pick (the diagram zooms to it and dims the rest, the trees and the code scroll to it), so a
 * pick never redraws or re-lays out anything. "Only this" on the diagram cuts it down instead (with
 * what the pick uses and what uses it, so one file still has company). The views:
 *   Diagram     the changed declarations in their files, drawn and laid out as the diagram draws
 *               a comparison (its cards, its layout in its mode; cards can be dragged here),
 *               optionally with what they use and what uses them, unchanged ones dimmed; the
 *               relations it draws follow the diagram's own filter (the same RelationFilters button);
 *   Render tree every entry point's render tree cut down to the branches that reach a change (routes
 *               under one shared layout drawn once), then the changes no route reaches (Next's error
 *               / not-found files…);
 *   Call tree   what each changed component, hook or function calls and renders, who calls and renders it;
 *   Code        every file's diff, each in its own box (ChangesCode.tsx).
 * A pick the drawn views can't show (styles, a file the scan doesn't read, a deleted file, a removed
 * declaration) shows its diff in their place.
 * The window has its own Back / Forward through what was picked and in which view (buttons, ⌘[ / ⌘],
 * Alt+← / →, the mouse's buttons): while it's open none of them reach the main window's history.
 * Keys: ↑ / ↓ in the list, F7 / ⇧F7 or J / K for the next / previous change.
 * Nothing here edits, selects on the main diagram or moves the main view.
 */

type ViewKind = ChangesViewKind;
type Scope = ChangesScope;
/** The dialog's views, each as the app's own view of the same kind (its name and icon). */
const CHANGE_VIEWS: [ViewKind, ViewMode][] = [["diagram", "diagram"], ["render", "tree"], ["calls", "calls"], ["code", "code"], ["preview", "preview"]];

/** A / M / D, the same letters everywhere in the window (an untracked file is added: its tooltip says untracked). */
const LETTER: Record<GitStatusFile["status"], string> = { modified: "M", added: "A", untracked: "A", deleted: "D", renamed: "R" };
const STATUS_WORD: Record<GitStatusFile["status"], string> = { modified: "modified", added: "added", untracked: "added (untracked)", deleted: "deleted", renamed: "renamed" };
const MARK: Record<ElementChange, string> = { added: "A", changed: "M" };
const baseName = (p: string) => p.slice(p.lastIndexOf("/") + 1);
const dirName = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
/** Most changed declarations drawn at once (the rest: "Only this" on a file). */
const DIAGRAM_MAX = 160;
/** With All files: the changes first, then the rest of the project, up to this many. */
const DIAGRAM_MAX_ALL = 600;
const SIDE_WIDTH = 300;
const clampSide = (w: number) => Math.min(640, Math.max(200, Math.round(w)));

/** A removed declaration with where it was and which changed files used it. */
export interface RemovedHere extends RemovedDeclaration {
  path: string;
  usedIn: string[];
  /** Changed files that rendered it (`<Name`) before the change (its own file included). */
  renderedIn: string[];
  /** Where each of those files had it (by path): the trees put it back there, not at the end. */
  spots: Record<string, OldSpot>;
}

/** A removed component in the render tree, under what rendered it: `gone|<path>|<name>`. */
const ghostId = (r: RemovedHere) => `gone|${r.path}|${r.name}`;

/**
 * What the window shows: the project's snapshot with the working tree's changes against HEAD (or the
 * base), or a comparison's snapshot (the head of a pull / merge request or branch) with what it
 * changes against its base. Files are read then (`base`) and now (`head`: "worktree" or a commit).
 */
export interface ChangesSource {
  snapshot: Snapshot;
  index: GraphIndex;
  /** The commit the changes are against. */
  base: string;
  /** Where the files are now: the working tree, or the compared head commit. */
  head: string;
  files: GitStatusFile[];
  /** Names the list (a new key: everything read again). */
  key: string;
  /** A comparison's diff (its request, for review comments). */
  diff?: SnapshotDiff;
}

/** The working tree's changes (the Changes view's list) as a source. */
function worktreeSource(snapshot: Snapshot, index: GraphIndex, status: GitStatus | undefined, files: GitStatusFile[]): ChangesSource | undefined {
  const sha = status?.compared?.sha;
  if (!sha) return undefined;
  // git status is asked again every few seconds and comes back as a new object each time: everything
  // follows what it says (the key), not the object, or the views would be redrawn on every poll
  const key = `${snapshot.rootDir}|${sha}|${files.map((f) => `${f.path}:${f.from ?? ""}:${f.status}:${f.additions}/${f.deletions}`).join(",")}`;
  return { snapshot, index, base: sha, head: "worktree", files, key };
}

/** A comparison's changes as a source (its snapshot is the head's). */
function comparisonSource(snapshot: Snapshot, index: GraphIndex): ChangesSource | undefined {
  const d = snapshot.diff;
  if (!d) return undefined;
  const files: GitStatusFile[] = d.files.map((f) => ({ path: f.path, status: f.status, ...(f.from ? { from: f.from } : {}), additions: f.additions, deletions: f.deletions }));
  return { snapshot, index, base: d.compared, head: d.head.worktree ? "worktree" : d.head.sha, files, key: `${snapshot.rootDir}|${d.compared}|${d.head.sha}|${files.length}`, diff: d };
}

/** What every changed file's changes touch, read once the window opens (and again when the list changes). */
function useAllChanges(src: ChangesSource) {
  const { snapshot, base: sha, head, key } = src;
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` names what's read
  const files = useMemo(() => src.files, [key]);
  const [loaded, setLoaded] = useState<{ key: string; lines: Map<string, ChangedLines> }>();
  useEffect(() => {
    let live = true;
    void Promise.all(
      files.map(async (f) => {
        try {
          return [f.path, await loadFileLines(snapshot.rootDir, sha, f, head)] as const;
        } catch {
          return [f.path, { added: new Set<number>(), touched: new Set<number>() } as ChangedLines] as const;
        }
      }),
    ).then((entries) => live && setLoaded({ key, lines: new Map(entries) }));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` names everything read
  }, [key]);
  const lines = loaded?.key === key ? loaded.lines : undefined;
  const byFile = useMemo(() => (lines ? new Map(files.map((f) => [f.path, changedDeclarations(snapshot, f.path, lines.get(f.path)!)])) : undefined), [lines, files, snapshot]);
  /** What each file's change removed, and the changed files that used it. */
  const removed = useMemo(() => {
    if (!lines) return undefined;
    const before = new Map<string, string>();
    const now = new Map<string, string>();
    for (const [p, l] of lines) {
      if (l.before !== undefined) before.set(p, l.before);
      if (l.after !== undefined) now.set(p, l.after);
    }
    const m = new Map<string, RemovedHere[]>();
    for (const [p, l] of lines)
      if (l.removed?.length)
        m.set(
          p,
          l.removed.map((r) => {
            const usedIn = wasUsedIn(r.name, p, before, now);
            const renderedIn = wasRenderedIn(r.name, before, now);
            const spots: Record<string, OldSpot> = {};
            for (const path of renderedIn) {
              const spot = oldSpot(before.get(path)!, r.name, "render");
              if (spot && (spot.host !== r.name || path !== p)) spots[path] = spot;
            }
            for (const path of usedIn) {
              const spot = spots[path] ? undefined : oldSpot(before.get(path)!, r.name, "use");
              if (spot) spots[path] = spot;
            }
            return { ...r, path: p, usedIn, renderedIn, spots };
          }),
        );
    return m;
  }, [lines]);
  /** Every changed element (and changed file's node) → added / changed. */
  const changes = useMemo(() => {
    const m = new Map<string, ElementChange>();
    if (!byFile) return m;
    for (const f of files) {
      const fileNode = fileNodeOf(snapshot, f.path);
      if (fileNode && f.status !== "deleted") m.set(fileNode.id, TONE[f.status] === "added" ? "added" : "changed");
      for (const e of byFile.get(f.path) ?? []) m.set(e.node.id, e.change);
    }
    return m;
  }, [byFile, files, snapshot]);
  return { files, byFile, removed, changes, lines };
}

/**
 * The All changes window, mounted once (App.tsx): the working tree's changes, or a comparison of a
 * pull / merge request or branch (lib/compareDialog.ts), each read only.
 */
export function ChangesModal() {
  const open = useCompareDialog((s) => s.open);
  const source = useCompareDialog((s) => s.source);
  const comparison = useCompareDialog((s) => s.comparison);
  const snapshot = useExplorer((s) => s.snapshot);
  const index = useExplorer((s) => s.index);
  const status = useGitStatusSnapshot();
  const statusFiles = status?.files;
  const wt = useMemo(() => (snapshot && index ? worktreeSource(snapshot, index, status, statusFiles ?? []) : undefined), [snapshot, index, status, statusFiles]);
  const cmpSnap = comparison?.snapshot;
  const cmpIndex = comparison?.index;
  const cmp = useMemo(() => (cmpSnap && cmpIndex ? comparisonSource(cmpSnap, cmpIndex) : undefined), [cmpSnap, cmpIndex]);
  const comparing = source === "compare" && !!comparison;
  const runs = useCompareDialog((s) => (s.source === "coverage" ? s.coverage : undefined));
  if (!comparing && (!snapshot || !index)) return null;
  const onOpenChange = (o: boolean) => !o && closeCompareDialog();
  return (
    // the whole window but for the dialog layer's 40px margin on each side (top and bottom alike)
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      // back to what opened it (a Git log row's menu entry: the log's grid, test report m3)
      finalFocusEl={() => {
        const el = useCompareDialog.getState().returnFocus;
        return el?.isConnected ? el : null;
      }}
      title={runs ? "Coverage runs" : comparing ? <CompareTitle comparison={comparison} /> : "All changes"}
      description={runs ? "Two coverage runs compared: the older on the left, the newer on the right · ▲ gained · ▼ lost · read only" : comparing ? compareDescription(comparison) : status?.compared?.unborn ? "Working tree: no commit yet, every file is new · read only" : status?.compared ? `Working tree against ${status.compared.ref === "HEAD" ? "the last commit (HEAD)" : status.compared.ref} · read only` : "Read only"}
      size="cover"
      height="calc(100dvh - 80px)"
      flush
      headerActions={comparing ? <CompareActions comparison={comparison} /> : undefined}
    >
      {runs && snapshot && index ? (
        <CoverageRuns key={`${runs.base}|${runs.head}`} base={runs.base} head={runs.head} snapshot={snapshot} index={index} />
      ) : comparing ? (
        cmp ? (
          <AllChanges key={comparison.file} src={cmp} comparison={comparison} />
        ) : (
          <CompareReading comparison={comparison} />
        )
      ) : wt ? (
        <AllChanges key={snapshot!.rootDir} src={wt} />
      ) : (
        <div className="pv-allch__note">
          <Spinner size="sm" /> Reading git…
        </div>
      )}
    </Modal>
  );
}

/** The changes view's status while it is of the open project. */
function useGitStatusSnapshot(): GitStatus | undefined {
  const rootDir = useExplorer((s) => s.snapshot?.rootDir);
  const dir = useGitStatus((s) => s.dir);
  const status = useGitStatus((s) => s.status);
  return dir === rootDir ? status : undefined;
}

/** A comparison's title: what it compares (the request's number and title, or the branch). */
function CompareTitle({ comparison: c }: { comparison: Comparison }) {
  const d = c.snapshot?.diff;
  const req = d?.head.request;
  const number = req ? `${req.provider === "gitlab" ? "!" : "#"}${req.number}` : "";
  return (
    <span className="pv-allch__title">
      {req ? (
        <>
          <span className="pv-allch__title-text" title={req.title}>{req.title ?? d?.head.ref}</span>
          {req.url ? (
            <button type="button" className="pv-allch__title-n" data-menu="" title={`Open on ${req.provider === "gitlab" ? "GitLab" : "GitHub"}`} onClick={() => openInBrowser(req.url!)} onContextMenu={(e) => openMenu(e, [{ type: "item", value: "open", label: `Open on ${req.provider === "gitlab" ? "GitLab" : "GitHub"}`, onSelect: () => openInBrowser(req.url!) }, { type: "separator" }, { type: "item", value: "copy", label: "Copy link", onSelect: () => copyText(req.url!, "the link") }, { type: "item", value: "copy-n", label: "Copy number", onSelect: () => copyText(number, "the number") }], number)}>
              {number}
            </button>
          ) : (
            <span className="pv-allch__title-n">{number}</span>
          )}
        </>
      ) : (
        c.label
      )}
    </span>
  );
}

/** What a comparison is against: head ← base, from the merge-base or the base's tip. */
function compareDescription(c: Comparison): string {
  const d = c.snapshot?.diff;
  if (!d) return `Reading ${c.label}…`;
  const by = d.head.request?.author ? `by ${d.head.request.author} · ` : "";
  const base = d.base.ref.replace(/^origin\//, "");
  return `${by}into ${base} · ${d.against === "merge-base" ? "since it branched off" : "against the base's tip"} · ${d.files.length} ${d.files.length === 1 ? "file" : "files"} · read only`;
}

/** A comparison's buttons in the window's header: read it again, run it, open it on its host. */
function CompareActions({ comparison: c }: { comparison: Comparison }) {
  const run = useBranchRun();
  const snap = c.snapshot;
  const sha = runnableSha(snap);
  const mine = !!sha && run.sha === sha && run.rootDir === snap?.rootDir;
  const reading = !!c.progress && (c.progress.phase === "structure" || c.progress.phase === "types");
  const url = snap?.diff?.head.request?.url;
  return (
    <>
      {mine && run.phase && (
        <span className="pv-allch__run" title={run.error ?? run.line}>
          {run.phase === "running" && run.url ? (
            <button type="button" className="pv-thread__link" onClick={() => openInBrowser(run.url!)}>
              {run.url} ↗
            </button>
          ) : run.phase === "failed" ? (
            `Run failed: ${run.error ?? ""}`
          ) : (
            `${run.phase}… ${run.line ?? ""}`
          )}
        </span>
      )}
      {sha && (
        <Button size="xs" variant="outline" onClick={() => void (mine && run.phase && run.phase !== "failed" ? stopBranchRun() : runBranch(snap!))} title="This commit in a copy of its own: its dependencies installed and its dev server started (your checkout isn't touched)">
          {mine && run.phase && run.phase !== "failed" ? <IconStop size={12} /> : <IconPlay size={12} />} {mine && run.phase && run.phase !== "failed" ? "Stop" : "Run this branch"}
        </Button>
      )}
      {url && <ActionIconButton label={`Open on ${url.includes("/-/merge_requests/") ? "GitLab" : "GitHub"}`} icon={<IconOpen size={14} />} size="xs" onClick={() => openInBrowser(url)} />}
      <ActionIconButton label={reading ? "Reading…" : "Read it again"} icon={reading ? <Spinner size="xs" /> : <IconRescan size={14} />} size="xs" disabled={reading} onClick={refreshComparison} />
    </>
  );
}

/** A comparison being read: its progress (the panel over the canvas stays out of it), or why it failed. */
function CompareReading({ comparison: c }: { comparison: Comparison }) {
  const p = c.progress;
  if (c.error || p?.phase === "failed")
    return (
      <div className="pv-allch__note" role="alert">
        Couldn't read {c.label}: {c.error ?? p?.message}
      </div>
    );
  if (p?.phase === "cancelled") return <div className="pv-allch__note">Reading {c.label} was stopped.</div>;
  const what = !p || p.stage === "discover" ? "Getting both sides" : p.stage === "parse" && p.parse ? `Reading files · ${p.parse.done} / ${p.parse.total}` : p.stage === "graph" ? "Comparing" : "Adding types";
  return (
    <div className="pv-allch__note" role="status">
      <Spinner size="sm" /> {what}…
    </div>
  );
}

const isTyping = (t: EventTarget | null) => !!(t as HTMLElement | null)?.closest?.("input, textarea, select, [contenteditable]");

/**
 * The window's own Back / Forward keys and mouse buttons, caught before anything else while it's open:
 * the main window's (lib/selectionHistory.ts, the browser's) must not move what's behind it.
 */
function useOwnHistoryKeys(back: () => void, forward: () => void) {
  const go = useRef({ back, forward });
  useEffect(() => {
    go.current = { back, forward };
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      const isBack = (mod && !e.altKey && !e.shiftKey && e.key === "[") || (e.altKey && !mod && !e.shiftKey && e.key === "ArrowLeft");
      const isForward = (mod && !e.altKey && !e.shiftKey && e.key === "]") || (e.altKey && !mod && !e.shiftKey && e.key === "ArrowRight");
      if (!isBack && !isForward) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (isTyping(e.target)) return;
      if (isBack) go.current.back();
      else go.current.forward();
    };
    const onMouse = (e: MouseEvent) => {
      if (e.button !== 3 && e.button !== 4) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.type !== "mouseup") return;
      if (e.button === 3) go.current.back();
      else go.current.forward();
    };
    window.addEventListener("keydown", onKey, true);
    for (const t of ["mousedown", "mouseup", "auxclick"] as const) window.addEventListener(t, onMouse, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      for (const t of ["mousedown", "mouseup", "auxclick"] as const) window.removeEventListener(t, onMouse, true);
    };
  }, []);
}

function AllChanges({ src, comparison }: { src: ChangesSource; comparison?: Comparison }) {
  const { snapshot, index } = src;
  const { files, byFile, removed, changes, lines } = useAllChanges(src);
  // Coverage (F17, A41): the window's own switch, on at first when the app's lens is; it never touches the lens
  const [covWanted, setCovWanted] = useState(() => useCoverage.getState().mode !== "off");
  const summaries = useCoverage((s) => s.summaries);
  const covReason = useMemo(() => coverageUnavailable(src.head, files.map((f) => f.path), (f) => !!rowFor(f, { summaries })), [src.head, files, summaries]);
  const covOn = covWanted && !covReason;
  const cov = useChangesCoverage(snapshot, lines, covOn);
  const busy = useTests((s) => s.run?.status === "running" || !!s.starting);
  const runChangedNow = () => void runChangedFiles(files.filter((f) => f.status !== "deleted").map((f) => f.path));
  // a pull / merge request compared: its review threads and the drafts kept for it
  const rkey = src.diff ? reviewKey(snapshot) : undefined;
  useEffect(() => {
    if (!rkey) return;
    void loadReview(snapshot);
    loadDrafts(rkey);
  }, [rkey, snapshot]);
  const reviewFor = useReview((s) => s.key);
  const reviewThreads = useReview((s) => s.threads);
  const reviewByNode = useReview((s) => s.byNode);
  const reviewLoading = useReview((s) => s.loading);
  const reviewError = useReview((s) => s.error);
  const drafts = useDrafts((s) => (s.key === rkey ? s.drafts : NO_DRAFTS));
  const threads = rkey && reviewFor === rkey ? reviewThreads : NO_THREADS;
  const [flash, setFlash] = useState<string>();
  const review = useMemo<CodeReview | undefined>(
    () =>
      rkey
        ? {
            threads,
            drafts,
            actions: {
              reply: async (t, body) => void (await writeReview(snapshot, "reply", { thread: t.id, body })),
              resolve: async (t, resolved) => void (await writeReview(snapshot, "resolve", { thread: t.id, resolved })),
            },
            add: async (c, now) => (now ? void (await writeReview(snapshot, "comment", { comment: c })) : addDraft(c)),
            editDraft: updateDraft,
            removeDraft,
            flash,
          }
        : undefined,
    [rkey, threads, drafts, snapshot, flash],
  );
  const [lastView, setLastView] = usePersistentState<ViewKind>("pervidere.allChangesView", "diagram");
  // a comparison opened at a file (the Git panel's commit file rows, F7) starts there
  // (so does a deleted file picked in Changes, in Code: what was in it)
  const [history, setHistory] = useState<ChangesHistory>(() => {
    const { source, startAt } = useCompareDialog.getState();
    const file = source === "worktree" ? startAt : undefined;
    return { stack: [file ? { scope: { kind: "file", path: file }, view: "code" } : { scope: comparison?.scope ?? { kind: "all" }, view: lastView }], i: 0 };
  });
  const { scope, view } = history.stack[history.i]!;
  useEffect(() => setLastView(view), [view, setLastView]);
  const go = useCallback((p: Partial<ChangesPlace>) => setHistory((h) => pushPlace(h, { ...h.stack[h.i]!, ...p })), []);
  const setScope = useCallback((s: Scope) => go({ scope: s }), [go]);
  const back = useCallback(() => setHistory(goBackIn), []);
  const forward = useCallback(() => setHistory(goForwardIn), []);
  useOwnHistoryKeys(back, forward);
  // All files: every scanned file of the project listed, drawn and shown too (unchanged ones plain)
  const [allFiles, setAllFiles] = usePersistentState("pervidere.allChangesAllFiles", false);
  const everyFile = useMemo(() => (allFiles ? projectFiles(snapshot) : undefined), [allFiles, snapshot]);
  const listed = useMemo(() => listedFiles(files, everyFile), [files, everyFile]);
  const unchangedFiles = useMemo(() => listed.filter((f) => f.status === "unchanged").map((f) => f.path), [listed]);
  // the file of each change: a click on an added or changed element in a view goes to it here (with
  // All files, any element of the project)
  const fileOfChange = useMemo(() => {
    const m = new Map<string, { path: string; isFile: boolean }>();
    if (allFiles) for (const n of Object.values(snapshot.nodes)) if (isProjectElement(n)) m.set(n.id, { path: n.filePath, isFile: n.kind === "module" || !!n.file });
    for (const f of files) {
      const fileNode = fileNodeOf(snapshot, f.path);
      if (fileNode) m.set(fileNode.id, { path: f.path, isFile: true });
      for (const e of byFile?.get(f.path) ?? []) m.set(e.node.id, { path: f.path, isFile: false });
    }
    return m;
  }, [files, byFile, snapshot, allFiles]);
  const openChange = useCallback(
    (id: string) => {
      const at = fileOfChange.get(id);
      if (!at) return;
      const next: Scope = at.isFile ? { kind: "file", path: at.path } : { kind: "el", id, path: at.path };
      // the pick again: unpicked (all changes)
      setHistory((h) => pushPlace(h, { ...h.stack[h.i]!, scope: sameScope(h.stack[h.i]!.scope, next) ? { kind: "all" } : next }));
    },
    [fileOfChange],
  );
  const pickAll = useCallback(() => setScope({ kind: "all" }), [setScope]);
  const showIn = useCallback((id: string, v: ViewKind) => {
    const at = fileOfChange.get(id);
    if (!at) return;
    go({ scope: at.isFile ? { kind: "file", path: at.path } : { kind: "el", id, path: at.path }, view: v });
  }, [fileOfChange, go]);
  const openRemoved = useCallback((r: RemovedHere) => setScope({ kind: "gone", path: r.path, name: r.name, line: r.line }), [setScope]);
  // every change, and what the pick is about (undefined: all of them)
  const all = useMemo(() => new Set(changes.keys()), [changes]);
  // what the views draw: the changes, or with All files every element of the project (changes first)
  const drawn = useMemo<ReadonlySet<string>>(() => (allFiles ? new Set([...all, ...Object.values(snapshot.nodes).filter(isProjectElement).map((n) => n.id)]) : all), [allFiles, all, snapshot]);
  const focus = useMemo<ReadonlySet<string> | undefined>(() => {
    if (scope.kind === "all") return undefined;
    if (scope.kind === "el") return new Set([scope.id]);
    if (scope.kind === "gone") return new Set();
    if (!files.some((f) => f.path === scope.path)) {
      // an unchanged file (All files): all of it
      return new Set(Object.values(snapshot.nodes).filter((n) => n.filePath === scope.path && isProjectElement(n) && (n.kind !== "module" || !!fileNodeOf(snapshot, scope.path))).map((n) => n.id));
    }
    const s = new Set((byFile?.get(scope.path) ?? []).map((e) => e.node.id));
    const fileNode = fileNodeOf(snapshot, scope.path);
    if (fileNode && changes.has(fileNode.id)) s.add(fileNode.id);
    return s;
  }, [scope, byFile, changes, snapshot, files]);
  const [only, setOnly] = usePersistentState("pervidere.allChangesOnly", false);
  const removedAll = useMemo(() => [...(removed?.values() ?? [])].flat(), [removed]);
  // a removed component goes where it was rendered: under the (changed) components of the files that rendered it
  const ghosts = useMemo(() => {
    const m = new Map<string, RemovedHere[]>();
    for (const r of removedAll) {
      for (const path of r.renderedIn) {
        // the component the old text rendered it in, when it's still there; else the file's changed ones
        const spot = r.spots[path];
        const own = spot?.host ? Object.values(snapshot.nodes).find((n) => n.filePath === path && n.name === spot.host && n.kind === "component" && !isFileLikeNode(n)) : undefined;
        const changed = (byFile?.get(path) ?? []).filter((e) => e.node.kind === "component").map((e) => e.node.id);
        const hosts = own ? [own.id] : changed.length ? changed : Object.values(snapshot.nodes).filter((n) => n.filePath === path && n.kind === "component").map((n) => n.id);
        for (const h of hosts) {
          const at = m.get(h) ?? [];
          const same = at.findIndex((x) => x.name === r.name);
          // one row per name: the component itself (its own file), not a wrapper of it in the host's file
          if (same < 0) at.push(r);
          else if (at[same]!.path === path && r.path !== path) at[same] = r;
          m.set(h, at);
        }
      }
    }
    return m;
  }, [removedAll, byFile, snapshot]);
  const removedShown = scope.kind === "all" ? removedAll : removedAll.filter((r) => r.path === (scope as { path: string }).path);
  // the next / previous change, in the list's order
  const order = useMemo(() => pickOrder(files, byFile, removed), [files, byFile, removed]);
  const step = (d: 1 | -1) => {
    const next = stepPick(order, scope, d);
    if (next) setScope(next);
  };
  const onKeyDown = (e: ReactKeyboardEvent) => {
    if (isTyping(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
    const d = e.key === "F7" ? (e.shiftKey ? -1 : 1) : !e.shiftKey && (e.key === "j" || e.key === "k") ? (e.key === "j" ? 1 : -1) : 0;
    if (!d) return;
    e.preventDefault();
    step(d);
  };
  // the file the Code view is scrolled to (marked in the list)
  const [inView, setInView] = useState<string>();
  const [side, setSide] = usePersistentState("pervidere.allChangesSide", SIDE_WIDTH);
  // declarations, not the files they're in
  const counted = focus ?? all;
  const changedCount = [...counted].filter((id) => changes.has(id) && snapshot.nodes[id]?.kind !== "module").length + (scope.kind === "gone" ? 1 : 0);
  const pickedFile = scope.kind === "all" ? undefined : files.find((f) => f.path === scope.path);
  const element = scope.kind === "el" ? snapshot.nodes[scope.id] : undefined;
  // Live preview (a comparison's): kept once opened, so its pages stay as they were across views
  const [previewSeen, setPreviewSeen] = useState(false);
  if (view === "preview" && !previewSeen) setPreviewSeen(true);
  const pickOnPage = useCallback(
    (id: string) => {
      const n = snapshot.nodes[id];
      if (n?.filePath) setScope({ kind: "el", id, path: n.filePath });
    },
    [snapshot, setScope],
  );
  const pagePath = scope.kind === "all" ? undefined : staticPageOf(snapshot, scope.path);
  const goPath = useMemo(() => (pagePath ? { path: pagePath, n: history.i } : undefined), [pagePath, history.i]);
  // a pick the drawn views have nothing to draw for: its diff in their place
  const notDrawn = scope.kind === "gone" ? "a declaration the change removed" : scope.kind === "file" && !focus?.size ? (pickedFile?.status === "deleted" ? "a deleted file" : "the scan doesn't read this file") : undefined;
  const code = (only?: GitStatusFile[]) => (
    <ChangesCode
      rootDir={snapshot.rootDir}
      sha={src.base}
      head={src.head}
      files={only ?? files}
      unchanged={only ? undefined : unchangedFiles}
      focus={scope}
      element={element}
      onPickFile={(path) => setScope({ kind: "file", path })}
      onVisible={only ? undefined : setInView}
    />
  );
  const root = useRef<HTMLDivElement>(null);
  // the views' box: ⌘F finds in the code shown there (the Code tab, a pick's diff in another tab's place)
  const viewBox = useRef<HTMLDivElement>(null);
  const changedPaths = useMemo(() => new Set(files.map((f) => f.path)), [files]);
  const menuCtx: ChangesMenuContext = {
    snapshot,
    scope,
    view,
    views: CHANGE_VIEWS.filter(([value]) => value !== "preview" || !!comparison).map(([value, of]) => {
      const v = VIEWS.find((x) => x.value === of)!;
      return { value, label: v.label, icon: v.icon };
    }),
    pick: setScope,
    showIn: (id, v) => (fileOfChange.has(id) ? showIn(id, v) : snapshot.nodes[id]?.filePath && go({ scope: { kind: "el", id, path: snapshot.nodes[id]!.filePath }, view: v })),
    go,
    back: history.i > 0 ? back : undefined,
    forward: history.i < history.stack.length - 1 ? forward : undefined,
    allFiles,
    setAllFiles,
    worktree: !comparison,
    changed: changedPaths,
    coverage: { on: covOn, reason: covReason, toggle: () => setCovWanted(!covOn) },
    runChanged: comparison ? undefined : runChangedNow,
  };
  return (
    // the dialog is a portal: React would bubble its events on to the side panel that opened it
    // (the file tree's own right-click menu, its keys); they end here
    <div
      className="pv-allch"
      ref={root}
      onKeyDown={(e) => {
        onKeyDown(e);
        e.stopPropagation();
      }}
      onContextMenu={(e) => {
        e.stopPropagation();
        if (e.defaultPrevented || isTyping(e.target)) return;
        const { entries, title } = changesMenuAt(e.target, menuCtx);
        if (entries.length) openMenu(e, entries, title);
        else e.preventDefault();
      }}
    >
      <aside className="pv-allch__side" aria-label="Changed files" style={{ width: side }}>
        <div className="pv-allch__side-head">
          <SegmentedControl
            look="line"
            label="Files listed"
            value={allFiles ? "all" : "changed"}
            onValueChange={(v) => setAllFiles(v === "all")}
            options={[
              { value: "changed", label: "Changed", title: "Only the changed files (and what their changes touch)" },
              { value: "all", label: "All files", title: "Every file of the project: the changed ones marked, the others plain, in every view" },
            ]}
          />
        </div>
        <ChangedEndpoints snapshot={snapshot} index={index} changes={all} />
        <ChangedFilesTree snapshot={snapshot} files={files} listed={listed} byFile={byFile} removed={removed} scope={scope} inView={view === "code" ? inView : undefined} onScope={setScope} cov={cov} />
        {comparison && (
          <ReviewPanel
            comparison={comparison}
            snapshot={snapshot}
            threads={threads}
            drafts={drafts}
            loading={!!rkey && reviewLoading}
            error={rkey ? reviewError : undefined}
            menuHost={root}
            onPick={(path, id) => {
              go({ scope: { kind: "file", path }, view: "code" });
              setFlash(id);
            }}
          />
        )}
        <SideSash width={side} onWidth={setSide} />
      </aside>
      <section className="pv-allch__main">
        <div className="pv-allch__bar">
          <span className="pv-allch__nav">
            <ActionIconButton label="Back (⌘ [ · Alt+←)" icon={<IconBack size={14} />} size="2xs" onClick={back} disabled={history.i === 0} />
            <ActionIconButton label="Forward (⌘ ] · Alt+→)" icon={<IconForward size={14} />} size="2xs" onClick={forward} disabled={history.i >= history.stack.length - 1} />
          </span>
          <SegmentedControl
            look="line"
            label="View"
            value={view}
            onValueChange={(v) => go({ view: v as ViewKind })}
            options={CHANGE_VIEWS.filter(([value]) => value !== "preview" || !!comparison).map(([value, of]) => {
              const v = VIEWS.find((x) => x.value === of)!;
              return { value, label: v.label };
            })}
          />
          {scope.kind === "all" ? <span className="pv-allch__n">{changedCount === 0 ? "no element changed" : changedCount === 1 ? "1 element changed" : `${changedCount} elements changed`}</span> : <Crumbs snapshot={snapshot} scope={scope} element={element} onScope={setScope} />}
          <span className="pv-allch__cov" title={covReason ?? "Coverage of the changed lines: the lens's marks in this window (the app's lens is not changed)"}>
            {/* a plain switch (exempt from the menu rule: the window's menu covers it), said in the PR */}
            <Switch checked={covOn} disabled={!!covReason} onCheckedChange={setCovWanted} label="Coverage">
              Coverage
            </Switch>
            {cov && (
              <span className="pv-allch__patch" data-act="allch-patch" title={patchRuleLine(cov.total)}>
                {patchLine(cov.total)}
              </span>
            )}
          </span>
          {(!comparison || covReason === "Run coverage first") && <RunMenu busy={busy} onChanged={comparison ? undefined : runChangedNow} container={root} />}
        </div>
        <CodeReviewContext.Provider value={review}>
        <ChangesCovContext.Provider value={cov}>
        <div className="pv-allch__view" ref={viewBox}>
          {comparison && previewSeen && (
            <ComparePreview comparison={comparison} snapshot={snapshot} index={index} shown={scope.kind === "el" ? scope.id : undefined} goPath={goPath} onPick={pickOnPage} container={root} active={view === "preview"} />
          )}
          {view === "preview" ? null : !byFile ? (
            <div className="pv-allch__note">
              <Spinner size="sm" /> Reading the changes…
            </div>
          ) : !files.length ? (
            <div className="pv-allch__note">No changes.</div>
          ) : view === "code" ? (
            code()
          ) : notDrawn && pickedFile ? (
            <div className="pv-allch__scroll pv-allch__instead">
              <p className="pv-view__note pv-allch__lead">Nothing to draw for {baseName(pickedFile.path)} here ({notDrawn}). Its changes:</p>
              {code([pickedFile])}
            </div>
          ) : !drawn.size ? (
            <div className="pv-allch__note">No scanned element changed (styles, or files the scan doesn't read): see Code.</div>
          ) : view === "diagram" ? (
            <ReactFlowProvider>
              <ChangesDiagram snapshot={snapshot} index={index} review={rkey && reviewFor === rkey ? reviewByNode : NO_REVIEW} all={drawn} max={allFiles ? DIAGRAM_MAX_ALL : DIAGRAM_MAX} pickAny={allFiles} focus={focus} only={only} onOnly={setOnly} changes={changes} removed={removedShown} onOpen={openChange} onOpenRemoved={openRemoved} onAll={pickAll} onShowIn={showIn} menuHost={root} cov={cov} />
            </ReactFlowProvider>
          ) : view === "render" ? (
            <ChangesRenderTree snapshot={snapshot} index={index} ids={drawn} focus={focus} changes={changes} removed={removedShown} ghosts={ghosts} picked={scope} onOpen={openChange} onOpenRemoved={openRemoved} />
          ) : (
            <ChangesCallTree snapshot={snapshot} index={index} ids={allFiles && focus ? new Set([...all, ...focus]) : all} focus={focus} changes={changes} removed={removedShown} onOpen={openChange} onOpenRemoved={openRemoved} />
          )}
          {/* ⌘F in the code: the Code tab, or a pick's diff shown in another tab's place (AC6) */}
          {!!byFile && files.length > 0 && (view === "code" || (view !== "preview" && !!notDrawn && !!pickedFile)) && <CodeFind area={viewBox} place="top" />}
        </div>
        </ChangesCovContext.Provider>
        </CodeReviewContext.Provider>
        {review && <ReviewPopover snapshot={snapshot} dialog actions={review.actions} container={root} />}
      </section>
    </div>
  );
}

/** The window's Run button, with its menu. */
function RunMenu({ busy, onChanged, container }: { busy: boolean; onChanged?: () => void; container: RefObject<HTMLElement | null> }) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  return (
    <>
      <button
        type="button"
        className="pv-allch__covrun"
        data-act="allch-run"
        aria-haspopup="menu"
        aria-expanded={!!at}
        title={busy ? "A run is in progress" : "Run tests"}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setAt({ x: r.left, y: r.bottom + 4 });
        }}
      >
        <IconPlay size={12} /> Run <IconChevronDown size={12} />
      </button>
      <ContextMenu at={at} onClose={() => setAt(null)} title="Run" entries={at ? runMenuEntries({ busy, onChanged }) : []} container={container} />
    </>
  );
}

/** Where the window is: All changes › folders › file › element; All changes and the file go there. */
function Crumbs({ snapshot, scope, element, onScope }: { snapshot: Snapshot; scope: Scope; element?: GraphNode; onScope: (s: Scope) => void }) {
  const dirs = scope.kind === "all" ? [] : dirName(scope.path).split("/").filter(Boolean);
  return (
    <nav className="pv-allch__crumbs" aria-label="What the views show" title={["All changes", ...(scope.kind === "all" ? [] : [scope.path]), ...(scope.kind === "el" ? [element ? displayName(element) : (snapshot.nodes[scope.id]?.name ?? "")] : scope.kind === "gone" ? [scope.name] : [])].join(" › ")}>
      <button type="button" className="pv-allch__crumb" data-m-all="" data-last={scope.kind === "all" || undefined} onClick={() => onScope({ kind: "all" })}>
        All changes
      </button>
      {scope.kind !== "all" && (
        <>
          {dirs.map((d, i) => (
            <Fragment key={i}>
              <span className="pv-allch__sep">›</span>
              <span className="pv-allch__crumb-dir" data-m-dir={dirs.slice(0, i + 1).join("/")}>{d}</span>
            </Fragment>
          ))}
          <span className="pv-allch__sep">›</span>
          <button type="button" className="pv-allch__crumb" data-m-file={scope.path} data-last={scope.kind === "file" || undefined} onClick={() => onScope({ kind: "file", path: scope.path })}>
            {baseName(scope.path)}
          </button>
          {scope.kind === "el" && (
            <>
              <span className="pv-allch__sep">›</span>
              <span className="pv-allch__crumb" data-last data-m-el={scope.id}>
                {element ? displayName(element) : snapshot.nodes[scope.id]?.name}
              </span>
            </>
          )}
          {scope.kind === "gone" && (
            <>
              <span className="pv-allch__sep">›</span>
              <span className="pv-allch__crumb" data-last data-gone data-m-gone={goneKey(scope)}>
                {scope.name}
              </span>
            </>
          )}
        </>
      )}
    </nav>
  );
}

/** The side list's right edge: drag to resize (remembered), double-click for the default width. */
function SideSash({ width, onWidth }: { width: number; onWidth: (w: number) => void }) {
  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startX = e.clientX;
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => onWidth(clampSide(width + ev.clientX - startX));
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
  };
  return <div className="pv-allch__sash" role="separator" aria-orientation="vertical" aria-label="Resize the list" title="Drag to resize · double-click to reset" onPointerDown={onPointerDown} onDoubleClick={() => onWidth(SIDE_WIDTH)} />;
}

/* ---------------------------------------------------------------- the left tree */

function ChangedFilesTree({
  snapshot,
  files,
  listed,
  byFile,
  removed,
  scope,
  inView,
  onScope,
  cov,
}: {
  cov?: ChangesCov;
  snapshot: Snapshot;
  files: GitStatusFile[];
  /** The rows: the changed files, with All files every other one too (unchanged). */
  listed: ListedFile[];
  byFile?: Map<string, ChangedElement[]>;
  removed?: Map<string, RemovedHere[]>;
  scope: Scope;
  inView?: string;
  onScope: (s: Scope) => void;
}) {
  const inside = useInsideFiles(snapshot.rootDir);
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  // unchanged files start closed (their elements shown once opened)
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const folders = useMemo(() => filesByFolder(listed), [listed]);
  const flip = (k: string) => setClosed((c) => (c.has(k) ? new Set([...c].filter((x) => x !== k)) : new Set([...c, k])));
  // a change picked from a view (or Back / Forward): its row brought into sight
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    list.current?.querySelector("[data-on]")?.scrollIntoView({ block: "nearest" });
  }, [scope]);
  // ↑ / ↓ go to the row above / below (and pick it), as an IDE's changes list does
  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    if (e.altKey || e.metaKey || e.ctrlKey) return;
    const rows = [...(list.current?.querySelectorAll<HTMLButtonElement>("button[role=treeitem]") ?? [])];
    const at = rows.indexOf(document.activeElement as HTMLButtonElement);
    const next = rows[at < 0 ? 0 : Math.min(rows.length - 1, Math.max(0, at + (e.key === "ArrowDown" ? 1 : -1)))];
    if (!next) return;
    e.preventDefault();
    next.focus();
    next.click();
  };
  const totals = files.reduce((t, f) => ({ add: t.add + f.additions, del: t.del + f.deletions }), { add: 0, del: 0 });
  return (
    <div className="pv-tree pv-allch__tree" role="tree" aria-label="Changed files" ref={list} onKeyDown={onKeyDown}>
      <button type="button" role="treeitem" className="pv-tree__row pv-allch__row" aria-selected={scope.kind === "all"} data-on={scope.kind === "all" || undefined} onClick={() => onScope({ kind: "all" })}>
        <span className="pv-tree__icon">
          <IconFiles size={14} />
        </span>
        <span className="pv-tree__name">All changes</span>
        <span className="pv-scm__counts">
          <span className="pv-allch__dim">{files.length} {files.length === 1 ? "file" : "files"}</span>
          {totals.add > 0 && <span className="pv-scm__add">+{totals.add}</span>}
          {totals.del > 0 && <span className="pv-scm__del">−{totals.del}</span>}
        </span>
      </button>
      {folders.map(([dir, of]) => (
        <div key={dir} role="group" aria-label={dir || "project root"}>
          <FolderRow dir={dir} open={!closed.has(`dir:${dir}`)} onFlip={() => flip(`dir:${dir}`)} />
          {!closed.has(`dir:${dir}`) && of.map((lf) => {
            if (lf.status === "unchanged")
              return (
                <UnchangedFile
                  key={lf.path}
                  snapshot={snapshot}
                  path={lf.path}
                  scope={scope}
                  open={opened.has(lf.path) || (scope.kind === "el" && scope.path === lf.path)}
                  inView={inView === lf.path}
                  onFlip={() => setOpened((o) => (o.has(lf.path) ? new Set([...o].filter((x) => x !== lf.path)) : new Set([...o, lf.path])))}
                  onScope={onScope}
                />
              );
            const f = lf;
            const els = (inside && byFile?.get(f.path)) || [];
            const gone = (inside && removed?.get(f.path)) || [];
            const kids = els.length + gone.length;
            const isOpen = !closed.has(f.path) || (scope.kind !== "all" && scope.kind !== "file" && scope.path === f.path);
            const deleted = f.status === "deleted";
            const on = scope.kind === "file" && scope.path === f.path;
            const unscanned = !!byFile && !deleted && fileNodeOf(snapshot, f.path) === undefined;
            return (
              <Fragment key={f.path}>
                <button
                  type="button"
                  role="treeitem"
                  aria-expanded={kids ? isOpen : undefined}
                  aria-selected={on}
                  data-on={on || undefined}
                  data-inview={(inView === f.path && !on) || undefined}
                  className="pv-tree__row pv-allch__row"
                  data-gone={deleted || undefined}
                  data-m-file={f.path}
                  title={`${f.path}${f.from ? ` (from ${f.from})` : ""} · ${STATUS_WORD[f.status]}${unscanned ? " · not scanned: shown in Code" : ""}`}
                  onClick={(e) => onScope(on && e.detail > 0 ? { kind: "all" } : { kind: "file", path: f.path })}
                  onKeyDown={(e) => {
                    if ((e.key === "ArrowRight" && !isOpen) || (e.key === "ArrowLeft" && isOpen)) flip(f.path);
                  }}
                >
                  <span
                    aria-hidden
                    className="pv-tree__chev"
                    onClick={(e) => {
                      if (!kids) return;
                      e.stopPropagation();
                      flip(f.path);
                    }}
                  >
                    {kids ? isOpen ? <IconChevronDown size={11} /> : <IconChevronRight size={11} /> : null}
                  </span>
                  <span className="pv-tree__icon" data-unscanned={unscanned || undefined}>
                    <FileIcon file={f.path} />
                  </span>
                  <span className="pv-tree__name" data-change={TONE[f.status]}>
                    {baseName(f.path)}
                  </span>
                  {cov && riskCount(cov.patches.get(f.path)) > 0 && (
                    <span className="pv-cov-risk pv-allch__risk" data-act="allch-risk" title={`${riskCount(cov.patches.get(f.path))} changed lines never ran or ran partly`}>
                      ⚠ {riskCount(cov.patches.get(f.path))}
                    </span>
                  )}
                  <span className="pv-scm__counts">
                    {f.additions > 0 && <span className="pv-scm__add">+{f.additions}</span>}
                    {f.deletions > 0 && <span className="pv-scm__del">−{f.deletions}</span>}
                  </span>
                  <span className="pv-tree__change pv-scm__letter" data-change={TONE[f.status]}>
                    {LETTER[f.status]}
                  </span>
                </button>
                {isOpen &&
                  els.map((e) => {
                    const elOn = scope.kind === "el" && scope.id === e.node.id;
                    return (
                      <button
                        key={e.node.id}
                        type="button"
                        role="treeitem"
                        aria-selected={elOn}
                        data-on={elOn || undefined}
                        className="pv-tree__row pv-scm__el pv-allch__row"
                        data-m-el={e.node.id}
                        title={`${e.node.name} · ${e.change} · line ${e.line}`}
                        onClick={(ev) => onScope(elOn && ev.detail > 0 ? { kind: "all" } : { kind: "el", id: e.node.id, path: f.path })}
                      >
                        <span className="pv-tree__icon" data-kind={e.node.kind}>
                          <NodeIcon node={e.node} size={13} />
                        </span>
                        <span className="pv-tree__name">{displayName(e.node)}</span>
                        <span className="pv-tree__change pv-scm__letter" data-change={e.change}>
                          {MARK[e.change]}
                        </span>
                      </button>
                    );
                  })}
                {isOpen &&
                  gone.map((r) => {
                    const rOn = scope.kind === "gone" && scope.path === f.path && scope.name === r.name;
                    return (
                      <button
                        key={`gone:${r.name}`}
                        type="button"
                        role="treeitem"
                        aria-selected={rOn}
                        data-on={rOn || undefined}
                        data-gone
                        data-m-gone={goneKey({ path: f.path, name: r.name, line: r.line })}
                        className="pv-tree__row pv-scm__el pv-allch__row"
                        title={`${r.name} · removed (was line ${r.line})${r.usedIn.length ? ` · was used in ${r.usedIn.join(", ")}` : ""}`}
                        onClick={() => onScope({ kind: "gone", path: f.path, name: r.name, line: r.line })}
                      >
                        <span className="pv-tree__icon" data-kind={r.kind === "value" ? "function" : r.kind}>
                          <IconFile size={13} />
                        </span>
                        <span className="pv-tree__name">{r.name}</span>
                        <span className="pv-tree__change pv-scm__letter" data-change="removed">
                          D
                        </span>
                      </button>
                    );
                  })}
              </Fragment>
            );
          })}
        </div>
      ))}
    </div>
  );
}

/** An unchanged file in the list (All files): plain, its elements under it once opened. */
function UnchangedFile({ snapshot, path, scope, open, inView, onFlip, onScope }: { snapshot: Snapshot; path: string; scope: Scope; open: boolean; inView: boolean; onFlip: () => void; onScope: (s: Scope) => void }) {
  const els = useMemo(
    () =>
      Object.values(snapshot.nodes)
        .filter((n) => n.filePath === path && n.kind !== "module" && !n.file && isProjectElement(n) && n.loc)
        .sort((a, b) => a.loc!.line - b.loc!.line),
    [snapshot, path],
  );
  const on = scope.kind === "file" && scope.path === path;
  return (
    <>
      <button
        type="button"
        role="treeitem"
        aria-expanded={els.length ? open : undefined}
        aria-selected={on}
        data-on={on || undefined}
        data-inview={(inView && !on) || undefined}
        data-unchanged=""
        data-m-file={path}
        className="pv-tree__row pv-allch__row"
        title={`${path} · unchanged`}
        onClick={(e) => onScope(on && e.detail > 0 ? { kind: "all" } : { kind: "file", path })}
        onKeyDown={(e) => {
          if ((e.key === "ArrowRight" && !open) || (e.key === "ArrowLeft" && open)) onFlip();
        }}
      >
        <span
          aria-hidden
          className="pv-tree__chev"
          onClick={(e) => {
            if (!els.length) return;
            e.stopPropagation();
            onFlip();
          }}
        >
          {els.length ? open ? <IconChevronDown size={11} /> : <IconChevronRight size={11} /> : null}
        </span>
        <span className="pv-tree__icon">
          <FileIcon file={path} />
        </span>
        <span className="pv-tree__name">{baseName(path)}</span>
      </button>
      {open &&
        els.map((n) => {
          const elOn = scope.kind === "el" && scope.id === n.id;
          return (
            <button
              key={n.id}
              type="button"
              role="treeitem"
              aria-selected={elOn}
              data-on={elOn || undefined}
              data-unchanged=""
              data-m-el={n.id}
              className="pv-tree__row pv-scm__el pv-allch__row"
              title={`${n.name} · unchanged · line ${n.loc!.line}`}
              onClick={(ev) => onScope(elOn && ev.detail > 0 ? { kind: "all" } : { kind: "el", id: n.id, path })}
            >
              <span className="pv-tree__icon" data-kind={n.kind}>
                <NodeIcon node={n} size={13} />
              </span>
              <span className="pv-tree__name">{displayName(n)}</span>
            </button>
          );
        })}
    </>
  );
}

/** What the change removed, under a view: each goes to its diff; where it was used. */
function RemovedList({ removed, onOpen, compact }: { removed: RemovedHere[]; onOpen: (r: RemovedHere) => void; compact?: boolean }) {
  if (!removed.length) return null;
  const rows = (
    <div role="list" aria-label="Removed">
      {removed.map((r) => (
        <button key={`${r.path}:${r.name}`} type="button" role="listitem" data-m-gone={goneKey(r)} className="pv-allch__removed-row" title={`${r.path}, line ${r.line} (before the change): show its diff`} onClick={() => onOpen(r)}>
          <span className="pv-stack__change" data-change="removed">
            D
          </span>
          <span className="pv-allch__removed-name">{r.kind === "component" ? `<${r.name} />` : r.kind === "hook" || r.kind === "function" ? `${r.name}()` : r.name}</span>
          <span className="pv-allch__dim">{baseName(r.path)}</span>
          {r.usedIn.length > 0 && <span className="pv-allch__dim">· was used in {r.usedIn.map(baseName).join(", ")}</span>}
        </button>
      ))}
    </div>
  );
  // over the diagram: folded to its title until opened, so it hides no cards
  return compact ? (
    <details className="pv-allch__removed" data-compact>
      <summary className="pv-allch__removed-head">Removed ({removed.length})</summary>
      {rows}
    </details>
  ) : (
    <div className="pv-allch__removed">
      <div className="pv-allch__removed-head">Removed</div>
      {rows}
    </div>
  );
}

/* ---------------------------------------------------------------- Diagram */

const nodeTypes = { card: CardNode, frame: FrameNode };
const edgeTypes = { condition: ConditionEdge };
const NO_REVIEW = new Map<string, ReviewThread[]>();
const NO_THREADS: ReviewThread[] = [];
const NO_DRAFTS: DraftComment[] = [];
const NO_IDS: ReadonlySet<string> = new Set();
const NO_SELECTION: string[] = [];
/** Before the first layout (one array: a new one each render would redraw forever). */
const NOTHING_PLACED: PlacedElement[] = [];
const BIG_FILE = { lines: Number.POSITIVE_INFINITY, functions: Number.POSITIVE_INFINITY };

/** One hop of relations around the changes (not containment): what they use and what uses them. */
function neighboursOf(snapshot: Snapshot, index: GraphIndex, ids: ReadonlySet<string>): string[] {
  const out = new Set<string>();
  for (const id of ids) {
    for (const e of index.out.get(id) ?? []) if (e.kind !== "declares" && snapshot.nodes[e.to]?.kind !== "external") out.add(e.to);
    for (const e of index.in.get(id) ?? []) if (e.kind !== "declares" && snapshot.nodes[e.from]?.kind !== "external") out.add(e.from);
  }
  for (const id of ids) out.delete(id);
  return [...out];
}

function ChangesDiagram({
  snapshot,
  index,
  review,
  all,
  max,
  pickAny,
  focus,
  only,
  onOnly,
  changes,
  removed,
  onOpen,
  onOpenRemoved,
  onAll,
  onShowIn,
  menuHost,
  cov,
  marks,
  cardMenu,
}: {
  snapshot: Snapshot;
  index: GraphIndex;
  /** The window's Coverage switch (F17): patch marks on the changed cards; off: undefined. */
  cov?: ChangesCov;
  /** Comparing two coverage runs (F18): each card's mark given outright. */
  marks?: ReadonlyMap<string, ElementCov>;
  /** Comparing two coverage runs (F18): a card's menu is the window's element menu. */
  cardMenu?: (id: string) => MenuEntry[];
  /** A request's review threads by element: badges on the cards. */
  review: Map<string, ReviewThread[]>;
  all: ReadonlySet<string>;
  /** Most elements drawn at once. */
  max: number;
  /** Any card picks (All files), not only the changed ones. */
  pickAny: boolean;
  /** The pick's elements (undefined: every change): zoomed to, the rest dimmed. */
  focus?: ReadonlySet<string>;
  /** Draw only the pick (with what it uses and what uses it) instead of every change. */
  only: boolean;
  onOnly: (only: boolean) => void;
  changes: Map<string, ElementChange>;
  removed: RemovedHere[];
  onOpen: (id: string) => void;
  onOpenRemoved: (r: RemovedHere) => void;
  /** Back to every change (a click on the empty canvas). */
  onAll: () => void;
  /** Picks a change and shows it in another of the window's views. */
  onShowIn: (id: string, view: ViewKind) => void;
  /** The window: its right-click menu is rendered inside it. */
  menuHost: RefObject<HTMLDivElement | null>;
}) {
  // the main diagram's relation filter, shared: hiding a relation here hides it there too
  const filter = useRelationFilter();
  const [aroundSetting, setAround] = usePersistentState("pervidere.allChangesAround", false);
  const cutDown = only && !!focus?.size;
  // cut down to one file or element: what it uses and what uses it come with it, or it's one lonely card
  const ids = cutDown ? focus! : all;
  const around = aroundSetting || cutDown;
  const colorMode = useColorMode();
  // drawn and laid out as the diagram draws a comparison: each change in its file's frame (folders
  // and routes as the diagram's own settings say), placed by the diagram's layout in its mode
  const folders = useExplorer((s) => s.folders);
  const routes = useExplorer((s) => s.routes);
  const layoutMode = useExplorer((s) => s.layoutMode);
  const { graph, context, cut } = useMemo(() => {
    let own = [...ids];
    const cut = own.length > max;
    if (cut) own = own.slice(0, max);
    const extra = around ? neighboursOf(snapshot, index, new Set(own)) : [];
    const visible = withFiles(snapshot, [...new Set([...own, ...extra])]);
    const graph = drawnGraph(snapshot, visible, { enabled: filter.enabled, filter: filter.libraries, folders, routes }, index);
    const context = new Set(visible.filter((id) => !changes.has(id)));
    return { graph, context, cut };
  }, [snapshot, index, ids, around, filter, changes, folders, routes, max]);
  const scope = `${[...ids].sort().join("|")}|${around}`;
  // the layout follows what's drawn (elements and where they nest), never which relations are shown:
  // toggling a relation redraws the edges over the same places, so a settled diagram stays as it is
  const elementsKey = useMemo(() => graph.elements.map((e) => `${e.id}<${e.parent ?? ""}`).join("|"), [graph]);
  const [laidOut, setLaidOut] = useState<{ placed: PlacedElement[]; scope: string; elementsKey: string }>();
  const graphNow = useRef(graph);
  graphNow.current = graph;
  useEffect(() => {
    let live = true;
    const g = graphNow.current;
    if (!g.elements.length) return;
    layoutOffThread(g, null, "thorough", layoutMode, "allChanges")
      .then((placed) => live && setLaidOut({ placed, scope, elementsKey }))
      .catch(() => {
        /* superseded by a newer layout */
      });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `scope` goes with `elementsKey`
  }, [elementsKey, layoutMode]);
  // until a new layout is ready the last one stays drawn, so nothing blinks; the edges are the
  // current graph's when the elements match (a relation toggled), else the ones laid out with them
  const [laidGraph, setLaidGraph] = useState<DrawnGraph>(graph);
  if (laidOut?.elementsKey === elementsKey && laidGraph !== graph) setLaidGraph(graph);
  const placed = laidOut?.placed ?? NOTHING_PLACED;
  const shown = { graph: laidOut?.elementsKey === elementsKey ? graph : laidGraph };
  const zoom = useStore((s) => s.transform[2]);
  const lod = lodOf(zoom);
  const collapse = useMemo(() => collapseFrames(placed, "none"), [placed]);
  // the pick is selected as on the main diagram: what it relates to stays, the rest (cards and relations) fades
  const focusKey = focus ? [...focus].sort().join("|") : "";
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `focusKey` names `focus`
  const selection = useMemo(() => (focus && !cutDown ? [...focus] : NO_SELECTION), [focusKey, cutDown]);
  const related = useRelated(selection, shown.graph);
  const flowNodes = useCanvasNodes({ snapshot, index, placed, filter, showDiff: false, collapse, selection, related, bigFile: BIG_FILE, review, appearing: NO_IDS });
  const edges = useCanvasEdges({ graph: shown.graph, placed, showDiff: false, collapse, related, lod, appearing: NO_IDS });
  // marked like a comparison: A / M from the working tree's changes; what's only context is dimmed
  const flowLaid = useMemo<ElementFlowNode[]>(
    () =>
      flowNodes.map(
        (n) =>
          ({
            ...n,
            draggable: true,
            className: [n.className, context.has(n.id) && n.type === "card" ? "pv-allch__context" : ""].filter(Boolean).join(" ") || undefined,
            data: { ...n.data, change: changes.get(n.id) },
          }) as ElementFlowNode,
      ),
    [flowNodes, changes, context],
  );
  // cards move (dragged here only: nothing is saved); a new layout puts them back, anything else
  // (a relation toggled, a change re-read) keeps where they were dragged to
  const [nodes, setNodes] = useState(flowLaid);
  const [laid, setLaid] = useState({ flowLaid, placed });
  if (laid.flowLaid !== flowLaid) {
    const relaid = laid.placed !== placed;
    setLaid({ flowLaid, placed });
    if (relaid) setNodes(flowLaid);
    else {
      const at = new Map(nodes.map((n) => [n.id, n.position]));
      setNodes(flowLaid.map((n) => (at.has(n.id) ? { ...n, position: at.get(n.id)! } : n)));
    }
  }
  const onNodesChange = useCallback((changes: NodeChange<ElementFlowNode>[]) => setNodes((ns) => applyNodeChanges(changes, ns)), []);
  const shell = useRef<HTMLDivElement>(null);
  const [labelLayer, setLabelLayer] = useState<HTMLElement | null>(null);
  useEffect(() => setLabelLayer(shell.current?.querySelector<HTMLElement>(".react-flow__edgelabel-renderer") ?? null), []);
  // the window's own right-click menu (the main diagram's acts on the main diagram)
  const [menu, setMenu] = useState<{ x: number; y: number; id?: string } | null>(null);
  const menuEntries = useMemo<MenuEntry[]>(() => {
    if (!menu) return [];
    const node = menu.id ? snapshot.nodes[menu.id] : undefined;
    const copy = (text: string) => void navigator.clipboard?.writeText(text);
    if (menu.id && node && cardMenu) return cardMenu(menu.id);
    if (menu.id && node) {
      const changed = changes.has(menu.id);
      const picked = !!focus?.has(menu.id);
      const out: MenuEntry[] = [];
      if (changed) {
        out.push({ type: "item", value: "pick", label: picked ? "Unpick" : "Pick", onSelect: () => onOpen(menu.id!) });
        out.push({ type: "item", value: "only", label: "Only this", onSelect: () => {
          if (!picked) onOpen(menu.id!);
          onOnly(true);
        } });
        out.push({ type: "separator" });
        out.push({ type: "item", value: "code", label: "Show its diff", onSelect: () => onShowIn(menu.id!, "code") });
        if (node.kind === "component") out.push({ type: "item", value: "render", label: "Show in Render tree", onSelect: () => onShowIn(menu.id!, "render") });
        if (CALLERS.has(node.kind)) out.push({ type: "item", value: "calls", label: "Show in Call tree", onSelect: () => onShowIn(menu.id!, "calls") });
        out.push({ type: "separator" });
      }
      out.push({ type: "item", value: "copy-name", label: "Copy name", onSelect: () => copy(displayName(node)) });
      out.push({ type: "item", value: "copy-path", label: "Copy path", onSelect: () => copy(node.filePath) });
      return out;
    }
    return [
      { type: "item", value: "all", label: "Show all changes", disabled: !focus, onSelect: onAll },
      { type: "item", value: "only", label: only ? "Draw every change" : "Only the pick", disabled: !focus?.size && !only, onSelect: () => onOnly(!only) },
      { type: "item", value: "around", label: aroundSetting ? "Hide what they use and what uses them" : "Show what they use and what uses them", disabled: cutDown, onSelect: () => setAround(!aroundSetting) },
    ];
  }, [menu, snapshot, changes, focus, only, aroundSetting, cutDown, onOpen, onOnly, onShowIn, onAll, setAround, cardMenu]);
  const covOpts = useMemo(() => ({ on: !!cov, changed: cov?.changed }), [cov]);
  return (
    <DiagramCovProvider snapshot={snapshot} placed={placed} opts={covOpts} marks={marks}>
    <div className="pv-allch__diagram pv-canvas" ref={shell} data-selection={selection.length ? "" : undefined} data-lod={lod}>
      <div className="pv-allch__tools">
        <label className="pv-allch__check" title="Also draw what the changed elements use and what uses them (dimmed)">
          <input type="checkbox" checked={around} disabled={cutDown} onChange={(e) => setAround(e.target.checked)} /> What they use and what uses them
        </label>
        <label className="pv-allch__check" title="Draw only the picked file or element, with what it uses and what uses it, instead of every change">
          <input type="checkbox" checked={only} onChange={(e) => onOnly(e.target.checked)} /> Only the pick
        </label>
        <RelationFilters />
        {cut && <span className="pv-allch__dim">First {max} of {ids.size}: pick a file with "Only the pick" for the rest</span>}
      </div>
      <RemovedList removed={removed} onOpen={onOpenRemoved} compact />
      <LodContext.Provider value={lod}>
          <EdgeLabelLayer.Provider value={labelLayer}>
            <ReactFlow<ElementFlowNode, Edge>
              // a new scope fits the view once its first layout is in (FocusView); a re-layout keeps the view
              key={laidOut?.scope ?? "none"}
              colorMode={colorMode}
              proOptions={{ hideAttribution: true }}
              nodes={nodes}
              edges={edges as Edge[]}
              nodeTypes={nodeTypes}
              edgeTypes={edgeTypes}
              nodesConnectable={false}
              onNodesChange={onNodesChange}
              // an added or changed card or file: go to it (a drag isn't a click)
              onNodeClick={(_, n) => (pickAny || changes.has(n.id)) && onOpen(n.id)}
              // the empty canvas: back to every change
              onPaneClick={() => focus && onAll()}
              onNodeContextMenu={(e, n) => {
                e.preventDefault();
                setMenu({ x: e.clientX, y: e.clientY, id: n.id });
              }}
              onPaneContextMenu={(e) => {
                e.preventDefault();
                setMenu({ x: e.clientX, y: e.clientY });
              }}
              nodesDraggable
              elementsSelectable={false}
              deleteKeyCode={null}
              selectionKeyCode={null}
              multiSelectionKeyCode={null}
              edgesFocusable={false}
              zIndexMode="manual"
              {...edgeHoverProps}
              minZoom={0.05}
              maxZoom={2}
            >
              <Background variant={BackgroundVariant.Dots} gap={22} size={1} />
              <FocusView focusKey={focusKey} cutDown={cutDown} laidOut={laidOut?.placed} />
            </ReactFlow>
          </EdgeLabelLayer.Provider>
      </LodContext.Provider>
      <ContextMenu at={menu && { x: menu.x, y: menu.y }} onClose={() => setMenu(null)} entries={menuEntries} container={menuHost} />
    </div>
    </DiagramCovProvider>
  );
}


/**
 * Zooms to the pick once it's laid out (every change: fits them all); the view is otherwise left
 * alone. By hand, not `fitView`: React Flow queues that until its nodes change, which a pick doesn't do.
 */
/** The diagram's tools row floating over its top. */
const TOOLS_HEIGHT = 44;

function FocusView({ focusKey, cutDown, laidOut }: { focusKey: string; cutDown: boolean; laidOut?: PlacedElement[] }) {
  const flow = useReactFlow();
  const width = useStore((s) => s.width);
  const height = useStore((s) => s.height);
  // the pane's size when a pick comes in (resizing the list doesn't move the view)
  const size = useRef({ width, height });
  useEffect(() => {
    size.current = { width, height };
  });
  const ready = width > 0 && height > 0;
  const first = useRef(true);
  useEffect(() => {
    if (!laidOut || !ready) return;
    const raf = requestAnimationFrame(() => {
      const { width, height } = size.current;
      const ids = (focusKey && !cutDown ? focusKey.split("|") : []).filter((id) => flow.getNode(id));
      const nodes = ids.length ? ids : flow.getNodes().map((n) => n.id);
      if (!nodes.length) return;
      const box = flow.getNodesBounds(nodes);
      const padding = ids.length ? 0.3 : 0.05;
      // below the tools floating over the pane's top
      const top = TOOLS_HEIGHT;
      const h = height - top;
      const zoom = Math.max(0.05, Math.min(1, width / (box.width * (1 + 2 * padding)), h / (box.height * (1 + 2 * padding))));
      void flow.setViewport({ x: width / 2 - (box.x + box.width / 2) * zoom, y: top + h / 2 - (box.y + box.height / 2) * zoom, zoom }, { duration: first.current ? 0 : 260 });
      first.current = false;
    });
    return () => cancelAnimationFrame(raf);
  }, [focusKey, cutDown, laidOut, flow, ready]);
  return null;
}

/* ---------------------------------------------------------------- Render tree */

/** Marks a change: A / M, as the main views do in a comparison. */
function ChangeMark({ change }: { change?: ElementChange }) {
  if (!change) return null;
  return (
    <span className="pv-stack__change" data-change={change} title={change}>
      {MARK[change]}
    </span>
  );
}

/** A branch's chevron: opens or closes it (the row itself may open the change). */
function Chevron({ branch, open, onFlip }: { branch: boolean; open: boolean; onFlip: () => void }) {
  return (
    <span
      className="pv-rtree__chev"
      aria-hidden
      onClick={(e) => {
        if (!branch) return;
        e.stopPropagation();
        onFlip();
      }}
    >
      {branch ? open ? <IconChevronDown size={13} /> : <IconChevronRight size={13} /> : null}
    </span>
  );
}

const guides = (depth: number) => Array.from({ length: depth }, (_, i) => <span key={i} className="pv-rtree__guide" style={{ left: 16 + i * 18 }} aria-hidden />);

/** A tree cut down to the branches holding one of `ids` (the change and the way down to it); undefined if none. */
function pruneTo(n: StackNode, ids: ReadonlySet<string>): StackNode | undefined {
  const kids = n.kids.map((k) => pruneTo(k, ids)).filter((k): k is StackNode => !!k);
  if (!kids.length && !ids.has(n.id)) return undefined;
  return { ...n, kids };
}

function elementName(n: GraphNode | undefined, id: string): ReactNode {
  if (!n) return id;
  const name = displayName(n);
  if (n.kind === "component")
    return (
      <>
        <span className="pv-jsx">&lt;</span>
        {name}
        <span className="pv-jsx"> /&gt;</span>
      </>
    );
  return name;
}

interface TreeViewProps {
  snapshot: Snapshot;
  index: GraphIndex;
  ids: ReadonlySet<string>;
  /** The pick's elements: their rows marked and scrolled to (undefined: every change). */
  focus?: ReadonlySet<string>;
  changes: Map<string, ElementChange>;
  removed: RemovedHere[];
  onOpen: (id: string) => void;
  onOpenRemoved: (r: RemovedHere) => void;
}

/** Scrolls a list's first picked row into sight whenever the pick changes. */
function useScrollToFocus(focus: ReadonlySet<string> | undefined) {
  const box = useRef<HTMLDivElement>(null);
  const key = focus ? [...focus].sort().join("|") : "";
  useEffect(() => {
    if (!key) return;
    box.current?.querySelector("[data-focus]")?.scrollIntoView({ block: "center" });
  }, [key]);
  return box;
}

/** The route a Next special file (error, not-found, loading…) belongs to, and its role there. */
function specialOf(snapshot: Snapshot, id: string): string | undefined {
  const el = snapshot.nodes[id];
  const moduleId = el?.kind === "module" ? el.id : el?.moduleId;
  const mod = moduleId ? snapshot.nodes[moduleId] : undefined;
  const role = mod?.role ?? el?.role;
  if (!role) return undefined;
  for (const n of Object.values(snapshot.nodes)) {
    if (n.kind !== "route" || !n.route) continue;
    if (Object.entries(n.route.files).some(([, m]) => m === moduleId)) return `${role} · ${n.route.url || "/"}`;
  }
  return String(role);
}

function ChangesRenderTree({ snapshot, index, ids, focus, changes, removed, ghosts, picked, onOpen, onOpenRemoved }: TreeViewProps & { ghosts: Map<string, RemovedHere[]>; picked: Scope }) {
  const filter = useRelationFilter();
  // comparing two coverage runs (F18): each row's delta, and a row with one opens like a change
  const cmp = useCompareMarks();
  const ghostById = useMemo(() => new Map([...ghosts.values()].flat().map((r) => [ghostId(r), r])), [ghosts]);
  const { trees, loose, placed } = useMemo(() => {
    // what a branch's element is written as (`<Card>`): matched against the old text's tags
    const nameOf = (k: StackNode) => k.tag ?? (ghostById.get(k.id)?.name || snapshot.nodes[k.id]?.name);
    // removed components hang under what rendered them, and are kept by the cut like a change
    const withGhosts = (n: StackNode): StackNode => {
      const gone = ghosts.get(n.id);
      const kids = n.kids.map(withGhosts);
      let out = kids.some((k, i) => k !== n.kids[i]) ? { ...n, kids } : n;
      // each where the host's old text rendered it (inside the element it was in), else last
      for (const r of gone ?? []) {
        const ghost: StackNode = { id: ghostId(r), via: "renders", kids: [], leaves: 1 };
        const spot = Object.entries(r.spots).find(([path, sp]) => sp.host === snapshot.nodes[n.id]?.name && snapshot.nodes[n.id]?.filePath === path)?.[1];
        out = spot ? hangGone(out, ghost, spot, nameOf) : { ...out, kids: [...out.kids, ghost] };
      }
      return out;
    };
    const keep = new Set([...ids, ...ghostById.keys()]);
    const forest = renderForest(snapshot, index, filter.libraries);
    const pruned = [...forest.entries, ...forest.rest].map((t) => pruneTo(withGhosts(t), keep)).filter((t): t is StackNode => !!t);
    // what no entry point reaches (Next's error / not-found files and what they render…): their own trees
    const reached = new Set<string>();
    const mark = (n: StackNode) => (reached.add(n.id), n.kids.forEach(mark));
    pruned.forEach(mark);
    const left = [...ids].filter((id) => !reached.has(id) && snapshot.nodes[id]?.kind === "component");
    const leftSet = new Set(left);
    const tops = left.filter((id) => !(index.in.get(id) ?? []).some((e) => e.kind === "renders" && leftSet.has(e.from) && e.from !== id));
    const loose = tops
      .sort((a, b) => snapshot.nodes[a]!.filePath.localeCompare(snapshot.nodes[b]!.filePath))
      .map((id) => pruneTo(withGhosts(renderStack(snapshot, index, id, filter.libraries).tree), keep))
      .filter((t): t is StackNode => !!t);
    const placed = new Set<string>();
    const find = (n: StackNode) => (ghostById.has(n.id) && placed.add(n.id), n.kids.forEach(find));
    [...pruned, ...loose].forEach(find);
    return { trees: groupSharedLayouts(pruned), loose, placed };
  }, [snapshot, index, filter, ids, ghosts, ghostById]);
  const box = useScrollToFocus(focus);
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const flip = (k: string) => setClosed((c) => (c.has(k) ? new Set([...c].filter((x) => x !== k)) : new Set([...c, k])));
  const rows: ReactNode[] = [];
  const walk = (n: StackNode, key: string, depth: number) => {
    const gone = ghostById.get(n.id);
    if (gone) {
      const on = picked.kind === "gone" && picked.path === gone.path && picked.name === gone.name;
      rows.push(
        <div
          key={key}
          role="treeitem"
          aria-level={depth + 1}
          tabIndex={0}
          className="pv-rtree__row"
          data-change="removed"
          data-m-gone={goneKey(gone)}
          data-opens=""
          data-focus={on || undefined}
          style={{ paddingLeft: 8 + depth * 18 }}
          title={`${gone.name} · removed from ${gone.path} (was line ${gone.line}): click to see its diff`}
          onClick={() => onOpenRemoved(gone)}
          onKeyDown={(e) => e.key === "Enter" && onOpenRemoved(gone)}
        >
          {guides(depth)}
          <Chevron branch={false} open={false} onFlip={() => undefined} />
          <span className="pv-rtree__line">
            <span className="pv-rtree__name pv-allch__removed-name">{gone.kind === "component" ? `<${gone.name} />` : gone.name}</span>
            <span className="pv-stack__change" data-change="removed" title="removed">
              D
            </span>
          </span>
        </div>,
      );
      return;
    }
    const el = snapshot.nodes[n.id];
    const branch = n.kids.length > 0;
    const isOpen = !closed.has(key);
    const Icon = el ? KIND_META[el.kind]?.icon : undefined;
    const change = changes.get(n.id);
    const conds = n.conditions;
    const cm = cmp?.render(n);
    const opens = !!change || (!!cm && !!el && cmp!.opens(n.id));
    rows.push(
      <div
        key={key}
        role="treeitem"
        aria-level={depth + 1}
        aria-expanded={branch ? isOpen : undefined}
        tabIndex={0}
        className="pv-rtree__row"
        data-m-el={el ? n.id : undefined}
        data-kind={el?.kind}
        data-change={change}
        data-cov={cm?.state}
        data-delta={cm?.delta}
        data-mark={cm?.title}
        data-dim={!ids.has(n.id) || undefined}
        data-focus={focus?.has(n.id) || undefined}
        style={{ paddingLeft: 8 + depth * 18 }}
        title={[el ? displayName(el) : n.id, el?.filePath, change ? `${change}: click to go to it` : undefined, cm?.title, conds?.length ? `rendered ${conds.map(formatCondition).join(" ∧ ")}` : undefined].filter(Boolean).join(" · ")}
        data-opens={opens ? "" : undefined}
        onClick={() => (opens ? onOpen(n.id) : branch && flip(key))}
        onKeyDown={(e) => {
          if (e.key === "Enter" && opens) onOpen(n.id);
          else if ((e.key === "ArrowRight" && branch && !isOpen) || (e.key === "ArrowLeft" && branch && isOpen)) flip(key);
        }}
      >
        {guides(depth)}
        <Chevron branch={branch} open={isOpen} onFlip={() => flip(key)} />
        <span className="pv-rtree__line">
          {Icon && el?.kind !== "component" && <Icon size={13} className="pv-rtree__icon" aria-hidden />}
          <span className="pv-rtree__name">{n.tag ? `<${n.tag} />` : elementName(el, n.id)}</span>
          <ChangeMark change={change} />
          {cm ? <DeltaBadge m={cm} /> : change && <TreeCov el={el} />}
          {conds?.length ? <span className="pv-rtree__pill">when {conds.map(formatCondition).join(" ∧ ")}</span> : null}
          {n.via === "calls" && <span className="pv-allch__dim">calls</span>}
          {depth === 0 && el?.kind !== "route" && n.kids.length > 1 && n.kids.every((k) => snapshot.nodes[k.id]?.kind === "route") && <span className="pv-allch__dim">shared by {n.kids.length} routes</span>}
          {depth === 0 && special && <span className="pv-rtree__pill">{special}</span>}
        </span>
      </div>,
    );
    if (branch && isOpen) n.kids.forEach((k, i) => walk(k, `${key}.${i}`, depth + 1));
  };
  let special: string | undefined;
  trees.forEach((t, i) => walk(t, String(i), 0));
  const routeRows = rows.length;
  if (loose.length) {
    rows.push(
      <div key="loose" className="pv-allch__section" role="presentation">
        Not reached from a route
      </div>,
    );
    loose.forEach((t, i) => {
      special = specialOf(snapshot, t.id);
      walk(t, `l${i}`, 0);
    });
  }
  return (
    <div className="pv-view pv-rtree pv-allch__scroll" aria-label="Render tree of the changes" ref={box}>
      <p className="pv-view__note pv-allch__lead">{cmp ? cmp.lead.render : "Every entry point's render tree, cut down to the branches that lead to a change, then the changes no route reaches. Unchanged elements on the way are dimmed."}</p>
      <div className="pv-rtree__list" role="tree" aria-label="Render tree">
        {routeRows || loose.length ? rows : <p className="pv-view__note pv-rtree__empty">Nothing changed here is rendered (hooks, functions and types show in the Call tree and Diagram).</p>}
      </div>
      {/* what no tree shows (not a component, or nothing rendered it; a local wrapper of a placed one, `const Chart = dynamic(…)`, is that one) */}
      <RemovedList
        removed={removed.filter((r) => !placed.has(ghostId(r)) && ![...placed].some((g) => ghostById.get(g)!.name === r.name && ghostById.get(g)!.renderedIn.includes(r.path)))}
        onOpen={onOpenRemoved}
      />
    </div>
  );
}

/** A changed element's coverage in the window's trees (F17, the switch on): glyph, ⚠ and the patch chip. */
function TreeCov({ el }: { el: GraphNode | undefined }) {
  const c = changesElementCov(useChangesCov(), el);
  if (!c) return null;
  return (
    <span className="pv-allch__tcov" data-cov={c.state} data-risk={c.risk || undefined} title={c.chip}>
      <CovGlyph state={c.state} />
      {c.risk && <span className="pv-cov-risk">⚠</span>}
      <span className="pv-allch__tcovchip">{c.chip.replace(/^⚠ /, "")}</span>
    </span>
  );
}

/** A tree row's coverage change between two runs (F18): the newer run's glyph, ▲ / ▼, and "0× → 1×". */
function DeltaBadge({ m }: { m: DeltaMark }) {
  return (
    <span className="pv-allch__tcov" data-cov={m.state === "none" ? undefined : m.state} data-delta={m.delta} title={m.title}>
      <CovGlyph state={m.state} />
      {m.delta && (
        <span className="pv-cdelta pv-allch__tdelta" data-delta={m.delta} aria-label={m.delta}>
          {ARROW[m.delta]}
        </span>
      )}
      <span className="pv-allch__tcovchip">{m.chip}</span>
    </span>
  );
}

/* ---------------------------------------------------------------- Call tree */

const CALL_OPEN_DEPTH = 2;
/** A removed call in a caller's calls, where the old text had it. */
type GoneRow = { kind: "gone"; r: RemovedHere };

/** Who renders a component (elements, not files), and how many components it renders. */
function rendersOf(snapshot: Snapshot, index: GraphIndex, id: string): { by: string[]; renders: string[] } {
  const by = new Set<string>();
  for (const e of index.in.get(id) ?? []) if (e.kind === "renders" && e.from !== id && snapshot.nodes[e.from] && snapshot.nodes[e.from]!.kind !== "module") by.add(e.from);
  const out = new Set<string>();
  for (const e of index.out.get(id) ?? []) if (e.kind === "renders" && snapshot.nodes[e.to]?.kind === "component") out.add(e.to);
  return { by: [...by], renders: [...out] };
}

function ChangesCallTree({ snapshot, index, ids, focus, changes, removed, onOpen, onOpenRemoved }: TreeViewProps) {
  const box = useScrollToFocus(focus);
  const cmp = useCompareMarks();
  const roots = useMemo(
    () =>
      [...ids]
        .map((id) => snapshot.nodes[id])
        .filter((n): n is GraphNode => !!n && CALLERS.has(n.kind))
        .sort((a, b) => a.filePath.localeCompare(b.filePath) || (a.loc?.line ?? 0) - (b.loc?.line ?? 0)),
    [snapshot, ids],
  );
  // each removed one under the root whose old text called or rendered it (the declaration it was in)
  const goneFrom = useMemo(() => {
    const m = new Map<string, { r: RemovedHere; spot: OldSpot }[]>();
    for (const r of removed) {
      for (const [path, spot] of Object.entries(r.spots)) {
        const host = spot.host && roots.find((n) => n.filePath === path && n.name === spot.host);
        if (!host || host.name === r.name) continue;
        m.set(host.id, [...(m.get(host.id) ?? []), { r, spot }]);
      }
    }
    return m;
  }, [removed, roots]);
  const placedGone = useMemo(() => new Set([...goneFrom.values()].flat().map((g) => ghostId(g.r))), [goneFrom]);
  const [toggled, setToggled] = useState<ReadonlySet<string>>(new Set());
  const flip = (k: string) => setToggled((c) => (c.has(k) ? new Set([...c].filter((x) => x !== k)) : new Set([...c, k])));
  const isOpen = (key: string, depth: number) => (depth < CALL_OPEN_DEPTH) !== toggled.has(key);
  if (!roots.length)
    return (
      <div className="pv-allch__scroll">
        <div className="pv-allch__note">None of these changes is a component, hook or function: nothing here calls anything.</div>
        <RemovedList removed={removed} onOpen={onOpenRemoved} />
      </div>
    );
  const label = (n: GraphNode | undefined, id: string) => {
    if (!n) return id;
    const name = displayName(n);
    return n.kind === "component" ? `<${name} />` : n.kind === "hook" || n.kind === "function" || n.kind === "serverAction" ? `${name}()` : name;
  };
  const rows: ReactNode[] = [];
  const row = (key: string, depth: number, branch: boolean, body: ReactNode, extra?: { change?: ElementChange; title?: string; id?: string; mark?: DeltaMark }) => {
    const open = isOpen(key, depth);
    // an added or changed element (or one with a coverage delta, F18): go to it; anything else opens or closes its branch
    const opens = (extra?.change || (extra?.mark && cmp?.opens(extra.id ?? ""))) && extra.id ? extra.id : undefined;
    rows.push(
      <div
        key={key}
        role="treeitem"
        aria-level={depth + 1}
        aria-expanded={branch ? open : undefined}
        tabIndex={0}
        className="pv-rtree__row pv-calls__row"
        data-m-el={extra?.id}
        data-m-copy={extra?.id ? undefined : ""}
        data-root={depth === 0 || undefined}
        data-change={extra?.change}
        data-cov={extra?.mark?.state}
        data-delta={extra?.mark?.delta}
        data-mark={extra?.mark?.title}
        data-focus={(depth === 0 && extra?.id && focus?.has(extra.id)) || undefined}
        data-opens={opens ? "" : undefined}
        style={{ paddingLeft: 8 + depth * 18 } as CSSProperties}
        title={[extra?.title, extra?.mark?.title, opens && extra?.change ? `${extra.change}: click to go to it` : undefined].filter(Boolean).join(" · ")}
        onClick={() => (opens ? onOpen(opens) : branch && flip(key))}
        onKeyDown={(e) => {
          if (e.key === "Enter" && opens) onOpen(opens);
          else if ((e.key === "ArrowRight" && branch && !open) || (e.key === "ArrowLeft" && branch && open)) flip(key);
        }}
      >
        {guides(depth)}
        <Chevron branch={branch} open={open} onFlip={() => flip(key)} />
        {body}
      </div>,
    );
    return open;
  };
  const kindIcon = (n: GraphNode | undefined) => {
    if (!n) return null;
    const Icon = KIND_META[n.kind].icon;
    return <Icon size={14} className="pv-calls__icon" data-kind={n.kind} aria-label={KIND_META[n.kind].label} />;
  };
  // a removed one where its caller's old text had it: struck through, a click shows its diff
  const goneRow = (r: RemovedHere, key: string, depth: number) => {
    rows.push(
      <div
        key={key}
        role="treeitem"
        aria-level={depth + 1}
        tabIndex={0}
        className="pv-rtree__row pv-calls__row"
        data-change="removed"
        data-m-gone={goneKey(r)}
        data-opens=""
        style={{ paddingLeft: 8 + depth * 18 } as CSSProperties}
        title={`${r.name} · removed from ${r.path} (was line ${r.line}): click to see its diff`}
        onClick={() => onOpenRemoved(r)}
        onKeyDown={(e) => e.key === "Enter" && onOpenRemoved(r)}
      >
        {guides(depth)}
        <Chevron branch={false} open={false} onFlip={() => undefined} />
        <span className="pv-calls__name pv-allch__removed-name">{r.kind === "component" ? `<${r.name} />` : r.kind === "hook" || r.kind === "function" ? `${r.name}()` : r.name}</span>
        <span className="pv-stack__change" data-change="removed" title="removed">
          D
        </span>
        <span className="pv-calls__dim">{baseName(r.path)}</span>
      </div>,
    );
  };
  const walk = (r: CallRow | GoneRow, key: string, depth: number) => {
    switch (r.kind) {
      case "gone":
        goneRow(r.r, key, depth);
        return;
      case "el": {
        const n = snapshot.nodes[r.id];
        const change = changes.get(r.id);
        const mark = cmp?.call(r);
        const open = row(
          key,
          depth,
          r.kids.length > 0,
          <>
            {kindIcon(n)}
            <span className="pv-calls__name" data-change={change}>
              {r.member && n ? `${displayName(n)}.${r.member}` : label(n, r.id)}
            </span>
            <ChangeMark change={change} />
            {mark ? <DeltaBadge m={mark} /> : change && <TreeCov el={n} />}
            <span className="pv-calls__dim">{n?.filePath.split("/").pop()}</span>
          </>,
          { change, title: n?.filePath, id: r.id, mark },
        );
        if (open) r.kids.forEach((k, i) => walk(k, `${key}.${i}`, depth + 1));
        return;
      }
      case "api":
        row(
          key,
          depth,
          false,
          <>
            <span className="pv-calls__badge" data-tone="http">
              {r.call.method}
            </span>
            <span className="pv-calls__path">{r.path ?? r.call.path}</span>
          </>,
        );
        return;
      case "context":
        row(
          key,
          depth,
          false,
          <>
            <span className="pv-calls__badge" data-tone="ctx">
              CONTEXT
            </span>
            <span className="pv-calls__path">{r.name}</span>
          </>,
        );
        return;
      case "lib":
        row(
          key,
          depth,
          false,
          <>
            <span className="pv-calls__badge" data-tone="lib">
              {r.via === "hook" ? "HOOK" : "LIB"}
            </span>
            <span className="pv-calls__path">{r.name}()</span>
            <span className="pv-calls__dim">{(r.lib && snapshot.nodes[r.lib]?.name) ?? "a library"}</span>
          </>,
        );
        return;
      case "invalidates": {
        const open = row(
          key,
          depth,
          r.kids.length > 0,
          <>
            <span className="pv-calls__badge" data-tone="data">
              INVALIDATES
            </span>
            <span className="pv-calls__path">[{r.key.join(", ")}]</span>
          </>,
        );
        if (open) r.kids.forEach((k, i) => walk(k, `${key}.${i}`, depth + 1));
        return;
      }
      case "query":
        row(
          key,
          depth,
          false,
          <>
            <span className="pv-calls__badge" data-tone="data">
              QUERY
            </span>
            <span className="pv-calls__path">{label(snapshot.nodes[r.id], r.id)}</span>
          </>,
        );
        return;
    }
  };
  roots.forEach((n, i) => {
    const key = `r${i}`;
    const tree = callTree(snapshot, index, n.id);
    // what the change removed from it: calls among its calls, components among what it renders, each where the old text had it
    const lost = goneFrom.get(n.id) ?? [];
    let callRows: (CallRow | GoneRow)[] = tree.rows;
    let rendered: (string | RemovedHere)[] = n.kind === "component" ? rendersOf(snapshot, index, n.id).renders : [];
    for (const { r, spot } of lost) {
      if (r.kind === "component") rendered = placeByOld(rendered, r, spot.at, (x) => spot.tags.get(typeof x === "string" ? (snapshot.nodes[x]?.name ?? "") : x.name));
      else callRows = placeByOld(callRows, { kind: "gone", r }, spot.at, (x) => (x.kind === "el" ? spot.calls.get(x.member ?? snapshot.nodes[x.id]?.name ?? "") : x.kind === "gone" ? spot.calls.get(x.r.name) : undefined));
    }
    const callers = callersOf(snapshot, index, n.id);
    const rendering = n.kind === "component" ? rendersOf(snapshot, index, n.id) : undefined;
    const change = changes.get(n.id);
    const mark = cmp?.element(n.id);
    const open = row(
      key,
      0,
      // nothing under it: no chevron
      callRows.length > 0 || callers.length > 0 || !!rendering?.by.length || rendered.length > 0,
      <>
        {kindIcon(n)}
        <span className="pv-calls__name" data-change={change}>
          {label(n, n.id)}
        </span>
        <ChangeMark change={change} />
        {mark && <DeltaBadge m={mark} />}
        <span className="pv-calls__dim">
          {n.filePath} · calls {tree.rows.length} · called by {callers.length}
          {lost.length > 0 && ` · removed ${lost.length}`}
          {rendering && ` · renders ${rendering.renders.length} · rendered by ${rendering.by.length}`}
        </span>
      </>,
      { change, title: n.filePath, id: n.id, mark },
    );
    if (!open) return;
    callRows.forEach((r, j) => walk(r, `${key}.${j}`, 1));
    if (callers.length) {
      const ck = `${key}.callers`;
      const cOpen = row(ck, 1, true, <span className="pv-allch__dim">called by {callers.length}</span>);
      if (cOpen)
        callers.forEach((c, j) => {
          const cn = snapshot.nodes[c];
          const cc = changes.get(c);
          row(
            `${ck}.${j}`,
            2,
            false,
            <>
              {kindIcon(cn)}
              <span className="pv-calls__name" data-change={cc}>
                {label(cn, c)}
              </span>
              <ChangeMark change={cc} />
              <span className="pv-calls__dim">{cn?.filePath.split("/").pop()}</span>
            </>,
            { change: cc, title: cn?.filePath, id: c },
          );
        });
    }
    const list = (k: string, title: string, ids: (string | RemovedHere)[]) => {
      if (!ids.length) return;
      const lk = `${key}.${k}`;
      if (!row(lk, 1, true, <span className="pv-allch__dim">{title}</span>)) return;
      ids.forEach((c, j) => {
        if (typeof c !== "string") return goneRow(c, `${lk}.${j}`, 2);
        const cn = snapshot.nodes[c];
        const cc = changes.get(c);
        row(
          `${lk}.${j}`,
          2,
          false,
          <>
            {kindIcon(cn)}
            <span className="pv-calls__name" data-change={cc}>
              {label(cn, c)}
            </span>
            <ChangeMark change={cc} />
            <span className="pv-calls__dim">{cn?.filePath.split("/").pop()}</span>
          </>,
          { change: cc, title: cn?.filePath, id: c },
        );
      });
    };
    if (rendering) {
      list("renders", `renders ${rendering.renders.length}`, rendered);
      list("renderers", `rendered by ${rendering.by.length}`, rendering.by);
    }
  });
  return (
    <div className="pv-view pv-calls pv-allch__scroll" aria-label="Call tree of the changes" ref={box}>
      <p className="pv-view__note pv-allch__lead">{cmp ? cmp.lead.calls : "What each changed component, hook and function calls, and who calls and renders it. Changed calls are marked."}</p>
      <div className="pv-rtree__list" role="tree" aria-label="Call trees">
        {rows}
      </div>
      {/* what no root's old text called or rendered (its caller unchanged, or a file deleted with it) */}
      <RemovedList removed={removed.filter((r) => !placedGone.has(ghostId(r)))} onOpen={onOpenRemoved} />
    </div>
  );
}

/* ---------------------------------------------------------------- Coverage runs (F18) */

const RUN_VIEWS: ViewKind[] = ["diagram", "render", "calls", "code"];

/**
 * Two coverage runs compared (F18) in this window's shell (no window of its own): the file list left
 * (filters, losses first, the folded No change), the header (both runs, totals with ▲ / ▼, banners),
 * and the views: the Code tab's split tables (CoverageCompare.tsx, each run on its own text), the
 * Render tree, Call tree and Diagram with the newer run's marks and a delta per row / card (both runs
 * placed on the code now: A36 b). Its own Back / Forward and F7; the app's lens is never touched.
 */
function CoverageRuns({ base, head, snapshot, index }: { base: string; head: string; snapshot: Snapshot; index: GraphIndex }) {
  const root = useRef<HTMLDivElement>(null);
  const [sums, setSums] = useState<{ base: CoverageSummary; head: CoverageSummary } | { error: string }>();
  useEffect(() => {
    let live = true;
    void Promise.all([fetchRunSummary(base), fetchRunSummary(head)])
      .then(([b, h]) => live && setSums({ base: b, head: h }))
      .catch((e: Error) => live && setSums({ error: e.message }));
    return () => {
      live = false;
    };
  }, [base, head]);
  if (!sums) return <div className="pv-allch__note"><Spinner size="sm" /> Reading both runs…</div>;
  if ("error" in sums) return <div className="pv-allch__note">Couldn't read the runs: {sums.error}</div>;
  return <CoverageRunsLoaded root={root} sums={sums} snapshot={snapshot} index={index} />;
}

function CoverageRunsLoaded({ root, sums, snapshot, index }: { root: RefObject<HTMLDivElement | null>; sums: { base: CoverageSummary; head: CoverageSummary }; snapshot: Snapshot; index: GraphIndex }) {
  const src = useMemo(() => coverageSource(sums.base, sums.head, fetchRunFiles), [sums]);
  const files = src.files;
  const changed = useMemo(() => files.filter((f) => f.flag !== "same"), [files]);
  const snapshots = useCoverage((s) => s.snapshots);
  const others = useMemo(() => otherRuns(snapshots, sums.base.snapshot, sums.head.snapshot), [snapshots, sums]);
  // both runs placed on the code now, for the trees, the diagram and the element list (A36 b)
  const paths = useMemo(() => files.filter((f) => f.flag !== "only-old" || !!snapshot.nodes[f.file]).map((f) => f.file), [files, snapshot]);
  useEffect(() => {
    void ensureRunFiles(sums.base.snapshot.id, paths);
    void ensureRunFiles(sums.head.snapshot.id, paths);
  }, [sums, paths]);
  const cache = useCoverage((s) => s.files);
  const data = useMemo<CompareData>(() => {
    const pick = (snap: string) => new Map(paths.flatMap((p) => { const fc = runFileOf(snap, p, cache); return fc === undefined ? [] : [[p, fc] as const]; }));
    return { snapshot, base: sums.base, head: sums.head, baseFiles: pick(sums.base.snapshot.id), headFiles: pick(sums.head.snapshot.id) };
  }, [snapshot, sums, paths, cache]);
  const changedPaths = useMemo(() => new Set(changed.map((f) => f.file)), [changed]);
  // the elements of the files whose coverage changed: what the trees and the diagram are about
  const ids = useMemo<ReadonlySet<string>>(() => new Set(Object.values(snapshot.nodes).filter((n) => changedPaths.has(n.filePath) && isProjectElement(n)).map((n) => n.id)), [snapshot, changedPaths]);
  const elements = useMemo(() => elementRows(data, [...changedPaths]), [data, changedPaths]);
  const [filter, setFilter] = useState<CompareFilter>("all");
  // "Choose a run…" from outside: on opening, and again while the window is already open
  const [chooser, setChooser] = useState<"base" | "head" | undefined>(() => useRunChooser.getState().side);
  useEffect(() => {
    useRunChooser.setState({ side: undefined });
    const mine = `${sums.base.snapshot.id}|${sums.head.snapshot.id}`;
    return useRunChooser.subscribe((r, was) => {
      // only while the window is still on this pair (another pair remounts and reads it at once)
      const now = useCompareDialog.getState().coverage;
      if (r.seq === was.seq || !r.side || `${now?.base}|${now?.head}` !== mine) return;
      setChooser(r.side);
      useRunChooser.setState({ side: undefined });
    });
  }, [sums]);
  const [lastView, setLastView] = usePersistentState<ViewKind>("pervidere.coverageCompareView", "code");
  const [history, setHistory] = useState<ChangesHistory>(() => ({ stack: [{ scope: { kind: "all" }, view: RUN_VIEWS.includes(lastView) ? lastView : "code" }], i: 0 }));
  const { scope, view } = history.stack[history.i]!;
  useEffect(() => setLastView(view), [view, setLastView]);
  const go = useCallback((p: Partial<ChangesPlace>) => setHistory((h) => pushPlace(h, { ...h.stack[h.i]!, ...p })), []);
  const back = useCallback(() => setHistory(goBackIn), []);
  const forward = useCallback(() => setHistory(goForwardIn), []);
  useOwnHistoryKeys(back, forward);
  const views = RUN_VIEWS.map((value) => {
    const v = VIEWS.find((x) => x.value === CHANGE_VIEWS.find(([k]) => k === value)![1])!;
    return { value, label: v.label, icon: v.icon };
  });
  const totals = useMemo(() => totalsDelta(sums.base.snapshot.total, sums.head.snapshot.total), [sums]);
  const ctx: CompareMenuContext = {
    base: sums.base.snapshot,
    head: sums.head.snapshot,
    scope,
    view,
    views,
    go,
    back: history.i > 0 ? back : undefined,
    forward: history.i < history.stack.length - 1 ? forward : undefined,
    filter,
    setFilter,
    swap: () => openRunsCompare(sums.head.snapshot.id, sums.base.snapshot.id),
    choose: setChooser,
    chooser,
    summary: `${totalsText(totals)} (${sums.base.snapshot.scope.label} → ${sums.head.snapshot.scope.label})`,
  };
  const onPick = (side: "base" | "head", id: string) => (side === "base" ? openRunsCompare(id, sums.head.snapshot.id) : openRunsCompare(sums.base.snapshot.id, id));
  const marks = useMemo<CompareMarks>(
    () => ({
      render: (n) => (ids.has(n.id) || n.sites?.some((x) => changedPaths.has(x.file)) ? renderMark(data, n) : undefined),
      call: (r) => (ids.has(r.id) ? callMark(data, r) : undefined),
      element: (id) => (ids.has(id) ? elementMark(data, id) : undefined),
      opens: (id) => ids.has(id),
      lead: { render: "Every entry point's render tree, cut down to the branches that reach a file whose coverage changed. Each row: the newer run's mark, ▲ gained or ▼ lost since the older run, and how often it rendered there.", calls: "What each element of the files whose coverage changed calls, and who calls it. Each row: the newer run's mark, ▲ / ▼ and how often the call ran in each run." },
    }),
    [data, ids, changedPaths],
  );
  const cardMarks = useMemo(() => {
    const m = new Map<string, ElementCov>();
    for (const id of ids) {
      const d = elementMark(data, id);
      if (!d || d.state === "none") continue;
      const now = elementCoverage(snapshot.nodes[id], data.head.files.find((r) => r.file === snapshot.nodes[id]!.filePath), data.headFiles.get(snapshot.nodes[id]!.filePath));
      if (now) m.set(id, { ...now, chip: `${d.chip}${d.delta ? ` ${ARROW[d.delta]}` : ""}` });
    }
    return m;
  }, [ids, data, snapshot]);
  const focus = useMemo<ReadonlySet<string> | undefined>(() => {
    if (scope.kind === "all") return undefined;
    if (scope.kind === "el") return new Set([scope.id]);
    return new Set([...ids].filter((id) => snapshot.nodes[id]?.filePath === (scope as { path: string }).path));
  }, [scope, ids, snapshot]);
  const openEl = useCallback(
    (id: string) => {
      const n = snapshot.nodes[id];
      if (!n) return;
      const next: Scope = isFileLikeNode(n) ? { kind: "file", path: n.filePath } : { kind: "el", id, path: n.filePath };
      setHistory((h) => pushPlace(h, { ...h.stack[h.i]!, scope: sameScope(h.stack[h.i]!.scope, next) ? { kind: "all" } : next }));
    },
    [snapshot],
  );
  const codeFiles = scope.kind === "all" ? changed.filter((f) => filter === "all" || filter === "elements" || (filter === "gained" ? f.flag === "gained" || f.flag === "mixed" : f.flag === "lost" || f.flag === "mixed")) : files.filter((f) => f.file === scope.path);
  const showInTree = (file: string, line: number) => {
    const at = elementAtLineOf(snapshot, file, line);
    go({ scope: at ? { kind: "el", id: at, path: file } : { kind: "file", path: file }, view: "render" });
  };
  // F7 / ⇧F7: the next / previous row with a delta (Code), else the next / previous file whose coverage changed
  const step = (d: 1 | -1) => {
    if (view === "code") {
      const rows = [...(root.current?.querySelectorAll<HTMLElement>('tr[data-delta="gained"], tr[data-delta="lost"], tr[data-delta="new"]') ?? [])];
      if (!rows.length) return;
      const at = rows.indexOf(document.activeElement as HTMLElement);
      const next = rows[at < 0 ? (d > 0 ? 0 : rows.length - 1) : (at + d + rows.length) % rows.length]!;
      next.focus();
      next.scrollIntoView({ block: "nearest" });
      return;
    }
    const order = changed.map((f) => ({ kind: "file", path: f.file }) as Scope);
    const next = stepPick(order, scope, d);
    if (next) go({ scope: next });
  };
  const counts = { gained: files.filter((f) => f.flag === "gained" || f.flag === "mixed").length, lost: files.filter((f) => f.flag === "lost" || f.flag === "mixed").length };
  const [side, setSide] = usePersistentState("pervidere.allChangesSide", SIDE_WIDTH);
  return (
    <div
      className="pv-allch"
      ref={root}
      data-act="cmp-window"
      onKeyDown={(e) => {
        e.stopPropagation();
        if (isTyping(e.target) || e.metaKey || e.ctrlKey || e.altKey || e.key !== "F7") return;
        e.preventDefault();
        step(e.shiftKey ? -1 : 1);
      }}
      onContextMenu={(e) => {
        e.stopPropagation();
        if (e.defaultPrevented || isTyping(e.target)) return;
        const at = (e.target as HTMLElement).closest<HTMLElement>("[data-m-el]");
        const el = at?.dataset.mEl;
        if (el && snapshot.nodes[el]) {
          // a tree row copies its own mark (rendered / called here), anything else the element's
          const title = at?.dataset.mark ?? elementMark(data, el)?.title;
          return openMenu(e, compareElementMenu(ctx, el, title), displayName(snapshot.nodes[el]!));
        }
        openMenu(e, compareWindowMenu(ctx), "Coverage runs");
      }}
    >
      <aside className="pv-allch__side" aria-label="Files compared" style={{ width: side }}>
        <CompareFileList ctx={ctx} files={files} elements={elements} />
        <SideSash width={side} onWidth={setSide} />
      </aside>
      <section className="pv-allch__main">
        <CompareHeader ctx={ctx} totals={totals} banners={src.banners} counts={counts} others={others} onPick={onPick} container={root} />
        <div className="pv-allch__bar">
          <span className="pv-allch__nav">
            <ActionIconButton label="Back (⌘ [ · Alt+←)" icon={<IconBack size={14} />} size="2xs" onClick={back} disabled={history.i === 0} />
            <ActionIconButton label="Forward (⌘ ] · Alt+→)" icon={<IconForward size={14} />} size="2xs" onClick={forward} disabled={history.i >= history.stack.length - 1} />
          </span>
          <SegmentedControl look="line" label="View" value={view} onValueChange={(v) => go({ view: v as ViewKind })} options={views} />
          <Crumbs snapshot={snapshot} scope={scope} element={scope.kind === "el" ? snapshot.nodes[scope.id] : undefined} onScope={(s) => go({ scope: s })} />
          <span className="pv-allch__legend">
            <span className="pv-cdelta" data-delta="gained">▲</span> <span className="pv-allch__word">gained</span>
            <span className="pv-cdelta" data-delta="lost">▼</span> <span className="pv-allch__word">lost</span>
            <span className="pv-cdelta" data-delta="new">+</span> <span className="pv-allch__word">new line</span>
          </span>
        </div>
        <CompareMarksContext.Provider value={marks}>
          <div className="pv-allch__view">
            {view === "code" ? (
              <CoverageCompare source={src} files={codeFiles} ctx={ctx} showInTree={showInTree} />
            ) : !ids.size ? (
              <div className="pv-allch__note">No scanned element is in a file whose coverage changed: see Code.</div>
            ) : view === "diagram" ? (
              <ReactFlowProvider>
                <ChangesDiagram snapshot={snapshot} index={index} review={NO_REVIEW} all={ids} max={DIAGRAM_MAX} pickAny focus={focus} only={false} onOnly={() => undefined} changes={NO_CHANGES} removed={[]} onOpen={openEl} onOpenRemoved={() => undefined} onAll={() => go({ scope: { kind: "all" } })} onShowIn={(id, v) => go({ scope: { kind: "el", id, path: snapshot.nodes[id]?.filePath ?? "" }, view: v })} menuHost={root} marks={cardMarks} cardMenu={(id) => compareElementMenu(ctx, id, elementMark(data, id)?.title)} />
              </ReactFlowProvider>
            ) : view === "render" ? (
              <ChangesRenderTree snapshot={snapshot} index={index} ids={ids} focus={focus} changes={NO_CHANGES} removed={[]} ghosts={NO_GHOSTS} picked={scope} onOpen={openEl} onOpenRemoved={() => undefined} />
            ) : (
              <ChangesCallTree snapshot={snapshot} index={index} ids={ids} focus={focus} changes={NO_CHANGES} removed={[]} onOpen={openEl} onOpenRemoved={() => undefined} />
            )}
          </div>
        </CompareMarksContext.Provider>
      </section>
    </div>
  );
}

const NO_CHANGES = new Map<string, ElementChange>();
const NO_GHOSTS = new Map<string, RemovedHere[]>();
const isFileLikeNode = (n: GraphNode) => n.kind === "module" || !!n.file;

/** The innermost declaration of `file` holding `line` (Show in the Render tree tab). */
function elementAtLineOf(snapshot: Snapshot, file: string, line: number): string | undefined {
  let best: GraphNode | undefined;
  for (const n of Object.values(snapshot.nodes)) {
    if (n.filePath !== file || !n.loc || isFileLikeNode(n)) continue;
    const end = n.endLine ?? n.loc.line;
    if (line < n.loc.line || line > end) continue;
    if (!best || n.loc.line >= best.loc!.line) best = n;
  }
  return best?.id;
}

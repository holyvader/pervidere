import type { Snapshot } from "@pervidere/schema";
import { create } from "zustand";
import { graphIndexOf, type GraphIndex } from "../graph/relations.ts";
import type { ScanSettings } from "./api.ts";
import { fetchSnapshot } from "./snapshotLoad.ts";
import { pruneOlder } from "./projects.ts";
import { readMergeSetting, startScan } from "./scanJob.ts";
import type { ScanState } from "../store.ts";
import type { ChangesScope } from "./allChanges.ts";
import { focusOrigin } from "./focusReturn.ts";

/*
 * The All changes dialog and what it shows: the working tree against HEAD (the Changes view's list),
 * or a comparison — a pull / merge request or a branch against its base. A comparison is read here
 * (its own progress, never the panel over the canvas) and lives only in the dialog: the main window
 * keeps showing the project as it was. Closing the dialog keeps the comparison, so it opens again as
 * it was left (the Changes view offers it back) until another one is read or it's dropped.
 */

export type CompareRequest = NonNullable<ScanSettings["diff"]>;

export interface Comparison {
  /** The project folder. */
  dir: string;
  request: CompareRequest;
  /** What it compares, for the dialog's title before the snapshot is in: "#12 Fix the header", "feat/x". */
  label: string;
  snapshot?: Snapshot;
  index?: GraphIndex;
  file?: string;
  /** The read in progress (or how it ended). */
  progress?: ScanState;
  error?: string;
  /** Where the dialog opens once the snapshot is in (a file of a commit, F7), applied once. */
  scope?: ChangesScope;
  /** Claude threads started on it (Ask Claude, Run flow): their suggestions come back as drafts. */
  claude?: { root: string; thread: string }[];
  /** The Review panel under the file list: folded until it's opened, or a comment is pending. */
  reviewOpen?: boolean;
}

interface CompareDialogState {
  open: boolean;
  /** What the dialog shows: the working tree's changes, the comparison, or two coverage runs (F18). */
  source: "worktree" | "compare" | "coverage";
  comparison?: Comparison;
  /** Two coverage runs compared (snapshot ids): the older on the left. */
  coverage?: { base: string; head: string };
  /** Where the focus goes back when it closes (what opened it: a Git log row's grid, a button; test report m3). */
  returnFocus?: HTMLElement | null;
  /** The working tree's file it opens at, in Code (a deleted file picked in Changes); without it, every change. */
  startAt?: string;
}

/** `returnFocus` for a dialog opening now; kept when it's already open (a new comparison in it). */
const opening = (): { returnFocus?: HTMLElement | null; startAt?: string } => ({ startAt: undefined, ...(useCompareDialog.getState().open ? {} : { returnFocus: focusOrigin() }) });

export const useCompareDialog = create<CompareDialogState>(() => ({ open: false, source: "worktree" }));
// e2e scripts wait for a comparison to be read
if (typeof window !== "undefined" && import.meta.env?.DEV) (window as unknown as { __pvCompare?: typeof useCompareDialog }).__pvCompare = useCompareDialog;

/** Opens the dialog on the working tree's changes (the Changes view's "Show all changes"). */
export function openAllChanges() {
  useCompareDialog.setState({ open: true, source: "worktree", ...opening() });
}

/** Opens the dialog at one file's code diff: a deleted file, which has no tab to show it in. */
export function openChangesOf(path: string) {
  useCompareDialog.setState({ open: true, source: "worktree", ...opening(), startAt: path });
}

/** Opens the dialog on the comparison kept from before (if any). */
export function openKeptComparison() {
  if (useCompareDialog.getState().comparison) useCompareDialog.setState({ open: true, source: "compare", ...opening() });
}

/** Opens the dialog on two coverage runs (F18): `base` the older (left), `head` the newer (right). The app's lens is not touched. */
export function openRunsCompare(base: string, head: string) {
  useCompareDialog.setState({ open: true, source: "coverage", coverage: { base, head }, ...opening() });
}

export function closeCompareDialog() {
  useCompareDialog.setState({ open: false });
}

/** Forgets the kept comparison (its exported trees go with it: lib/awayCleanup.ts). */
export function dropComparison() {
  useCompareDialog.setState((s) => ({ comparison: undefined, source: s.source === "coverage" ? "coverage" : "worktree", open: s.open && s.source !== "compare" }));
}

/** The label of a comparison request: the PR / MR's number and title, else the branch. */
export function requestLabel(r: CompareRequest): string {
  if (r.request) {
    const n = /(\d+)/.exec(r.request)?.[1];
    const mark = r.request.includes("merge-requests") ? "!" : "#";
    return [n ? `${mark}${n}` : r.request, r.requestInfo?.title].filter(Boolean).join(" ");
  }
  // a commit (`<sha>~1..<sha>`) by its short sha, a range of commits as `old..new`, a sha against the working tree
  const sha = (v?: string) => (v && /^[0-9a-f]{40,64}$/.test(v) ? v.slice(0, 7) : undefined);
  const parentOf = /^([0-9a-f]{40,64})~1$/.exec(r.base ?? "")?.[1];
  if (r.head && sha(r.head) && parentOf === r.head) return sha(r.head)!;
  if (r.head && sha(r.head) && parentOf) return `${sha(parentOf)}..${sha(r.head)}`;
  if (r.head && sha(r.head) && sha(r.base)) return `${sha(r.base)}..${sha(r.head)}`;
  if (r.worktree && r.base) return `${sha(r.base) ?? r.base} → working tree`;
  return r.head ?? (r.worktree ? "Working tree" : "Comparison");
}

let seq = 0;

/** Puts a snapshot that is a comparison into the dialog and opens it (a comparison never loads into the main window). */
export function showComparison(snap: Snapshot, file: string) {
  const cur = useCompareDialog.getState().comparison;
  const d = snap.diff!;
  const request: CompareRequest = cur?.file === file || (cur && cur.dir === snap.rootDir && !cur.snapshot) ? cur.request : requestOf(d);
  useCompareDialog.setState({
    open: true,
    source: "compare",
    ...opening(),
    comparison: { ...(cur && cur.dir === snap.rootDir ? cur : {}), dir: snap.rootDir, request, label: cur?.label ?? requestLabel(request), snapshot: snap, index: graphIndexOf(snap), file, error: undefined },
  });
}

function requestOf(d: NonNullable<Snapshot["diff"]>): CompareRequest {
  const head = d.head;
  const which = head.request ? { request: head.ref, requestInfo: { title: head.request.title, author: head.request.author, url: head.request.url } } : { head: head.ref };
  return { base: d.base.ref, against: d.against, ...which };
}

/**
 * Reads a comparison (a PR / MR or a branch against `request.base`) and shows it in the dialog. The
 * dialog opens at once with the read's progress; the structure snapshot comes in first, the typed
 * one replaces it.
 */
export async function openCompare(dir: string, request: CompareRequest, opts: { scope?: ChangesScope; label?: string } = {}): Promise<void> {
  const mine = ++seq;
  const label = opts.label ?? requestLabel(request);
  useCompareDialog.setState({ open: true, source: "compare", ...opening(), comparison: { dir, request, label, ...(opts.scope ? { scope: opts.scope } : {}) } });
  const patch = (p: Partial<Comparison>) => {
    if (mine !== seq) return;
    const c = useCompareDialog.getState().comparison;
    if (c) useCompareDialog.setState({ comparison: { ...c, ...p } });
  };
  const outcome = await startScan(
    dir,
    { types: true, merge: readMergeSetting(), diff: request },
    (file) => {
      if (mine !== seq) return;
      void fetchSnapshot(file)
        .then((snap) => {
          if (mine !== seq) return;
          // the typed copy replaces the structure one, not the other way round
          const c = useCompareDialog.getState().comparison;
          if (c?.snapshot?.stats.types && !snap.stats.types) return;
          patch({ snapshot: snap, index: graphIndexOf(snap), file });
        })
        .catch((e: Error) => patch({ error: e.message }));
    },
    { onProgress: (progress) => patch({ progress, ...(progress.phase === "failed" ? { error: progress.message } : {}) }) },
  );
  if (outcome.ok && outcome.file) await pruneOlder(outcome.file);
}

/** Reads the shown comparison again (the dialog's Refresh). */
export function refreshComparison() {
  const c = useCompareDialog.getState().comparison;
  if (!c) return;
  void openCompare(c.dir, c.request, { label: c.label });
  if (c.reviewOpen !== undefined) setReviewOpen(c.reviewOpen);
}

/** Opens or folds the comparison's Review panel (another comparison starts folded again). */
export function setReviewOpen(reviewOpen: boolean) {
  const c = useCompareDialog.getState().comparison;
  if (c) useCompareDialog.setState({ comparison: { ...c, reviewOpen } });
}

/** Opens the top bar's Compare list (the palette's command). */
export const OPEN_COMPARE_EVENT = "pv:open-compare";
export const openCompareList = () => window.dispatchEvent(new Event(OPEN_COMPARE_EVENT));

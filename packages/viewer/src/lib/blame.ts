import type { GitBlame, GitBlameCommit, GitBlameOrigin } from "@pervidere/schema";
import { fetchGitCommit, gitGet } from "./api.ts";
import { openGitLog, useGitLog } from "./gitLog.ts";
import { isComparison } from "./diff.ts";
import { useExplorer } from "../store.ts";
import { useCodeEditor } from "./codeEditor.ts";
import { projectRepoState } from "./gitInit.ts";

/*
 * Git blame in the Code view (GT2, Bart 2026-12-21: "git blame and showing in which commit / MR:
 * right-click on the line number, or from the app menu"). Annotations are toggled per file (both
 * editor groups of a file show them); the blame is read from GET /api/git/blame (cached server-side
 * per file, HEAD and the file's size and time) and read again after a save or a new snapshot; the
 * gutter (lib/blameGutter.ts) moves it with the lines while you type. A block's click opens the
 * commit popover (components/blame/BlamePopover.tsx), which asks GET /api/git/blame-origin for the
 * pull / merge request the commit came in with. Pure helpers first (tested in test/blame.test.ts).
 */

export * from "./blameCore.ts";
import { type BlameLoad, type OriginLoad, blameOn, keyOf, rootNow, useBlame } from "./blameCore.ts";

/** Whether annotations apply now: the project's working tree in a repository (not "none": "unknown" may still be one), never a comparison. */
export function blameApplies(): boolean {
  const snap = useExplorer.getState().snapshot;
  return !!snap && !isComparison(snap) && projectRepoState() !== "none";
}

const get = useBlame.getState;
const set = useBlame.setState;

export const fetchBlame = (path: string, file: string) => gitGet<GitBlame>("blame", { path, file }, (d) => Array.isArray((d as GitBlame).lines));
export const fetchBlameOrigin = (path: string, sha: string) => gitGet<GitBlameOrigin>("blame-origin", { path, sha }, (d) => Array.isArray((d as GitBlameOrigin).requests));


/** Reads (or reads again) a file's blame; the one shown stays until the new one is in. */
export async function loadBlame(file: string, root = rootNow()): Promise<GitBlame | undefined> {
  if (!root) return undefined;
  const k = keyOf(root, file);
  const had = get().data[k];
  const keep = had && had.phase !== "error" ? had.blame : undefined;
  set({ data: { ...get().data, [k]: { phase: "loading", ...(keep ? { blame: keep } : {}) } } });
  let next: BlameLoad;
  try {
    const b = await fetchBlame(root, file);
    next = b.error ? { phase: "error", error: b.error } : { phase: "ready", blame: b };
  } catch (e) {
    next = { phase: "error", error: (e as Error).message };
  }
  set({ data: { ...get().data, [k]: next } });
  if (next.phase === "error" && get().on[k]) useExplorer.getState().notify(`Couldn't annotate ${file}: ${next.error}`, "failed");
  return next.phase === "ready" ? next.blame : undefined;
}

/** "Annotate with Git Blame" / "Close Annotations". */
export function toggleBlame(file: string, on = !blameOn(file)) {
  const root = rootNow();
  if (!root) return;
  const k = keyOf(root, file);
  const { [k]: _, ...rest } = get().on;
  set({ on: on ? { ...rest, [k]: true } : rest });
  if (on && get().data[k]?.phase !== "ready") void loadBlame(file, root);
}

/** The commit that last changed line `line` (1-based) of a file, reading its blame first when needed. */
export async function commitAtLine(file: string, line: number): Promise<GitBlameCommit | undefined> {
  const root = rootNow();
  if (!root) return undefined;
  const have = get().data[keyOf(root, file)];
  const b = have?.phase === "ready" ? have.blame : await loadBlame(file, root);
  const i = b?.lines[line - 1];
  return b && i !== undefined ? b.commits[i] : undefined;
}

/** Opens the commit popover at a point, for a commit of a file's blame. */
export function openCommitPopover(file: string, line: number, sha: string, at: { x: number; y: number }) {
  const root = rootNow();
  if (!root) return;
  set({ popover: { root, file, line, sha, at, openedAt: Date.now() } });
  if (!/^0+$/.test(sha)) {
    void loadCommitDetails(root, sha);
    void loadOrigin(root, sha);
  }
}
export const closeCommitPopover = () => set({ popover: undefined });

/** "Show commit for line N": the popover of the line's commit, by the line. */
export async function showCommitForLine(file: string, line: number, at: { x: number; y: number }) {
  const c = await commitAtLine(file, line);
  if (!c) return void useExplorer.getState().notify(`No commit found for line ${line}`, "info");
  openCommitPopover(file, line, c.sha, at);
}

export async function loadCommitDetails(root: string, sha: string) {
  const k = keyOf(root, sha);
  const had = get().details[k];
  if (had && !("error" in had && had.error)) return;
  try {
    const d = await fetchGitCommit(root, sha);
    set({ details: { ...get().details, [k]: d.error ? { error: d.error } : d } });
  } catch (e) {
    set({ details: { ...get().details, [k]: { error: (e as Error).message } } });
  }
}

export async function loadOrigin(root: string, sha: string, again = false) {
  const k = keyOf(root, sha);
  if (!again && get().origins[k]) return;
  set({ origins: { ...get().origins, [k]: { phase: "asking" } } });
  let next: OriginLoad;
  try {
    next = { phase: "done", ...(await fetchBlameOrigin(root, sha)) };
  } catch (e) {
    next = { phase: "done", requests: [], error: (e as Error).message };
  }
  set({ origins: { ...get().origins, [k]: next } });
}

/**
 * "Show commit": the commit in the Git log. One small function so the Git workspace (another
 * developer's `openGitWorkspace({ commit })`) can take its place: today the Git panel's Go to.
 */
export function showCommitInGit(root: string, sha: string) {
  closeCommitPopover();
  openGitLog(root);
  // the Git workspace (GT1), loaded on use (it pulls in the whole Git view)
  void import("./gitWorkspace.ts").then((m) => m.openGitWorkspace({ commit: sha }));
}

/** "Show diff for this commit": the Commit changes dialog (the Git log's own, on the project's repository). */
export function showCommitDiff(root: string, sha: string) {
  closeCommitPopover();
  // the dialog reads the Git log's folder (its diffs are against that repository)
  openGitLog(root);
  void loadCommitDetails(root, sha);
  set({ changes: { root, sha } });
}
export const closeCommitDiff = () => set({ changes: undefined });

/** Runs `fn` once the Git log has read the project's refs (a request's base branch is picked from them). */
export function withGitRefs(root: string, fn: () => void) {
  openGitLog(root);
  const ready = () => useGitLog.getState().dir === root && !!useGitLog.getState().refs;
  if (ready()) return fn();
  const off = useGitLog.subscribe(() => {
    if (!ready()) return;
    off();
    clearTimeout(t);
    fn();
  });
  const t = setTimeout(() => off(), 10_000);
}

// ── keeping it fresh ─────────────────────────────────────────────────────────────────────────────

/** Annotated files are read again after a save (a tab going clean) and with each new snapshot of the project. */
function annotatedFiles(root: string): string[] {
  const pre = `${root}|`;
  return Object.keys(get().on)
    .filter((k) => k.startsWith(pre))
    .map((k) => k.slice(pre.length));
}
if (typeof window !== "undefined") {
  useCodeEditor.subscribe((s, p) => {
    if (s.dirty === p.dirty) return;
    const root = rootNow();
    if (!root) return;
    for (const f of annotatedFiles(root)) if (p.dirty[f] && !s.dirty[f]) void loadBlame(f, root);
  });
  useExplorer.subscribe((s, p) => {
    if (s.snapshot === p.snapshot || !s.snapshot) return;
    // another project: its own annotations; a comparison shows none
    if (p.snapshot?.rootDir !== s.snapshot.rootDir || isComparison(s.snapshot)) return void set({ popover: undefined });
    for (const f of annotatedFiles(s.snapshot.rootDir)) if (!useCodeEditor.getState().dirty[f]) void loadBlame(f, s.snapshot.rootDir);
  });
}

/** Tests and the e2e. */
if (typeof window !== "undefined" && import.meta.env?.DEV) (window as unknown as { __pvBlame?: typeof useBlame }).__pvBlame = useBlame;

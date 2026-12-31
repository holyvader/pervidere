import type { ChangeKind, GitStatus, GitStatusFile, Snapshot } from "@pervidere/schema";
import { useMemo } from "react";
import { create } from "zustand";
import { isComparison } from "./diff.ts";
import { fetchGitStatus } from "./api.ts";
import { useDiskFiles } from "./diskFiles.ts";
import { openCode, setTabDiff, useCodeEditor } from "./codeEditor.ts";
import { readSetting, writeSetting } from "./settings.ts";
import { useExplorer, showCode } from "../store.ts";

/*
 * The Changes view's list (an editor's Source Control): the open project's working tree against
 * HEAD (or the base branch), asked of git (GET /api/git/status, read only) when the project opens,
 * after the app writes files, when files change on disk (each quiet re-read of the project), when
 * the window comes back into focus, and every few seconds while the window is visible.
 */

export type Against = GitStatus["against"];

const AGAINST_KEY = "pervidere.changesAgainst";
/** How often the list is asked again while the window is visible (git status is cheap). */
const POLL_MS = 8000;

interface GitStatusState {
  /** The project folder the status is of. */
  dir?: string;
  against: Against;
  status?: GitStatus;
  loading: boolean;
  error?: string;
}

export const useGitStatus = create<GitStatusState>(() => ({ against: readSetting<Against>(AGAINST_KEY, "head"), loading: false }));

/** What a file's diff is against: the commit, how the app names it, and the file's path there. */
export interface FileDiff {
  sha: string;
  ref: string;
  from: string;
  isNew: boolean;
  /** Names everything the diff is of: another key, another diff. */
  key: string;
}

/** A project file that changed: how, and its diff (none outside a git repository). */
export interface FileChange {
  change: ChangeKind;
  diff?: FileDiff;
}

/** How the app names an assistant's starting point, where HEAD or the base branch's name would stand. */
export const CHAT_START = "chat start";

/**
 * Whether a file of the working tree changed, the one answer for its tab's letter and for Show diff
 * (contract IDE-135): against what the Changes view compares with; a file that has nothing there but
 * that changed since an assistant's chat started (its changes were committed meanwhile), against that start.
 */
export function fileChangeOf(snapshot: Snapshot, compared: GitStatus["compared"], listed: GitStatusFile | undefined, file: string): FileChange | undefined {
  if (isComparison(snapshot)) return undefined;
  const session = snapshot.diff?.session ? snapshot.diff : undefined;
  const of = (f: Pick<GitStatusFile, "path" | "status" | "from" | "additions" | "deletions">, sha: string | undefined, ref: string): FileChange => {
    const isNew = f.status === "added" || f.status === "untracked";
    return {
      change: isNew ? "added" : f.status === "deleted" ? "removed" : "changed",
      ...(sha ? { diff: { sha, ref, from: f.from ?? file, isNew, key: `${snapshot.rootDir}|${sha}|${file}|${f.from ?? ""}|${f.status}${f.additions}/${f.deletions}` } } : {}),
    };
  };
  if (listed && compared) return of(listed, compared.sha, compared.ref);
  const touched = session?.files.find((f) => f.path === file);
  return touched && of(touched, session!.compared, CHAT_START);
}

/** `fileChangeOf` a file, kept up to date. */
export function useFileChange(snapshot: Snapshot | undefined, file: string | undefined): FileChange | undefined {
  const root = snapshot?.rootDir;
  const compared = useGitStatus((s) => (s.dir === root ? s.status?.compared : undefined));
  const listed = useGitStatus((s) => (s.dir === root ? s.status?.files.find((f) => f.path === file) : undefined));
  return useMemo(() => (snapshot && file ? fileChangeOf(snapshot, compared, listed, file) : undefined), [snapshot, compared, listed, file]);
}

/**
 * Tabs still shown as a diff whose file has no changes any more (committed, reverted) are plain code
 * again (contract IDE-135). One with unsaved edits stays: its diff is those. `prev`: the list before
 * this one, of the same comparison: a file that left it doesn't go on as a diff against something else.
 */
function endDiffs(status: GitStatus, prev: GitStatus | undefined) {
  const { snapshot } = useExplorer.getState();
  if (!snapshot || status.error || !status.compared) return;
  const { diff, dirty } = useCodeEditor.getState();
  for (const file of Object.keys(diff)) {
    if (dirty[file] || status.files.some((f) => f.path === file)) continue;
    if (prev?.files.some((f) => f.path === file) || !fileChangeOf(snapshot, status.compared, undefined, file)?.diff) setTabDiff(file, false);
  }
}

let asking: Promise<void> | undefined;
let again = false;

/** The open project's folder while it's the working tree (not a comparison, not a branch read from git). */
function projectDir(): string | undefined {
  const s = useExplorer.getState().snapshot;
  if (!s?.rootDir || isComparison(s) || s.commit) return undefined;
  return s.rootDir;
}

/** Asks git again (one at a time: a call meanwhile asks once more when it's done). */
export function refreshGitStatus(): Promise<void> {
  if (asking) {
    again = true;
    return asking;
  }
  asking = (async () => {
    do {
      again = false;
      const dir = projectDir();
      if (!dir) {
        useGitStatus.setState({ dir: undefined, status: undefined, loading: false, error: undefined });
        break;
      }
      const { against } = useGitStatus.getState();
      if (useGitStatus.getState().dir !== dir) useGitStatus.setState({ dir, status: undefined, error: undefined });
      useGitStatus.setState({ loading: true });
      try {
        const status = await fetchGitStatus(dir, against);
        // the project or the source changed meanwhile: the next round asks for that one
        if (projectDir() === dir && useGitStatus.getState().against === against) {
          const prev = useGitStatus.getState().status;
          useGitStatus.setState({ status, error: status.error, loading: false });
          endDiffs(status, prev);
        } else again = true;
      } catch (e) {
        useGitStatus.setState({ error: (e as Error).message, loading: false });
      }
    } while (again);
  })().finally(() => {
    asking = undefined;
  });
  return asking;
}

/** What the files are compared with: HEAD (the last commit) or the base branch from the merge-base. */
export function setAgainst(against: Against) {
  writeSetting(AGAINST_KEY, against);
  useGitStatus.setState({ against, status: undefined });
  void refreshGitStatus();
}

/** Keeps the list up to date (App.tsx, once). Returns the cleanup. */
export function startGitStatus(): () => void {
  void refreshGitStatus();
  const offProject = useExplorer.subscribe((s, prev) => {
    if (s.snapshot !== prev.snapshot) void refreshGitStatus();
  });
  const offWrites = useCodeEditor.subscribe((s, prev) => {
    if (s.written !== prev.written) void refreshGitStatus();
  });
  // any file written on disk (a style sheet, a Markdown file: the project isn't read again for those)
  const offDisk = useDiskFiles.subscribe((s, prev) => {
    if (s.versions !== prev.versions) void refreshGitStatus();
  });
  const onFocus = () => void refreshGitStatus();
  window.addEventListener("focus", onFocus);
  const timer = setInterval(() => {
    if (document.visibilityState === "visible" && projectDir()) void refreshGitStatus();
  }, POLL_MS);
  return () => {
    offProject();
    offWrites();
    offDisk();
    window.removeEventListener("focus", onFocus);
    clearInterval(timer);
  };
}

/** The commit a project file is compared with in the editor's gutter (HEAD, or the merge-base), when known. */
export function comparedSha(dir: string): string | undefined {
  const s = useGitStatus.getState();
  return s.dir === dir ? s.status?.compared?.sha : undefined;
}

/** Opens a project file in the Code view as a diff against what the Changes view compares with, at its first change from `line` on. */
export function openDiff(file: string, line = 1) {
  showCode();
  setTabDiff(file, true);
  openCode({ file, line });
  useCodeEditor.setState({ diffGo: { file, line } });
  // (asked for from a chat, long after: git may have no change to show by now)
  void refreshGitStatus();
}

import type { GitStatus } from "@pervidere/schema";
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
        if (projectDir() === dir && useGitStatus.getState().against === against) useGitStatus.setState({ status, error: status.error, loading: false });
        else again = true;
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
}

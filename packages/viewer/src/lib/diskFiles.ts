import { create } from "zustand";

/*
 * Which project files changed on disk, whoever wrote them (Claude, a formatter, git, another editor):
 * the servers' `/api/watch` stream says so (`disk` events, lib/watch.ts) for any file, those a scan
 * never reads too, and before the project is read again. What shows a file's text reads it again when
 * its version moves (`useDiskVersion`).
 */
interface DiskFilesState {
  /** `<root>|<file>` → how many times it changed. */
  versions: Record<string, number>;
  /** Moves when any file may have changed: too many to name, the stream was cut, the window came back. */
  all: number;
}

export const useDiskFiles = create<DiskFilesState>(() => ({ versions: {}, all: 0 }));

/** Files (relative to `root`) were written; `*`: any may have been. */
export function filesWritten(root: string, files: readonly string[]) {
  if (!files.length) return;
  useDiskFiles.setState((s) => {
    if (files.includes("*")) return { all: s.all + 1 };
    const versions = { ...s.versions };
    for (const f of files) versions[`${root}|${f}`] = (versions[`${root}|${f}`] ?? 0) + 1;
    return { versions };
  });
}

/** A number that moves when the file may have changed on disk. A commit's file (`sha`) never does. */
export const diskVersion = (s: DiskFilesState, root: string, file: string | undefined, sha: string) => (!file || sha !== "worktree" ? 0 : (s.versions[`${root}|${file}`] ?? 0) + s.all);

export const useDiskVersion = (root: string, file: string | undefined, sha: string) => useDiskFiles((s) => diskVersion(s, root, file, sha));

/** The window coming back reads the open files again at most this often. */
const FOCUS_MS = 2000;

/** The window back in front: what's open is read again (a folder nobody watches, an event the system dropped). Returns the cleanup. */
export function startDiskFocus(): () => void {
  let last = 0;
  const onFocus = () => {
    if (Date.now() - last < FOCUS_MS) return;
    last = Date.now();
    filesWritten("", ["*"]);
  };
  window.addEventListener("focus", onFocus);
  return () => window.removeEventListener("focus", onFocus);
}

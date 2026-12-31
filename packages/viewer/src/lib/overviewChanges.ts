import type { GitStatus } from "@pervidere/schema";
import { create } from "zustand";
import { fetchGitStatus } from "./api.ts";
import type { PanelRow } from "./projectsPanel.ts";

/*
 * What changed in each folder of the Overview. A worktree, or a branch of a ticket, is held against the
 * branch it came from, commits included: that is the work of the ticket. A main checkout without one is
 * held against its last commit. Read one folder after another, and only while the Overview is on screen.
 */

export interface FolderChanges {
  status?: GitStatus;
  error?: string;
  at: number;
  /** What the row said when it was read (`signature`). */
  sig: string;
}
export const useOverviewChanges = create<{ byDir: Record<string, FolderChanges>; reading?: string }>(() => ({ byDir: {} }));

const FRESH_MS = 60_000;
type Row = Pick<PanelRow, "dir" | "kind" | "issue" | "changed" | "head" | "ahead" | "branch" | "activity">;

export const againstOf = (r: Pick<Row, "kind" | "issue">): GitStatus["against"] => (r.issue || (r.kind !== "main" && r.kind !== "folder") ? "base" : "head");
export const signature = (r: Row) => [r.changed, r.head, r.ahead, r.branch].join(" ");

/** Whether a folder is to be read (again): never read, something about its row changed, an assistant works there, or it is a while ago. */
export function due(r: Row, had: FolderChanges | undefined, now: number, pickedNow = false): boolean {
  if (r.kind === "folder") return false;
  if (!had || had.sig !== signature(r)) return true;
  return now - had.at > (r.activity === "working" || pickedNow ? 5_000 : FRESH_MS);
}

export interface Counts {
  files: number;
  additions: number;
  deletions: number;
}
export const countsOf = (s: GitStatus | undefined): Counts | undefined => s && { files: s.files.length, additions: s.files.reduce((n, f) => n + f.additions, 0), deletions: s.files.reduce((n, f) => n + f.deletions, 0) };
/** Together, for a ticket; none while no project of it was read. */
export function sumCounts(list: readonly (Counts | undefined)[]): Counts | undefined {
  const read = list.filter((c): c is Counts => !!c);
  return read.length ? read.reduce((a, b) => ({ files: a.files + b.files, additions: a.additions + b.additions, deletions: a.deletions + b.deletions })) : undefined;
}

async function readFolder(r: Row): Promise<void> {
  const sig = signature(r);
  useOverviewChanges.setState({ reading: r.dir });
  let entry: FolderChanges;
  try {
    let status = await fetchGitStatus(r.dir, againstOf(r));
    // no branch to hold it against (a repository of one branch): what isn't committed
    if (status.error && status.against === "base") status = await fetchGitStatus(r.dir, "head");
    entry = status.error ? { error: status.error, at: Date.now(), sig } : { status, at: Date.now(), sig };
  } catch (e) {
    entry = { error: (e as Error).message, at: Date.now(), sig };
  }
  useOverviewChanges.setState((s) => ({ byDir: { ...s.byDir, [r.dir]: entry }, reading: undefined }));
}

let running = false;
/** Reads what is due, one folder at a time, the picked ones first; `rows` is asked again before each, so it ends when the Overview goes. */
export async function readDue(rows: () => { rows: readonly Row[]; picked: ReadonlySet<string> } | undefined): Promise<void> {
  if (running) return;
  running = true;
  try {
    for (;;) {
      const now = rows();
      if (!now) return;
      const { byDir } = useOverviewChanges.getState();
      const wanted = now.rows.filter((r) => due(r, byDir[r.dir], Date.now(), now.picked.has(r.dir)));
      const next = wanted.find((r) => now.picked.has(r.dir)) ?? wanted[0];
      if (!next) return;
      await readFolder(next);
    }
  } finally {
    running = false;
  }
}
/** Read again, after something here changed it (a commit, a revert). */
export const forgetChanges = (dirs?: readonly string[]) => useOverviewChanges.setState((s) => ({ byDir: dirs ? Object.fromEntries(Object.entries(s.byDir).filter(([d]) => !dirs.includes(d))) : {} }));

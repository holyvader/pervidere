import type { GitSynced, GitSyncedCommit } from "@pervidere/schema";
import { create } from "zustand";
import { fetchGitSynced } from "./api.ts";
import { appGitWriteSince } from "./appGitWrites.ts";
import { useGitStatus } from "./gitStatus.ts";
import { readSetting, writeSetting } from "./settings.ts";
import { WHAT_CHANGED_KEY, WHAT_CHANGED_OUTSIDE_KEY, WHAT_CHANGED_TARGET_KEY } from "./syncKeys.ts";

/*
 * What changed: after a pull, merge, rebase or fast-forward brings in commits from the target branch
 * (origin's default branch, or the one set in Settings › Updates), a dialog lists them. Found by
 * watching the open project's HEAD through the Changes poll (lib/gitStatus.ts: every few seconds,
 * on focus, after the app writes), so a sync made in a terminal counts too (unless that's turned off,
 * then only within a minute of the app's own pull). The last sync stays as a status bar chip until
 * the next one or until it's dismissed.
 */

export { WHAT_CHANGED_CHIP_KEY, WHAT_CHANGED_KEY, WHAT_CHANGED_OUTSIDE_KEY, WHAT_CHANGED_TARGET_KEY } from "./syncKeys.ts";
/** Per project folder: the branch and HEAD last seen. */
export const headKey = (dir: string) => `pervidere.syncHead:${dir}`;
/** Per project folder: the last sync (the chip, and the dialog opened again). */
export const lastKey = (dir: string) => `pervidere.syncLast:${dir}`;
/** A move of HEAD this soon after the app's own pull counts as the app's. */
const APP_WRITE_MS = 60_000;

export interface HeadSeen {
  branch: string;
  head: string;
}

/** A sync kept for the chip: what moved, from where, and how many commits it brought. */
export interface SyncRecord {
  dir: string;
  branch: string;
  from: string;
  to: string;
  target: string;
  count: number;
  /** ms since epoch. */
  at: number;
}

/**
 * What a HEAD seen now means against the one remembered: `remember` (nothing to compare: the first
 * look, another branch, a detached HEAD), `same`, or `moved` (the same branch's HEAD changed).
 */
export function headStep(prev: HeadSeen | undefined, now: { branch?: string; head?: string }): "remember" | "same" | "moved" {
  if (!now.branch || !now.head) return "remember";
  if (!prev || prev.branch !== now.branch) return "remember";
  return prev.head === now.head ? "same" : "moved";
}

/** Whether a move of HEAD is asked about: What changed on, and syncs from outside allowed or the app just pulled. */
export function shouldAsk(enabled: boolean, outside: boolean, appWroteRecently: boolean): boolean {
  return enabled && (outside || appWroteRecently);
}

/** The chip's words: "master +2" (the remote's name dropped). */
export const chipLabel = (r: Pick<SyncRecord, "target" | "count">) => `${r.target.replace(/^origin\//, "")} +${r.count}`;

/** Totals over the commits: files (as listed per commit, summed), lines added and removed. */
export function syncTotals(commits: GitSyncedCommit[]) {
  const files = new Set<string>();
  let additions = 0;
  let deletions = 0;
  let more = 0;
  for (const c of commits) {
    for (const f of c.files) files.add(f.path);
    more += c.fileCount - c.files.length;
    additions += c.additions;
    deletions += c.deletions;
  }
  return { files: files.size + more, additions, deletions };
}

/** A commit as text, for Copy and Ask Claude. */
export const commitText = (c: GitSyncedCommit) => [`${c.sha.slice(0, 7)} ${c.subject}`, c.body].filter(Boolean).join("\n\n");

// ── state ──────────────────────────────────────────────────────────────────────────────────────

export interface SyncNewsState {
  open: boolean;
  /** The sync shown (or kept for the chip). */
  record?: SyncRecord;
  result?: GitSynced;
  loading: boolean;
  /** Commits whose details are unfolded (by sha). */
  expanded: Record<string, true>;
}

export const useSyncNews = create<SyncNewsState>(() => ({ open: false, loading: false, expanded: {} }));

const readRecord = (dir: string): SyncRecord | undefined => {
  const r = readSetting<SyncRecord | undefined>(lastKey(dir), undefined);
  return r && typeof r.from === "string" && typeof r.to === "string" && typeof r.count === "number" ? r : undefined;
};

export const targetSetting = () => {
  const t = readSetting<string>(WHAT_CHANGED_TARGET_KEY, "").trim();
  return t || undefined;
};

/** Opens the dialog on the kept sync (the chip), asking git again when its commits aren't in memory. */
export async function openSyncNews() {
  const { record, result } = useSyncNews.getState();
  if (!record) return;
  useSyncNews.setState({ open: true });
  if (result && !result.error) return;
  useSyncNews.setState({ loading: true });
  try {
    const r = await fetchGitSynced(record.dir, record.from, record.to, targetSetting());
    if (useSyncNews.getState().record === record) useSyncNews.setState({ result: r, loading: false });
  } catch (e) {
    if (useSyncNews.getState().record === record) useSyncNews.setState({ result: { commits: [], more: false, error: (e as Error).message }, loading: false });
  }
}

export const closeSyncNews = () => useSyncNews.setState({ open: false });

/** Forgets the kept sync: the chip goes. */
export function dismissSync() {
  const { record } = useSyncNews.getState();
  if (record) writeSetting(lastKey(record.dir), undefined);
  useSyncNews.setState({ record: undefined, result: undefined, open: false, expanded: {} });
}

export function toggleCommit(sha: string) {
  const { expanded } = useSyncNews.getState();
  const next = { ...expanded };
  if (next[sha]) delete next[sha];
  else next[sha] = true;
  useSyncNews.setState({ expanded: next });
}

let checking = false;

/** One look at the open project's HEAD (from the Changes poll's answer). Exported for tests. */
export async function checkHead(dir: string, branch: string | undefined, head: string | undefined): Promise<void> {
  if (checking) return;
  const prev = readSetting<HeadSeen | undefined>(headKey(dir), undefined);
  const step = headStep(prev, { branch, head });
  if (step === "same") return;
  if (branch && head) writeSetting(headKey(dir), { branch, head } satisfies HeadSeen);
  if (step !== "moved" || !prev) return;
  if (!shouldAsk(readSetting(WHAT_CHANGED_KEY, true), readSetting(WHAT_CHANGED_OUTSIDE_KEY, true), appGitWriteSince(APP_WRITE_MS))) return;
  checking = true;
  try {
    const result = await fetchGitSynced(dir, prev.head, head!, targetSetting());
    if (result.error || !result.commits.length) return;
    const record: SyncRecord = { dir, branch: branch!, from: prev.head, to: head!, target: result.target ?? "the target branch", count: result.commits.length, at: Date.now() };
    writeSetting(lastKey(dir), record);
    useSyncNews.setState({ open: true, record, result, loading: false, expanded: { [result.commits[0]!.sha]: true } });
  } catch {
    /* git unavailable: nothing to show */
  } finally {
    checking = false;
  }
}

/** Watches the Changes poll's answers (App.tsx, once). Returns the cleanup. */
export function startSyncNews(): () => void {
  const look = () => {
    const { dir, status } = useGitStatus.getState();
    if (!dir) return;
    // the chip of this project's last sync
    const kept = useSyncNews.getState().record;
    if (kept?.dir !== dir) {
      const r = readRecord(dir);
      useSyncNews.setState(r ? { record: r, result: undefined, expanded: {} } : { record: undefined, result: undefined, expanded: {} });
    }
    const repo = status?.repo;
    if (repo) void checkHead(dir, repo.branch, repo.head);
  };
  look();
  return useGitStatus.subscribe((s, prev) => {
    if (s.status !== prev.status || s.dir !== prev.dir) look();
  });
}

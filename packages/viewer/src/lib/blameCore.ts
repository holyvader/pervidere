import type { GitBlame, GitBlameCommit, GitBlameOrigin, GitCommitDetails } from "@pervidere/schema";
import { create } from "zustand";
import { useExplorer } from "../store.ts";

/*
 * Git blame's light half (GT2): the pure helpers and the store, imported by the editor's gutter
 * (lib/blameGutter.ts, loaded with every editor: no menus, dialogs or git log here, or the editor's
 * modules would load in a cycle). The actions are lib/blame.ts. Tested in test/blame.test.ts.
 */

// ── pure ─────────────────────────────────────────────────────────────────────────────────────────

/** Lines `from`..`to` (1-based, inclusive) last changed by the same commit (an index into the blame's commits). */
export interface BlameBlock {
  from: number;
  to: number;
  commit: number;
}

/** Runs of lines from the same commit; `-1` (a line typed since the blame) is a run of its own kind. */
export function blameBlocks(lines: ArrayLike<number>): BlameBlock[] {
  const out: BlameBlock[] = [];
  for (let i = 0; i < lines.length; i++) {
    const c = lines[i]!;
    const last = out[out.length - 1];
    if (last && last.commit === c) last.to = i + 1;
    else out.push({ from: i + 1, to: i + 1, commit: c });
  }
  return out;
}

export const AGE_STEPS = 5;

/**
 * Each commit's age step, 0 (the newest in the file) to AGE_STEPS − 1 (the oldest), by rank among the
 * file's commit dates (so a file with a few old and one new commit still spreads its colours);
 * `-1` for lines not committed yet.
 */
export function ageSteps(commits: readonly Pick<GitBlameCommit, "date" | "uncommitted">[]): number[] {
  const times = [...new Set(commits.filter((c) => !c.uncommitted).map((c) => Date.parse(c.date) || 0))].sort((a, b) => b - a);
  const rank = new Map(times.map((t, i) => [t, i]));
  return commits.map((c) => {
    if (c.uncommitted) return -1;
    if (times.length <= 1) return 0;
    const r = rank.get(Date.parse(c.date) || 0) ?? 0;
    return Math.round((r / (times.length - 1)) * (AGE_STEPS - 1));
  });
}

/** "today", "yesterday", "3 days ago", "2 weeks ago", "5 months ago", "2 years ago". */
export function relativeDate(iso: string, now = Date.now()): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "";
  const days = Math.floor((now - t) / 86_400_000);
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 14) return `${days} days ago`;
  if (days < 60) return `${Math.floor(days / 7)} weeks ago`;
  if (days < 365) return `${Math.floor(days / 30)} months ago`;
  const y = Math.floor(days / 365);
  return y === 1 ? "a year ago" : `${y} years ago`;
}

/** A date as the popover writes it: "4 January 2026, 10:00". */
export function fullDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return `${d.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })}, ${d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}`;
}

/** The gutter's short author: the first name and the last name's initial ("Alice E."), else as written. */
export function shortAuthor(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length < 2) return name.trim();
  return `${parts[0]} ${[...parts[parts.length - 1]!][0]}.`;
}

/** What a block's first line shows: "Alice E. · 3 days ago", or "Not committed yet". */
export function blameLabel(c: GitBlameCommit | undefined, now = Date.now()): { who: string; when: string } {
  if (!c || c.uncommitted) return { who: "Not committed yet", when: "" };
  return { who: shortAuthor(c.author), when: relativeDate(c.date, now) };
}

/** The block's hover text: sha · author · date, then the message (the full body once read). */
export function blameTooltip(c: GitBlameCommit | undefined, body?: string): string {
  if (!c || c.uncommitted) return "Not committed yet: your changes in this file";
  const head = `${c.sha.slice(0, 8)} · ${c.author}${c.email ? ` <${c.email}>` : ""} · ${fullDate(c.date)}`;
  return [head, "", c.summary, ...(body ? ["", body] : [])].join("\n");
}

// ── the store ────────────────────────────────────────────────────────────────────────────────────

export type BlameLoad = { phase: "loading"; blame?: GitBlame } | { phase: "ready"; blame: GitBlame } | { phase: "error"; error: string };
export type OriginLoad = { phase: "asking" } | ({ phase: "done" } & GitBlameOrigin);

export interface BlamePopoverState {
  root: string;
  file: string;
  line: number;
  sha: string;
  at: { x: number; y: number };
  /** When it opened: a focus moved back by the menu that opened it doesn't close it at once. */
  openedAt: number;
}

interface BlameState {
  /** Files annotated now (project-relative), per project root. */
  on: Record<string, true>;
  /** `root|file` → its blame. */
  data: Record<string, BlameLoad>;
  /** `root|sha` → the request it came in with. */
  origins: Record<string, OriginLoad>;
  /** `root|sha` → the commit's details (message, files). */
  details: Record<string, GitCommitDetails | { error: string }>;
  popover?: BlamePopoverState;
  /** The Commit changes dialog open from the popover. */
  changes?: { root: string; sha: string };
}

export const useBlame = create<BlameState>(() => ({ on: {}, data: {}, origins: {}, details: {} }));

export const keyOf = (root: string, x: string) => `${root}|${x}`;
export const rootNow = () => useExplorer.getState().snapshot?.rootDir;
export const blameOn = (file: string, root = rootNow()) => !!root && !!useBlame.getState().on[keyOf(root, file)];
export const blameOf = (file: string, root = rootNow()): BlameLoad | undefined => (root ? useBlame.getState().data[keyOf(root, file)] : undefined);

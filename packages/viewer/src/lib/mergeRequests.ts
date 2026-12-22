import type { GitRefs, HostCiState, HostRequestDetail, HostRequestRow, HostRequestRows } from "@pervidere/schema";
import { create } from "zustand";
import { readSetting, writeSetting } from "./settings.ts";

/*
 * The Git workspace's Merge requests tab (GT3): the open pull / merge requests of the home project's
 * origin (GET /api/git/mrs, through gh / glab), filtered Mine / Review requested / All, one picked
 * and previewed (GET /api/git/mr: description, files, CI, comments). Refreshed by the button, when
 * the tab is shown and every AUTO_MS while it stays shown (MergeRequestsPane), never while hidden.
 */

export type MrFilter = "mine" | "review" | "all";
export const MR_FILTERS: { value: MrFilter; label: string }[] = [
  { value: "mine", label: "Mine" },
  { value: "review", label: "Review requested" },
  { value: "all", label: "All" },
];
const FILTER_KEY = "pervidere.gitMrs.filter";
/** While shown: read again this often, and on coming back when older than STALE_MS. */
export const AUTO_MS = 2 * 60_000;
export const STALE_MS = 60_000;

interface MrState {
  dir?: string;
  list?: HostRequestRows;
  loading: boolean;
  /** When the list was last read (ms). */
  at: number;
  filter: MrFilter;
  picked?: number;
  details: Record<number, HostRequestDetail | "loading">;
}

const readFilter = (): MrFilter => {
  const f = readSetting<string>(FILTER_KEY, "all");
  return f === "mine" || f === "review" ? f : "all";
};
export const useMergeRequests = create<MrState>(() => ({ loading: false, at: 0, filter: readFilter(), details: {} }));
const set = useMergeRequests.setState;
const get = useMergeRequests.getState;

// ── pure helpers ────────────────────────────────────────────────────────────────────────────────

const same = (a: string | undefined, b: string | undefined) => !!a && !!b && a.toLowerCase() === b.toLowerCase();
/** The rows a filter keeps (Mine: authored by me; Review requested: I'm asked to review). Without `me`, only All has rows. */
export function filterRows(rows: readonly HostRequestRow[], filter: MrFilter, me: string | undefined): HostRequestRow[] {
  if (filter === "all") return [...rows];
  if (!me) return [];
  return rows.filter((r) => (filter === "mine" ? same(r.author, me) : (r.reviewers ?? []).some((x) => same(x, me))));
}
export function filterCounts(rows: readonly HostRequestRow[], me: string | undefined): Record<MrFilter, number> {
  return { mine: filterRows(rows, "mine", me).length, review: filterRows(rows, "review", me).length, all: rows.length };
}
/** `#12` on GitHub, `!12` on GitLab. */
export const mrMark = (r: Pick<HostRequestRow, "provider" | "number">) => `${r.provider === "gitlab" ? "!" : "#"}${r.number}`;
export const mrNoun = (provider: "github" | "gitlab" | undefined) => (provider === "gitlab" ? "merge request" : "pull request");

export const CI_WORD: Record<HostCiState, string> = { passed: "CI passed", failed: "CI failed", running: "CI running", pending: "CI pending", canceled: "CI canceled", skipped: "CI skipped" };

/** "3 min ago", "2 h ago", "5 d ago", else the date. */
export function ago(iso: string | undefined, now = Date.now()): string {
  if (!iso) return "";
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 30 * 86400) return `${Math.floor(s / 86400)} d ago`;
  return new Date(t).toISOString().slice(0, 10);
}

/**
 * What "Check out branch" does for a request: switch to its local branch, else to origin's (its
 * local twin made by the switch dialog), else why it can't (a fork's branch, or not fetched yet).
 */
export function checkoutTarget(r: Pick<HostRequestRow, "headBranch">, refs: Pick<GitRefs, "local" | "remote" | "head"> | undefined): { branch: string; current?: boolean } | { reason: string } {
  const b = r.headBranch;
  if (!b) return { reason: "The host didn't say which branch it comes from" };
  if (!refs) return { reason: "The repository's branches aren't read yet" };
  if (refs.head?.branch === b) return { branch: b, current: true };
  if (refs.local.some((x) => x.name === b)) return { branch: b };
  const remote = refs.remote.find((x) => x.name === `origin/${b}` || x.ref === `refs/remotes/origin/${b}`);
  if (remote) return { branch: remote.name };
  return { reason: `${b} isn't on origin here: Fetch first (or it's a fork's branch)` };
}

/** What Claude is told for "Ask Claude to review": the request, how to read it without checking it out. Pure. */
export function reviewPrompt(r: HostRequestRow, d?: HostRequestDetail): string {
  const noun = r.provider === "gitlab" ? "merge request" : "pull request";
  const cli = r.provider === "gitlab" ? `glab mr diff ${r.number}` : `gh pr diff ${r.number}`;
  const files = d?.files ?? [];
  const lines = [
    `Review ${noun} ${mrMark(r)}${r.title ? ` "${r.title}"` : ""}${r.author ? ` by ${r.author}` : ""}${r.url ? ` (${r.url})` : ""}.`,
    `It merges ${r.headBranch ?? "its branch"} into ${r.baseBranch ?? "the default branch"}; head commit ${r.sha || "unknown"}.`,
    "",
    `It is NOT checked out: read it read-only, e.g. \`git diff ${r.baseBranch ? `origin/${r.baseBranch}` : "origin/HEAD"}...${r.sha ? r.sha.slice(0, 12) : `origin/${r.headBranch ?? ""}`}\` when the commit is here, else \`${cli}\`. Never check out, switch, stash or edit files for this.`,
  ];
  if (files.length) lines.push("", `Changed files (${files.length}${d?.filesMore ? "+" : ""}):`, ...files.slice(0, 200).map((f) => `- ${f.status} ${f.path}${f.from ? ` (from ${f.from})` : ""}${f.additions !== undefined ? ` +${f.additions} −${f.deletions ?? 0}` : ""}`));
  const body = d?.request?.body?.trim();
  if (body) lines.push("", "Its description:", body.length > 4000 ? `${body.slice(0, 4000)}…` : body);
  lines.push("", "Say what's risky or wrong first (with file:line), then smaller points. Be concise.");
  return lines.join("\n");
}

// ── loading ─────────────────────────────────────────────────────────────────────────────────────

let seq = 0;
/** Reads the list for `dir` (a new folder starts over). `force`: even when fresh. */
export async function loadMergeRequests(dir: string | undefined, force = false): Promise<void> {
  if (!dir) return;
  const s = get();
  if (s.dir !== dir) set({ dir, list: undefined, picked: undefined, details: {}, at: 0 });
  else if (!force && (s.loading || Date.now() - s.at < STALE_MS)) return;
  const mine = ++seq;
  set({ loading: true });
  let list: HostRequestRows;
  try {
    const res = await fetch(`/api/git/mrs?${new URLSearchParams({ path: dir })}`, { cache: "no-store" });
    const body = (await res.json().catch(() => ({}))) as Partial<HostRequestRows> & { error?: string };
    list = res.ok && Array.isArray(body.requests) ? (body as HostRequestRows) : { requests: [], error: body.error ?? `The server answered ${res.status}` };
  } catch {
    list = { requests: [], error: "Can't reach the app's server" };
  }
  if (mine !== seq || get().dir !== dir) return;
  // the picked one's preview is read again with the list (CI and comments move)
  const picked = get().picked;
  const stillThere = picked !== undefined && list.requests.some((r) => r.number === picked);
  set({ list, loading: false, at: Date.now(), details: {}, ...(stillThere || picked === undefined ? {} : { picked: undefined }) });
  if (stillThere) void loadMrDetail(picked!);
}

export async function loadMrDetail(n: number, force = false): Promise<void> {
  const dir = get().dir;
  if (!dir) return;
  const had = get().details[n];
  if (had && !force) return;
  set((s) => ({ details: { ...s.details, [n]: "loading" } }));
  let d: HostRequestDetail;
  try {
    const res = await fetch(`/api/git/mr?${new URLSearchParams({ path: dir, number: String(n) })}`, { cache: "no-store" });
    const body = (await res.json().catch(() => ({}))) as Partial<HostRequestDetail>;
    d = res.ok && Array.isArray(body.files) ? (body as HostRequestDetail) : { files: [], checks: [], comments: [], error: body.error ?? `The server answered ${res.status}` };
  } catch {
    d = { files: [], checks: [], comments: [], error: "Can't reach the app's server" };
  }
  if (get().dir !== dir) return;
  set((s) => ({ details: { ...s.details, [n]: d } }));
}

/** Picks a request: its preview opens (read once per list). */
export function pickRequest(n: number | undefined) {
  set({ picked: n });
  if (n !== undefined) void loadMrDetail(n);
}

export function setMrFilter(filter: MrFilter) {
  set({ filter });
  writeSetting(FILTER_KEY, filter === "all" ? undefined : filter);
}

/** The row of a request in the list read. */
export const rowOf = (n: number | undefined): HostRequestRow | undefined => (n === undefined ? undefined : get().list?.requests.find((r) => r.number === n));

/** Tests and the e2e. */
if (typeof window !== "undefined" && import.meta.env?.DEV) (window as unknown as { __pvMrs?: typeof useMergeRequests }).__pvMrs = useMergeRequests;

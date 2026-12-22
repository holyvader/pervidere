import type { GitCommit, GitRefLabel } from "@pervidere/schema";

/*
 * The Git panel's pure parts (no React, no store): the calm budget's constants, filters → query
 * parameters, "what could a typed text be", ref pills, dates, links, range selection, scroll
 * anchoring. Tested in test/gitLogModel.test.ts.
 */

/** The calm budget (design §5, D8). */
export const CALM = {
  /** At most one refresh per this many ms (a trigger meanwhile runs once after it). */
  throttleMs: 2000,
  /** Window focus is debounced: alt-tabbing through doesn't refresh. */
  focusDebounceMs: 500,
  /** Input in the panel this recently defers applying a background refresh's result. */
  userBusyMs: 3000,
  /** The host's request list is asked at most this often (A8). */
  requestsEveryMs: 5 * 60_000,
  /** Details follow the selection after it settles. */
  detailsSettleMs: 120,
  /** "Fetched", "Switched to …": how long a status text stays. */
  statusMs: 4000,
  /** Text filter typing. */
  textDebounceMs: 300,
} as const;

export const PAGE_SIZE = 200;
/** Loaded commits are capped (then a row says so). */
export const LOADED_MAX = 50_000;
/** The next page is asked when the window is this close to the loaded end. */
export const PREFETCH_ROWS = 100;

export type DatePreset = "24h" | "7d" | "30d" | "custom";

export interface GitLogFilters {
  /** Full ref names (refs/heads/x, refs/remotes/x, refs/tags/x), HEAD, or a sha ("from 1a2b3c4"). */
  refs: string[];
  author?: string;
  grep?: string;
  datePreset?: DatePreset;
  /** YYYY-MM-DD (custom range). */
  since?: string;
  until?: string;
  /** A project-relative file or folder. */
  file?: string;
  /** History of one file: follows renames. */
  follow?: boolean;
}

export const NO_FILTERS: GitLogFilters = { refs: [] };

const DAY_MS = 86_400_000;
const ymd = (t: number) => new Date(t).toISOString().slice(0, 10);

/** A date filter as the API's since / until (presets from `now`). */
export function dateRange(f: Pick<GitLogFilters, "datePreset" | "since" | "until">, now = Date.now()): { since?: string; until?: string } {
  if (f.datePreset === "24h") return { since: new Date(now - DAY_MS).toISOString().slice(0, 19) + "Z" };
  if (f.datePreset === "7d") return { since: ymd(now - 7 * DAY_MS) };
  if (f.datePreset === "30d") return { since: ymd(now - 30 * DAY_MS) };
  if (f.datePreset === "custom") return { ...(f.since ? { since: f.since } : {}), ...(f.until ? { until: f.until } : {}) };
  return {};
}

/** Why a custom date range can't be used (D5's copy), else undefined. */
export function dateError(since?: string, until?: string): string | undefined {
  const re = /^\d{4}-\d{2}-\d{2}$/;
  if ((since && !re.test(since)) || (until && !re.test(until))) return "Use a date like 2026-01-31";
  if (since && until && since > until) return "The start is after the end";
  return undefined;
}

/** The log's query parameters for these filters (the API's names). */
export function filtersToParams(f: GitLogFilters, now = Date.now()): Record<string, string | string[] | undefined> {
  const { since, until } = dateRange(f, now);
  return {
    ref: f.refs.length ? f.refs : undefined,
    author: f.author?.trim() || undefined,
    grep: f.grep?.trim() || undefined,
    since,
    until,
    file: f.file || undefined,
    follow: f.file && f.follow ? "1" : undefined,
  };
}

/** An author / text / date / path filter is on (no graph: parents may be missing). */
export const hidesGraph = (f: GitLogFilters) => !!(f.author?.trim() || f.grep?.trim() || f.datePreset || f.file);
export const hasFilters = (f: GitLogFilters) => f.refs.length > 0 || hidesGraph(f);

/** What a typed text could be: a sha (prefix) when it's 4–64 hex characters (spaces and case ignored). */
export function looksLikeSha(text: string): boolean {
  return /^[0-9a-f]{4,64}$/i.test(text.trim());
}

export const shortSha = (sha: string) => sha.slice(0, 7);

/** A filter's chip: its label and value (to copy), in the filter bar's order. */
export function filterChips(f: GitLogFilters): { key: keyof GitLogFilters | `ref:${string}`; label: string; value: string }[] {
  const out: { key: keyof GitLogFilters | `ref:${string}`; label: string; value: string }[] = [];
  for (const r of f.refs) out.push({ key: `ref:${r}`, label: /^[0-9a-f]{40,64}$/.test(r) ? `from ${shortSha(r)}` : refShort(r), value: r });
  if (f.author?.trim()) out.push({ key: "author", label: `Author: ${f.author.trim()}`, value: f.author.trim() });
  if (f.grep?.trim()) out.push({ key: "grep", label: `Text: ${f.grep.trim()}`, value: f.grep.trim() });
  if (f.datePreset) {
    const label = f.datePreset === "24h" ? "Last 24 hours" : f.datePreset === "7d" ? "Last 7 days" : f.datePreset === "30d" ? "Last 30 days" : `${f.since ?? "…"} – ${f.until ?? "…"}`;
    out.push({ key: "datePreset", label, value: label });
  }
  if (f.file) out.push({ key: "file", label: f.follow ? `History of ${f.file}` : `Path: ${f.file}`, value: f.file });
  return out;
}

/** refs/heads/x → x, refs/remotes/origin/x → origin/x, refs/tags/v1 → v1. */
export const refShort = (ref: string) => ref.replace(/^refs\/(heads|remotes|tags)\//, "");

export type RefPill =
  | { kind: "head"; name: string; remote?: string; detached?: boolean }
  | { kind: "local"; name: string; remote?: string }
  | { kind: "remote"; name: string }
  | { kind: "tag"; name: string };

/**
 * A commit's ref labels as pills: the checked-out branch first (bold, a HEAD marker), then local
 * branches, then remote ones, then tags; a local branch and its remote on the same commit merge into
 * one pill ("main ⇄ origin").
 */
export function refPills(refs: readonly GitRefLabel[] | undefined): RefPill[] {
  if (!refs?.length) return [];
  const remotes = new Set(refs.filter((r) => r.kind === "remote").map((r) => r.name));
  const used = new Set<string>();
  const out: RefPill[] = [];
  const pairFor = (name: string) => {
    for (const r of remotes) {
      const slash = r.indexOf("/");
      if (r.slice(slash + 1) === name) {
        used.add(r);
        return r.slice(0, slash);
      }
    }
    return undefined;
  };
  for (const r of refs) {
    if (r.kind !== "head") continue;
    if (r.name === "HEAD") out.push({ kind: "head", name: "HEAD", detached: true });
    else out.push({ kind: "head", name: r.name, remote: pairFor(r.name) });
  }
  for (const r of refs) if (r.kind === "local") out.push({ kind: "local", name: r.name, remote: pairFor(r.name) });
  for (const r of refs) if (r.kind === "remote" && !used.has(r.name)) out.push({ kind: "remote", name: r.name });
  for (const r of refs) if (r.kind === "tag") out.push({ kind: "tag", name: r.name });
  return out;
}

/** The full ref name of a pill (for filters): refs/heads/…, refs/remotes/…, refs/tags/… */
export function pillRef(p: RefPill): string {
  if (p.kind === "tag") return `refs/tags/${p.name}`;
  if (p.kind === "remote") return `refs/remotes/${p.name}`;
  if (p.kind === "head" && p.detached) return "HEAD";
  return `refs/heads/${p.name}`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "5 min", "3 h", "2 d", then "3 Dec" (this year) / "3 Dec 2025". */
export function shortDate(iso: string, now = Date.now()): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  const mins = Math.round((now - t) / 60_000);
  if (mins >= 0 && mins < 60) return `${Math.max(1, mins)} min`;
  if (mins >= 0 && mins < 60 * 24) return `${Math.round(mins / 60)} h`;
  if (mins >= 0 && mins < 60 * 24 * 7) return `${Math.round(mins / 60 / 24)} d`;
  const d = new Date(t);
  return `${d.getDate()} ${MONTHS[d.getMonth()]}${d.getFullYear() === new Date(now).getFullYear() ? "" : ` ${d.getFullYear()}`}`;
}
/** "3 Dec" for flow lines and tooltips. */
export function dayMonth(iso: string): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  const d = new Date(t);
  return `${d.getDate()} ${MONTHS[d.getMonth()]}`;
}
export const fullDate = (iso: string) => {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? iso : new Date(t).toLocaleString();
};

/** The commit's page on the host (copy only, Q7), when origin is GitHub / GitLab. */
export function commitLink(remoteUrl: string | undefined, provider: "github" | "gitlab" | undefined, sha: string): string | undefined {
  if (!remoteUrl || !provider) return undefined;
  const m = /^(?:https?:\/\/|ssh:\/\/)?(?:[^@/]+@)?([^/:]+)(?::\d+)?[/:](.+?)(?:\.git)?\/?$/.exec(remoteUrl);
  if (!m) return undefined;
  const [, host, path] = m;
  return provider === "github" ? `https://${host}/${path}/commit/${sha}` : `https://${host}/${path}/-/commit/${sha}`;
}

/** Selection: the shas between `anchor` and `to` (inclusive) in log order. */
export function rangeBetween(order: readonly string[], anchor: string, to: string): string[] {
  const a = order.indexOf(anchor);
  const b = order.indexOf(to);
  if (a < 0 || b < 0) return [to];
  return order.slice(Math.min(a, b), Math.max(a, b) + 1);
}

/** Selected shas in log order (newest first). */
export function inLogOrder(index: ReadonlyMap<string, number>, shas: Iterable<string>): string[] {
  return [...shas].filter((s) => index.has(s)).sort((x, y) => index.get(x)! - index.get(y)!);
}

/**
 * Scroll anchoring (D8): after rows change, the scrollTop that keeps `anchorSha` (the first fully
 * visible row before) at the same pixel offset. Undefined when it's gone.
 */
export function anchoredScroll(prevTop: number, rowH: number, prevIndex: number, nextIndex: number): number {
  return prevTop + (nextIndex - prevIndex) * rowH;
}

/** How many commits a fresh page 1 has above the commit that was on top (the "N new commits ↑" pill). */
export function newOnTop(prev: readonly GitCommit[], next: readonly GitCommit[]): number {
  if (!prev.length || !next.length) return 0;
  const i = next.findIndex((c) => c.sha === prev[0]!.sha);
  return i > 0 ? i : 0;
}

/** A refresh may run now (throttle) or must wait `wait` ms (trailing). */
export function throttleWait(now: number, last: number, throttleMs: number = CALM.throttleMs): number {
  return Math.max(0, last + throttleMs - now);
}

/** "1 commit not pushed to origin/feat/search" and the other counter words (design §3). */
export function upstreamWords(b: { upstream?: string; ahead?: number; behind?: number; gone?: boolean }): string[] {
  const out: string[] = [];
  if (b.gone) out.push(`Its upstream ${b.upstream ?? ""} was deleted`.replace("  ", " "));
  if (b.ahead) out.push(`${b.ahead} ${b.ahead === 1 ? "commit" : "commits"} not pushed to ${b.upstream}`);
  if (b.behind) out.push(`${b.behind} ${b.behind === 1 ? "commit" : "commits"} on ${b.upstream} not pulled`);
  return out;
}
export function baseWords(b: { base?: { ahead: number; behind: number } }, base: string | undefined): string | undefined {
  if (!b.base || !base) return undefined;
  if (b.base.ahead === 0) return `Merged into ${base}`;
  const n = (k: number) => `${k} ${k === 1 ? "commit" : "commits"}`;
  return `${n(b.base.ahead)} not in ${base}, ${n(b.base.behind)} in ${base} not here`;
}

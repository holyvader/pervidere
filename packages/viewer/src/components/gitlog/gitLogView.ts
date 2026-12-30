import type { SelectOption } from "@pervidere/design-system";
import type { GitCommit, GitRefs, GitRequestList, GitTools } from "@pervidere/schema";
import { branchOptions } from "../../lib/branches.ts";
import { GRAPH_COLORS } from "../../lib/gitGraph.ts";
import { refPills, type RefPill } from "../../lib/gitLogModel.ts";
import { isAway, useWorkspace } from "../../lib/workspace.ts";
import { useExplorer } from "../../store.ts";
import { isMac } from "../../lib/keymap.ts";

/* The Git panel's view helpers (no components): its folder, the host chip, row names, lane colours. */

/** The project folder whose repository the panel shows: home's while a comparison is open. */
export function usePanelDir(): { dir?: string; away: boolean } {
  const snapshot = useExplorer((s) => s.snapshot);
  const home = useWorkspace((s) => s.home?.rootDir);
  const away = !!snapshot && isAway(snapshot);
  return { dir: home ?? (away ? undefined : snapshot?.rootDir) ?? snapshot?.rootDir, away };
}

const PROVIDER = { github: { host: "GitHub", tool: "gh" as const, what: "pull requests", public: "github.com" }, gitlab: { host: "GitLab", tool: "glab" as const, what: "merge requests", public: "gitlab.com" } };

export type HostChip = {
  label: string;
  tip: string;
  ok: boolean;
  /** ok / git-only: a known host; unknown: no setting, URL or login names it; none: the setting is None. */
  state: "ok" | "git-only" | "unknown" | "none";
};

/** The header's words for a host nothing names (Bart: never "Couldn't ask GitLab: No GitHub or GitLab remote"). */
export const unknownHostText = (host: string | undefined) => `${host ?? "This remote's host"} isn't a known GitHub or GitLab host. Log in with glab/gh, or set the provider.`;

/**
 * The host chip's text and tooltip (design §3; self-hosted, Bart 2026-12-16), from /tools: the
 * provider (setting, URL or a CLI's login) with its CLI, and the host when it isn't the public one
 * ("GitLab · glab (repo.example.test)"); "git only" with the reason; an unknown host says so (and
 * the header offers Set provider…); the setting None says nothing is asked. None without a remote.
 */
export function hostChip(refs: GitRefs | undefined, tools: GitTools | undefined, requests: GitRequestList | undefined): HostChip | undefined {
  const remote = refs?.repo?.remote;
  if (!remote || !tools) return undefined;
  if (tools.setting === "none") return { label: "No provider", tip: `The provider of ${tools.remote ?? remote.name} is set to None: no pull or merge requests are asked for.`, ok: false, state: "none" };
  const provider = tools.provider;
  if (!provider) return { label: "Unknown host", tip: unknownHostText(tools.host), ok: false, state: "unknown" };
  const p = PROVIDER[provider];
  const t = tools[p.tool];
  const host = tools.host ?? p.public;
  const at = host !== p.public ? ` (${host})` : "";
  if (!t.installed) return { label: "git only", tip: `${p.tool} isn't installed: ${p.what} are matched from git's refs, without titles.`, ok: false, state: "git-only" };
  if (!t.authed) return { label: "git only", tip: t.error ?? `${p.tool} isn't logged in to ${host}: run \`${p.tool} auth login --hostname ${host}\`.`, ok: false, state: "git-only" };
  if (requests?.fallback || (requests?.source === "git" && requests.error)) return { label: "git only", tip: `Couldn't ask ${p.host}: ${requests.fallback ?? requests.error}`, ok: false, state: "git-only" };
  const why = tools.providerFrom === "login" ? ` (${p.tool} is logged in to ${host})` : tools.providerFrom === "setting" ? " (set for this remote)" : "";
  return { label: `${p.host} · ${p.tool}${at}`, tip: `${p.what[0]!.toUpperCase()}${p.what.slice(1)} from the ${p.host} CLI${why}`, ok: true, state: "ok" };
}

/** The Provider dropdown's options: Auto (what it finds), GitLab, GitHub, None. */
export function providerOptions(tools: GitTools | undefined): { value: "auto" | "gitlab" | "github" | "none"; label: string }[] {
  const d = tools?.detected;
  const auto = d ? `Auto (${PROVIDER[d.provider].host} ${d.from === "url" ? "by its URL" : `via ${PROVIDER[d.provider].tool}`})` : "Auto (unknown host)";
  return [
    { value: "auto", label: auto },
    { value: "gitlab", label: "GitLab" },
    { value: "github", label: "GitHub" },
    { value: "none", label: "None" },
  ];
}
export const providerValue = (tools: GitTools | undefined) => tools?.setting ?? "auto";

export const rowId = (sha: string) => `pv-gl-${sha}`;

/** A row's accessible name: "Merge pull request #7, Alice Example, 4 January, merge commit, tag v1.0". */
export function rowName(c: GitCommit, merge: boolean): string {
  const pills = refPills(c.refs);
  const d = new Date(c.authorDate);
  const date = Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" });
  return [c.subject || "(no subject)", c.author, date, merge ? "merge commit" : "", ...pills.map((p) => (p.kind === "tag" ? `tag ${p.name}` : p.kind === "remote" ? `remote branch ${p.name}` : p.kind === "head" ? (p.detached ? "HEAD" : `branch ${p.name}, checked out`) : `branch ${p.name}`))].filter(Boolean).join(", ");
}

export const laneColor = (c: number) => `var(--chakra-colors-graph-${(c % GRAPH_COLORS) + 1})`;

export const pillLabel = (p: RefPill) => (p.kind === "head" && p.detached ? "HEAD" : (p.kind === "head" || p.kind === "local") && p.remote ? `${p.name} ⇄ ${p.remote}` : p.name);

/** The Branch filter's options: All, HEAD, favourites, local and remote branches by prefix, tags. */
export function branchFilterOptions(refs: GitRefs | undefined, favourites: readonly string[]): SelectOption[] {
  if (!refs) return [];
  const byRef = new Map([...refs.local, ...refs.remote].map((b) => [b.ref, b]));
  const favs: SelectOption[] = favourites.flatMap((r) => (byRef.get(r) ? [{ value: `fav:${r}`, label: byRef.get(r)!.name, group: "Favourites" }] : []));
  return [
    { value: "", label: "All branches" },
    { value: "HEAD", label: refs.head?.branch ? `HEAD (${refs.head.branch})` : "HEAD" },
    ...favs,
    ...branchOptions([...refs.local, ...refs.remote], (name) => byRef.get(refs.local.find((b) => b.name === name)?.ref ?? `refs/remotes/${name}`)?.ref ?? name),
    ...refs.tags.map((t) => ({ value: `refs/tags/${t.name}`, label: t.name, group: "Tags" })),
  ];
}

/** A project-relative path (".." segments resolved), or why not: outside the repository. */
export function checkPath(text: string, dir: string | undefined, root: string | undefined): { path?: string; error?: string } {
  const t = text.trim();
  if (!t) return {};
  if ([...t].some((ch) => ch.charCodeAt(0) < 0x20)) return { error: "Not a valid path" };
  const base = (dir ?? "").replace(/\/$/, "");
  const abs = t.startsWith("/") ? t : `${base}/${t}`;
  const parts: string[] = [];
  for (const p of abs.split("/")) {
    if (!p || p === ".") continue;
    if (p === "..") parts.pop();
    else parts.push(p);
  }
  const full = `/${parts.join("/")}`;
  const top = (root ?? base).replace(/\/$/, "");
  if (full !== top && !full.startsWith(`${top}/`)) return { error: "Outside the repository" };
  if (full === base) return {};
  const rel = full.startsWith(`${base}/`) ? full.slice(base.length + 1) : relativeTo(base, full);
  return { path: rel };
}
function relativeTo(from: string, to: string): string {
  const a = from.split("/").filter(Boolean);
  const b = to.split("/").filter(Boolean);
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return [...a.slice(i).map(() => ".."), ...b.slice(i)].join("/");
}


const mod = isMac ? "⌘" : "Ctrl+";

/** The Git panel's keys (design §6), for the status bar's keys popover while focus is in the panel (D10). */
export const GIT_LOG_KEYS: { keys: string[]; does: string }[] = [
  { keys: [`${mod}F`, "/"], does: "Go to hash / branch / tag" },
  { keys: ["↑", "↓"], does: "Move the selection (the details follow)" },
  { keys: ["PageUp", "PageDown", "Home", "End"], does: "A page / the first or last loaded row" },
  { keys: ["⇧ + a move"], does: "Extend the range" },
  { keys: [`${mod}click`, `${mod}Space`], does: "Toggle a row" },
  { keys: ["←", "→"], does: "First child / first parent" },
  { keys: ["Enter"], does: "Focus the Commit pane (Uncommitted changes: All changes)" },
  { keys: [`${mod}C`], does: "Copy the full hash(es)" },
  { keys: ["⇧F10"], does: "The focused row's menu" },
  { keys: ["Space"], does: "Branches: filter the log to the branch" },
  { keys: ["Esc"], does: "Leave a field, else restore Maximize" },
];

/** Under this panel width the Commit pane can't sit beside the log (D3). */
export const SIDE_MIN_W = 900;
/** The stacked layout needs this much height: the log (filters, header, a few rows) over a 140 px Commit pane. */
export const STACK_MIN_H = 420;
/** Under this height the filters fold into "Filters ▾" (their wrapped rows would take the log's room). */
export const SHORT_H = 320;

/**
 * The panes' layout by the panel body's size (design D3, test report M2):
 * - `side`: 900 px wide or more, the Commit pane beside the log;
 * - `stacked`: narrower and at least 420 px tall, the Commit pane below the log;
 * - `folded`: narrower and shorter (the docked panel at its default size): the Commit pane folds to
 *   its strip at the right (for the session, not written down), opened beside the log from there.
 * `short`: the filters fold into their popover so the log keeps its rows.
 */
export function paneLayout(width: number, height: number): { layout: "side" | "stacked" | "folded"; short: boolean } {
  const layout = width >= SIDE_MIN_W ? "side" : height >= STACK_MIN_H ? "stacked" : "folded";
  return { layout, short: height < SHORT_H };
}

// ── widths: robust whatever the font (round 2, Bart's docked panel) ────────────────────────────────

/** The log keeps at least this much width beside the panes (the subject column's least + author, date, hash). */
export const LOG_MIN_W = 440;
export const BRANCHES_MIN_W = 168;
export const COMMIT_MIN_W = 280;
export const BRANCHES_DEFAULT_W = 240;
export const COMMIT_DEFAULT_W = 380;

export interface PaneWidths {
  /** The widths to draw (each pane's own width, given way so the log keeps LOG_MIN_W). */
  branches: number;
  commit: number;
  /** How far each pane's sash may go now (the other pane and the log's least kept). */
  branchesMax: number;
  commitMax: number;
}

/**
 * The Branches and Commit panes' widths in a body `body` px wide. Each pane's saved width is its
 * own, but the two together never take the log's least width (`LOG_MIN_W`): the panes are clamped
 * against each other, the Commit pane giving way first, then the Branches pane, each down to its
 * least. Before this, each pane was clamped to a share of the body on its own (40 % + 50 %), so two
 * widened panes plus the log's fixed least width overflowed the panel (Bart, 2026-12-16).
 * A pane that is folded to its strip counts `strip`; a Commit pane under the log (`beside` false)
 * takes no width.
 */
export function fitPanes(body: number, branches: { open: boolean; width: number }, commit: { open: boolean; width: number; beside: boolean }, strip = 40): PaneWidths {
  const clampTo = (w: number, min: number, max: number) => Math.round(Math.max(min, Math.min(w, max)));
  const room = Math.max(0, body - LOG_MIN_W - (branches.open ? 0 : strip) - (commit.beside && !commit.open ? strip : 0));
  let b = branches.open ? clampTo(branches.width, BRANCHES_MIN_W, Math.max(BRANCHES_MIN_W, body * 0.4)) : 0;
  let c = commit.beside && commit.open ? clampTo(commit.width, COMMIT_MIN_W, Math.max(COMMIT_MIN_W, body * 0.5)) : 0;
  // too wide together: the Commit pane gives way first, then the Branches pane (each to its least)
  if (b + c > room && c) c = Math.max(COMMIT_MIN_W, room - b);
  if (b + c > room && b) b = Math.max(BRANCHES_MIN_W, room - c);
  return {
    branches: b || clampTo(branches.width, BRANCHES_MIN_W, Math.max(BRANCHES_MIN_W, room)),
    commit: c || clampTo(commit.width, COMMIT_MIN_W, Math.max(COMMIT_MIN_W, room)),
    branchesMax: Math.max(BRANCHES_MIN_W, Math.min(Math.round(body * 0.4), room - c)),
    commitMax: Math.max(COMMIT_MIN_W, Math.min(Math.round(body * 0.5), room - b)),
  };
}

/** The subject column's least width for its text, after the graph (and before chips give way). */
export const SUBJECT_MIN_TEXT = 140;
export const AUTHOR_MIN_W = 72;

/** The columns that can be hidden (a right-click on their names). */
export type LogColumn = "author" | "date" | "hash";
export const LOG_COLUMNS: readonly { key: LogColumn; label: string }[] = [
  { key: "author", label: "Author" },
  { key: "date", label: "Date" },
  { key: "hash", label: "Hash" },
];
export interface LogColumns {
  /** A column left out has no width (it isn't drawn, header or rows). */
  author?: number;
  date?: number;
  hash?: number;
  /** What the subject column gets (graph included). */
  subject: number;
}

/**
 * The log's columns for a grid `width` px wide (its client width: the scrollbar not counted), the
 * graph `graphW` wide and the user's column widths. Header and rows are drawn from this one answer,
 * so their boxes line up whatever the font. The subject keeps `graphW + SUBJECT_MIN_TEXT`: the
 * author column narrows first (to AUTHOR_MIN_W), then author, hash and date leave in that order.
 * Before this the header's subject had a 200 px floor the rows didn't (they could shrink to 0 and
 * slid left under the next header), and author / hash hid by the whole panel's width, not the log's.
 */
export function logColumns(width: number, graphW: number, cols: { author: number; date: number }, hashW: number, hide: readonly LogColumn[] = []): LogColumns {
  const need = graphW + SUBJECT_MIN_TEXT + 8;
  let author = hide.includes("author") ? undefined : cols.author;
  let date = hide.includes("date") ? undefined : cols.date;
  let hash = hide.includes("hash") ? undefined : hashW;
  const used = () => (author ?? 0) + (date ?? 0) + (hash ?? 0);
  if (used() + need > width && author !== undefined) author = Math.max(AUTHOR_MIN_W, width - need - (date ?? 0) - (hash ?? 0));
  if (used() + need > width) author = undefined;
  if (used() + need > width) hash = undefined;
  if (used() + need > width) date = undefined;
  return { ...(author !== undefined ? { author } : {}), ...(date !== undefined ? { date } : {}), ...(hash !== undefined ? { hash } : {}), subject: Math.max(0, width - used()) };
}

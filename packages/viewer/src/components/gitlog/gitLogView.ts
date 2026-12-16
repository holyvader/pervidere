import type { SelectOption } from "@rae/design-system";
import type { GitCommit, GitRefs, GitRequestList, GitTools } from "@rae/schema";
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

const PROVIDER = { github: { host: "GitHub", tool: "gh" as const, what: "pull requests" }, gitlab: { host: "GitLab", tool: "glab" as const, what: "merge requests" } };

/** The host chip's text and tooltip (design §3), or none without a GitHub / GitLab remote. */
export function hostChip(refs: GitRefs | undefined, tools: GitTools | undefined, requests: GitRequestList | undefined): { label: string; tip: string; ok: boolean } | undefined {
  const provider = refs?.repo?.remote?.provider;
  if (!provider || !tools) return undefined;
  const p = PROVIDER[provider];
  const t = tools[p.tool];
  const host = tools.host ?? (provider === "github" ? "github.com" : "gitlab.com");
  if (!t.installed) return { label: "git only", tip: `${p.tool} isn't installed: ${p.what} are matched from git's refs, without titles.`, ok: false };
  if (!t.authed) return { label: "git only", tip: t.error ?? `${p.tool} isn't logged in to ${host}: run \`${p.tool} auth login --hostname ${host}\`.`, ok: false };
  if (requests?.fallback || (requests?.source === "git" && requests.error)) return { label: "git only", tip: `Couldn't ask ${p.host}: ${requests.fallback ?? requests.error}`, ok: false };
  return { label: `${p.host} · ${p.tool}`, tip: `${p.what[0]!.toUpperCase()}${p.what.slice(1)} from the ${p.host} CLI`, ok: true };
}

export const rowId = (sha: string) => `rae-gl-${sha}`;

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

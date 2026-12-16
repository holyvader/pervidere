import type { GitCommit, GitRefs, GitRequestList, GitTools } from "@rae/schema";
import { GRAPH_COLORS } from "../../lib/gitGraph.ts";
import { refPills, type RefPill } from "../../lib/gitLogModel.ts";
import { isAway, useWorkspace } from "../../lib/workspace.ts";
import { useExplorer } from "../../store.ts";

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

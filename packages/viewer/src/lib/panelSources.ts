import type { GitRefs, HostRequestRows } from "@pervidere/schema";
import { type Panel, type PanelWhere, panelSourcesOf, pushedWhere } from "@pervidere/schema/panels";
import { useMemo } from "react";
import { create } from "zustand";
import { fetchGitRefs } from "./api.ts";
import { refreshGitStatus, useGitStatus } from "./gitStatus.ts";
import { sourceOf } from "./panelCatalogue.ts";
import { branchRows, changeRows, type LiveRow, pluginRows, requestRows, scriptRows, testRows } from "./panelRows.ts";
import { askSource } from "./pluginSources.ts";
import { useScripts } from "./scripts.ts";
import { useTests } from "./tests.ts";

/*
 * Where a custom panel's rows come from: what the app already reads for its own views. Merge requests and
 * branches are asked of the server (the same routes as the Git workspace), read again when a panel comes on
 * screen and they are older than STALE_MS, and with Refresh. Changed files, tests and scripts are the stores
 * the Changes view, Tests and Scripts keep, so a panel moves with them. Nothing here is a panel's own
 * request: a recipe names a source, never an address.
 *
 * A plugin's source (`plugin:<plugin>/<source>`, API v5) is asked of the running plugin, once per
 * different set of "this field equals" tests a block has, so a tracker can search for a status instead of
 * the app hoping it is among the newest rows. What comes back is checked in lib/pluginSources.ts.
 */

export const STALE_MS = 60_000;
/** While a panel is shown, its asked sources are read again this often. */
export const AUTO_MS = 2 * 60_000;

interface Got {
  rows: LiveRow[];
  /** Why there are none, in the server's or the tool's words. */
  note?: string;
  at: number;
  loading: boolean;
}
interface DataState {
  dir?: string;
  got: Record<string, Got>;
}
export const usePanelData = create<DataState>(() => ({ got: {} }));

const ASKED: Record<string, (dir: string) => Promise<{ rows: LiveRow[]; note?: string }>> = {
  "git.requests": async (dir) => {
    const res = await fetch(`/api/git/mrs?${new URLSearchParams({ path: dir })}`, { cache: "no-store" });
    const body = (await res.json().catch(() => ({}))) as Partial<HostRequestRows> & { error?: string };
    if (!res.ok || !Array.isArray(body.requests)) return { rows: [], note: body.error ?? `The app's server answered ${res.status}. Try Refresh.` };
    const note = body.unavailable ?? body.error;
    return { rows: requestRows({ requests: body.requests, me: body.me }), ...(note ? { note } : {}) };
  },
  "git.branches": async (dir) => {
    const refs: GitRefs = await fetchGitRefs(dir);
    return { rows: branchRows(refs), ...(refs.error ? { note: refs.error } : {}) };
  },
};
export const isAsked = (source: string) => source in ASKED || !!sourceOf(source)?.plugin;

/** Where a block's rows are kept: the source, and for a plugin's source also what it was asked to equal. */
export function gotKey(source: string, where?: PanelWhere): string {
  const s = sourceOf(source);
  if (!s?.plugin) return source;
  const pushed = pushedWhere(where);
  const own = Object.keys(pushed).filter((id) => s.fields.some((f) => f.id === id)).sort();
  return own.length ? `${source}?${JSON.stringify(own.map((id) => [id, pushed[id]]))}` : source;
}
/** Every different read a panel needs: one per app source, one per plugin source and what it must equal. */
export function panelReads(panel: Panel): { source: string; where?: PanelWhere; key: string }[] {
  const out = new Map<string, { source: string; where?: PanelWhere; key: string }>();
  for (const b of panel.blocks) for (const q of b.type === "heading" || b.type === "switches" || b.type === "buttons" ? [] : b.type === "count" ? b.items : [b]) out.set(gotKey(q.source, q.where), { source: q.source, ...(q.where ? { where: q.where } : {}), key: gotKey(q.source, q.where) });
  return [...out.values()];
}

const seq: Record<string, number> = {};
/** Reads an asked source for `dir` (another folder starts over). `force`: even when fresh. */
export async function loadSource(source: string, dir: string | undefined, force = false, where?: PanelWhere): Promise<void> {
  const from = sourceOf(source);
  const plugin = from?.plugin;
  const key = gotKey(source, where);
  // a plugin's rows don't come from the project's folder: they are read with no project open too
  const ask = plugin ? async () => ({ ...(await askSource(plugin.id, plugin.source, { where: pushedWhere(where) })) }) : ASKED[source];
  if (!ask || (!dir && !plugin)) return;
  if (usePanelData.getState().dir !== dir) usePanelData.setState({ dir, got: {} });
  const was = usePanelData.getState().got[key];
  if (was && (was.loading || (!force && Date.now() - was.at < STALE_MS))) return;
  const mine = (seq[key] = (seq[key] ?? 0) + 1);
  const put = (g: Got) => usePanelData.setState((s) => (s.dir === dir && seq[key] === mine ? { got: { ...s.got, [key]: g } } : s));
  put({ rows: was?.rows ?? [], ...(was?.note ? { note: was.note } : {}), at: was?.at ?? 0, loading: true });
  try {
    const got = await ask(dir ?? "");
    put({ rows: plugin ? pluginRows(from, got.rows) : (got.rows as LiveRow[]), ...(got.note ? { note: got.note } : {}), at: Date.now(), loading: false });
  } catch (e) {
    put({ rows: [], note: `${(e as Error).message || "The app's server can't be reached"}. Try Refresh.`, at: Date.now(), loading: false });
  }
}

/** Reads what a panel shows: the asked sources (again when `force`), and the working tree's changes when it lists them. */
export function loadPanelData(panel: Panel, dir: string | undefined, force = false) {
  const sources = panelSourcesOf(panel);
  for (const r of panelReads(panel)) void loadSource(r.source, dir, force, r.where);
  if (force && sources.includes("git.changes")) void refreshGitStatus();
}

/** A source's rows now. Every store is read whatever the source, so the hooks stay the same from one render to the next. */
export function useSourceRows(source: string, where?: PanelWhere): { rows: LiveRow[]; note?: string; loading: boolean } {
  const got = usePanelData((s) => s.got[gotKey(source, where)]);
  const status = useGitStatus((s) => s.status);
  const statusDir = useGitStatus((s) => s.dir);
  const statusError = useGitStatus((s) => s.error);
  const results = useTests((s) => s.results);
  const scripts = useScripts((s) => s.info?.scripts);
  const runs = useScripts((s) => s.runs);
  return useMemo(() => {
    if (source === "git.changes") return { rows: changeRows(status?.files ?? []), loading: false, ...(statusError ? { note: statusError } : !statusDir ? { note: "Changed files show while your project's own folder is open, not a comparison." } : {}) };
    if (source === "tests.results") return { rows: testRows(results), loading: false };
    if (source === "scripts") return { rows: scriptRows(scripts, runs), loading: false };
    return { rows: got?.rows ?? [], loading: !got || (got.loading && !got.at), ...(got?.note ? { note: got.note } : {}) };
  }, [source, got, status, statusDir, statusError, results, scripts, runs]);
}

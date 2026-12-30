import type { GitRefs, HostRequestRows } from "@pervidere/schema";
import { type Panel, panelSourcesOf } from "@pervidere/schema/panels";
import { useMemo } from "react";
import { create } from "zustand";
import { fetchGitRefs } from "./api.ts";
import { refreshGitStatus, useGitStatus } from "./gitStatus.ts";
import { branchRows, changeRows, type LiveRow, requestRows, scriptRows, testRows } from "./panelRows.ts";
import { useScripts } from "./scripts.ts";
import { useTests } from "./tests.ts";

/*
 * Where a custom panel's rows come from: what the app already reads for its own views. Merge requests and
 * branches are asked of the server (the same routes as the Git workspace), read again when a panel comes on
 * screen and they are older than STALE_MS, and with Refresh. Changed files, tests and scripts are the stores
 * the Changes view, Tests and Scripts keep, so a panel moves with them. Nothing here is a panel's own
 * request: a recipe names a source, never an address.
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
export const isAsked = (source: string) => source in ASKED;

const seq: Record<string, number> = {};
/** Reads an asked source for `dir` (another folder starts over). `force`: even when fresh. */
export async function loadSource(source: string, dir: string | undefined, force = false): Promise<void> {
  const ask = ASKED[source];
  if (!ask || !dir) return;
  if (usePanelData.getState().dir !== dir) usePanelData.setState({ dir, got: {} });
  const was = usePanelData.getState().got[source];
  if (was && (was.loading || (!force && Date.now() - was.at < STALE_MS))) return;
  const mine = (seq[source] = (seq[source] ?? 0) + 1);
  const put = (g: Got) => usePanelData.setState((s) => (s.dir === dir && seq[source] === mine ? { got: { ...s.got, [source]: g } } : s));
  put({ rows: was?.rows ?? [], ...(was?.note ? { note: was.note } : {}), at: was?.at ?? 0, loading: true });
  try {
    put({ ...(await ask(dir)), at: Date.now(), loading: false });
  } catch (e) {
    put({ rows: [], note: `${(e as Error).message || "The app's server can't be reached"}. Try Refresh.`, at: Date.now(), loading: false });
  }
}

/** Reads what a panel shows: the asked sources (again when `force`), and the working tree's changes when it lists them. */
export function loadPanelData(panel: Panel, dir: string | undefined, force = false) {
  const sources = panelSourcesOf(panel);
  for (const s of sources) void loadSource(s, dir, force);
  if (force && sources.includes("git.changes")) void refreshGitStatus();
}

/** A source's rows now. Every store is read whatever the source, so the hooks stay the same from one render to the next. */
export function useSourceRows(source: string): { rows: LiveRow[]; note?: string; loading: boolean } {
  const got = usePanelData((s) => s.got[source]);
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

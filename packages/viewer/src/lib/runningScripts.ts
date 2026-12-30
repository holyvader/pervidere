import type { RunSummary } from "@pervidere/schema";
import { useEffect } from "react";
import { create } from "zustand";
import { notePackage } from "./projectLabels.ts";
import { portOf, scriptLabel, useScripts } from "./scripts.ts";

/*
 * What runs in every folder, for the Projects panel: one GET of all the running scripts (a closed
 * project's keep running, so not only the open ones'), every 5 s and right after a start or a stop.
 */

export type RunningScript = Pick<RunSummary, "id" | "dir" | "script" | "url"> & { startedAt?: number };

/** `stopping`: asked to stop and not ended yet, by the run's id. */
export const useRunning = create<{ byDir: Record<string, RunningScript[]>; stopping: Record<string, true> }>(() => ({ byDir: {}, stopping: {} }));

/** "dev :3000", or the name alone when it printed no address. */
export const runName = (r: Pick<RunningScript, "script" | "url">) => [scriptLabel(r.script), r.url ? portOf(r.url) : ""].filter(Boolean).join(" ");
/** The label of a folder where something runs: its one script, or how many. */
export const runsLabel = (runs: readonly RunningScript[]) => (runs.length === 1 ? runName(runs[0]!) : `${runs.length} scripts`);

/** How long it has run: "12 min". */
export function ranFor(r: Pick<RunningScript, "startedAt">, now = Date.now()): string {
  if (!r.startedAt) return "";
  const m = Math.max(0, Math.floor((now - r.startedAt) / 60_000));
  return m < 1 ? "just started" : m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}`;
}

const signature = (byDir: Record<string, RunningScript[]>) => JSON.stringify(byDir);

/** The running ones by folder, in the order they were started. */
export function byFolder(runs: readonly (RunningScript & { status: string })[]): Record<string, RunningScript[]> {
  const out: Record<string, RunningScript[]> = {};
  for (const { id, dir, script, url, startedAt, status } of [...runs].reverse()) if (status === "running") (out[dir] ??= []).push({ id, dir, script, url, ...(startedAt ? { startedAt } : {}) });
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => a.localeCompare(b)));
}

let asked = 0;
/** Reads what runs now. An answer older than the last question is dropped. */
export async function readRunning(): Promise<void> {
  const mine = ++asked;
  const data = await fetch("/api/scripts/running").then((r) => (r.ok ? (r.json() as Promise<{ runs?: RunSummary[] }>) : undefined)).catch(() => undefined);
  if (!data?.runs || mine !== asked) return;
  const byDir = byFolder(data.runs);
  const ids = new Set(Object.values(byDir).flatMap((rs) => rs.map((r) => r.id)));
  useRunning.setState((s) => {
    const stopping = Object.fromEntries(Object.keys(s.stopping).filter((id) => ids.has(id)).map((id) => [id, true as const]));
    return { ...(signature(byDir) === signature(s.byDir) ? {} : { byDir }), ...(Object.keys(stopping).length === Object.keys(s.stopping).length ? {} : { stopping }) };
  });
}

/** Stops these runs, whatever folder they are in, and reads again until they ended (a server may take its time). */
export async function stopRuns(runs: readonly RunningScript[]): Promise<void> {
  const ids = runs.map((r) => r.id);
  useRunning.setState((s) => ({ stopping: { ...s.stopping, ...Object.fromEntries(ids.map((id) => [id, true as const])) } }));
  await Promise.all(ids.map((id) => fetch("/api/scripts/stop", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id }) }).catch(() => undefined)));
  for (let i = 0; i < 20; i++) {
    await readRunning();
    if (!ids.some((id) => useRunning.getState().stopping[id])) return;
    await new Promise((r) => setTimeout(r, 300));
  }
  // still there: it can be asked again
  useRunning.setState((s) => ({ stopping: Object.fromEntries(Object.entries(s.stopping).filter(([id]) => !ids.includes(id))) }));
}

const POLL_MS = 5000;
/** Keeps `useRunning` up to date while shown, and the open projects' package.json names (A7: one GET per open project). */
export function useRunningScripts(order: readonly string[]): Record<string, RunningScript[]> {
  const byDir = useRunning((s) => s.byDir);
  // a script of the project on screen started, ended or printed its address: at once
  const here = useScripts((s) => Object.values(s.runs).filter((r) => r.summary.status === "running").map((r) => `${r.summary.id} ${r.summary.url ?? ""}`).join("\n"));
  useEffect(() => void readRunning(), [here]);
  useEffect(() => {
    const t = setInterval(() => void readRunning(), POLL_MS);
    return () => clearInterval(t);
  }, []);
  const key = order.join("\n");
  useEffect(() => {
    if (!order.length) return;
    let stop = false;
    const poll = () =>
      Promise.all(
        order.map(async (root) => {
          const r = await fetch(`/api/scripts?path=${encodeURIComponent(root)}`).then((x) => x.json() as Promise<{ name?: string; version?: string; error?: string }>).catch(() => undefined);
          if (r && !stop) notePackage(root, r);
        }),
      );
    void poll();
    const t = setInterval(() => void poll(), POLL_MS);
    return () => {
      stop = true;
      clearInterval(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return byDir;
}

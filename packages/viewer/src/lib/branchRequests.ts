import type { HostRequestRow, HostRequestRows } from "@pervidere/schema";
import { useEffect } from "react";
import { create } from "zustand";

/*
 * The pull / merge request of a branch (Bart, 2026-12-23: "just number and link behind it"): the chip
 * in the top bar and the number at the right edge of a Projects row. One list per repository, keyed
 * by its remote's URL (every worktree of it shares the list), from GET /api/git/branch-requests
 * through gh / glab. No login, no remote or a failed call: no number, never an error on screen.
 */

/** Read again when older than this, while something shows it. */
const FRESH_MS = 2 * 60_000;
/** Without a usable gh / glab, asked again only this often. */
const NONE_MS = 10 * 60_000;

interface Entry {
  dir: string;
  requests: HostRequestRow[];
  at: number;
  failed?: boolean;
}
export const useBranchRequests = create<{ byRemote: Record<string, Entry> }>(() => ({ byRemote: {} }));

/**
 * The request a branch has: its newest open one, else a merged one, but only while the branch is still
 * at the commit that was merged (`head`, short or full): with new commits on it, "merged" would be wrong.
 */
export function requestOf(requests: readonly HostRequestRow[] | undefined, branch: string | undefined, head: string | undefined): HostRequestRow | undefined {
  if (!branch || !requests) return undefined;
  const mine = requests.filter((r) => r.headBranch === branch).sort((a, b) => b.number - a.number);
  return mine.find((r) => r.state === "open") ?? (head ? mine.find((r) => r.state === "merged" && r.sha.startsWith(head)) : undefined);
}

/** "draft" / "merged" beside the number; an open one needs no word. */
export const requestWord = (r: Pick<HostRequestRow, "state" | "draft">) => (r.state === "merged" ? "merged" : r.draft ? "draft" : "");

const reading = new Set<string>();
let queue: Promise<void> = Promise.resolve();

async function readOne(remote: string, dir: string) {
  let entry: Entry;
  const had = useBranchRequests.getState().byRemote[remote];
  try {
    const res = await fetch(`/api/git/branch-requests?${new URLSearchParams({ path: dir })}`, { cache: "no-store" });
    const body = (await res.json()) as HostRequestRows;
    if (!res.ok || !Array.isArray(body.requests)) throw new Error("no list");
    // what was read stays when the host can't be reached for a moment; a logout clears it
    entry = { dir, requests: body.error ? (had?.requests ?? []) : body.requests, at: Date.now(), ...(body.error || body.unavailable ? { failed: true } : {}) };
  } catch {
    entry = { dir, requests: had?.requests ?? [], at: Date.now(), failed: true };
  }
  useBranchRequests.setState((s) => ({ byRemote: { ...s.byRemote, [remote]: entry } }));
}

/** Reads a repository's list when it's older than `maxAge`; one repository at a time, so many projects don't start many CLIs at once. */
export function loadBranchRequests(remote: string, dir: string, maxAge?: number): void {
  const had = useBranchRequests.getState().byRemote[remote];
  const age = maxAge ?? (had?.failed ? NONE_MS : FRESH_MS);
  if (reading.has(remote) || (had && Date.now() - had.at < age)) return;
  reading.add(remote);
  queue = queue.then(() => readOne(remote, dir)).finally(() => reading.delete(remote));
}

/** Read again (the Projects panel's button): every list there is. */
export function rereadBranchRequests(): void {
  for (const [remote, e] of Object.entries(useBranchRequests.getState().byRemote)) loadBranchRequests(remote, e.dir, 0);
}

/** Keeps these repositories' lists fresh while the caller is on screen. */
export function useBranchRequestsOf(repos: readonly { remote: string; dir: string }[]): void {
  const key = repos.map((r) => `${r.remote}\n${r.dir}`).join("\n\n");
  useEffect(() => {
    if (!key) return;
    const list = key.split("\n\n").map((x) => x.split("\n") as [string, string]);
    const load = () => document.visibilityState === "visible" && list.forEach(([remote, dir]) => loadBranchRequests(remote, dir));
    load();
    const t = setInterval(load, 30_000);
    window.addEventListener("focus", load);
    return () => {
      clearInterval(t);
      window.removeEventListener("focus", load);
    };
  }, [key]);
}

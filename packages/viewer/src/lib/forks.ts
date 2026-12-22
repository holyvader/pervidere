import type { ForkLane, ForkRecord } from "@pervidere/schema";
import { create } from "zustand";

/*
 * Parallel writers' copies (scanner/src/forks.ts): the three calls the loop runner and the parallel
 * block make, the server's open forks per project (the block's finish card reads them, so a stop, a
 * broken step and a reload all end the same way), and the words of a writer's merge (pure: tested).
 */

export type { ForkLane, ForkRecord };
export type ForkAction = "merge" | "keep" | "discard";

/** A fork call the server refused: its status and text (a 409 shows in the card as it is). */
export class ForkError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly conflicts?: string[],
  ) {
    super(message);
  }
}

async function call<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, body === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = (await res.json().catch(() => ({}))) as { error?: string; conflicts?: string[] };
  if (!res.ok) throw new ForkError(data.error ?? `${path} failed (${res.status})`, res.status, data.conflicts);
  return data as T;
}

export const createFork = (body: { path: string; thread?: string; group: string; loop?: string; handoff?: string; lanes: { lane: string; label?: string; carry?: "all" | "handoff"; writes?: string }[] }) => call<ForkRecord & { skipped: number }>("/api/threads/fork", body);
export async function finishFork(path: string, id: string, action: ForkAction): Promise<{ ok: true; fork: ForkRecord; note?: string }> {
  const r = await call<{ ok: true; fork: ForkRecord; note?: string }>("/api/threads/fork/finish", { path, id, action });
  useForks.getState().put(path, r.fork);
  return r;
}
export const listForks = (path: string) => call<{ forks: ForkRecord[] }>(`/api/threads/forks?path=${encodeURIComponent(path)}`);

interface ForksStore {
  /** By project root: the server's forks (open, and recently closed). */
  byRoot: Record<string, ForkRecord[]>;
  load: (root: string) => Promise<void>;
  put: (root: string, f: ForkRecord) => void;
}
export const useForks = create<ForksStore>((set) => ({
  byRoot: {},
  load: async (root) => {
    try {
      const { forks } = await listForks(root);
      set((s) => ({ byRoot: { ...s.byRoot, [root]: forks } }));
    } catch {
      /* no server answer: the cards wait for the next load */
    }
  },
  put: (root, f) => set((s) => ({ byRoot: { ...s.byRoot, [root]: [...(s.byRoot[root] ?? []).filter((x) => x.id !== f.id), f] } })),
}));
/** Whether the server still holds that fork open (the finish card shows). */
export const forkOpen = (s: ForksStore, root: string, id: string | undefined) => !!id && (s.byRoot[root] ?? []).some((f) => f.id === id && f.state === "open");

/** A writer's merge word and its colour token (design §1.4, D7): a word, never colour alone. */
export function mergeWord(l: Pick<ForkLane, "outcome" | "files" | "conflicts">): { word: string; color: string } | undefined {
  const n = (k: number) => `${k} ${k === 1 ? "file" : "files"}`;
  switch (l.outcome) {
    case "merged":
      return { word: `merged ${n(l.files?.length ?? 0)}`, color: "diff.added.fg" };
    case "unchanged":
      return { word: "no changes", color: "fg.muted" };
    case "conflict":
      return { word: `Conflict in ${n(l.conflicts?.length ?? 0)}`, color: "diff.changed.fg" };
    case "kept":
      return { word: "kept on its branch", color: "fg.muted" };
    case "discarded":
      return { word: "discarded", color: "fg.subtle" };
    case "lost":
      return { word: "its copy is gone", color: "diff.removed.fg" };
    default:
      return undefined;
  }
}

/** The closing divider's merge clause (D9): `merged`, `no changes`, or `k of n not merged`. */
export function mergeClause(lanes: Pick<ForkLane, "outcome">[]): string {
  const not = lanes.filter((l) => l.outcome === "conflict" || l.outcome === "kept" || l.outcome === "lost").length;
  if (not) return `${not} of ${lanes.length} not merged`;
  return lanes.some((l) => l.outcome === "merged") ? "merged" : "no changes";
}

/** The finish card's discard question (§4). */
export function discardText(lanes: Pick<ForkLane, "label" | "lane" | "branch">[]): { title: string; body: string } {
  const names = lanes.map((l) => l.branch);
  const list = names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
  return {
    title: lanes.length === 1 ? `Discard the changes of ${lanes[0]!.label ?? lanes[0]!.lane}?` : `Discard the changes of ${lanes.length} steps?`,
    body: `${lanes.length === 1 ? "Its copy is removed and the branch" : "Their copies are removed and the branches"} ${list} ${lanes.length === 1 ? "is" : "are"} deleted, including any commits on ${lanes.length === 1 ? "it" : "them"}. The files ${lanes.length === 1 ? "it" : "they"} changed are lost.`,
  };
}

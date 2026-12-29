import type { AgentEvent, Snapshot } from "@pervidere/schema";
import { changeOf } from "./diff.ts";
import { nodesOf } from "../graph/perProject.ts";

/*
 * Follow Claude: what every view shows of Claude's edits as they land (pure parts, unit-tested in
 * test/followClaude.test.ts). The calm budget (design §3): one tick per applied refresh, at most one
 * per TICK_MS (faster ones merge); a burst (many files or nodes) only recolours; user input pauses a
 * view's automatic moves for INPUT_PAUSE_MS.
 */

/** Tools whose `summary` is the file they write. */
export const EDIT_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);
/** How long a refresh's elements stay `fresh` (tints, flashes). */
export const FRESH_MS = 2500;
/** At most one tick per this long. */
export const TICK_MS = 1000;
/** A view the user just touched keeps still this long. */
export const INPUT_PAUSE_MS = 3000;
/** The Code view waits this long on a file before following it. */
export const CODE_DWELL_MS = 1500;
/** The diagram glides at most this often. */
export const GLIDE_MS = 4000;
/** The pill's text stays at least this long. */
export const PILL_DWELL_MS = 800;
/** Most instances flashed in the live preview, rows tinted in the render tree. */
export const PREVIEW_MAX = 8;
export const TREE_MAX = 12;

/** A path as the snapshot names files: project-relative with `/`, or undefined when it isn't one (outside the project). */
export function projectPath(p: string | undefined): string | undefined {
  if (!p) return undefined;
  const s = p.replace(/\\/g, "/").replace(/^\.\//, "");
  if (s.startsWith("/") || /^[A-Za-z]:\//.test(s) || s.split("/").includes("..")) return undefined;
  return s;
}

/**
 * The file Claude is editing: the last file edited this turn. An edit tool's call sets it (its result
 * keeps it), an edit of another file replaces it, any other tool call clears it, and so does the turn's end.
 */
export function nextActiveFile(prev: string | undefined, e: AgentEvent): string | undefined {
  switch (e.type) {
    case "tool":
      return EDIT_TOOLS.has(e.name) ? projectPath(e.summary) : undefined;
    case "result":
    case "cancelled":
    case "error":
    case "done":
      return undefined;
    default:
      return prev;
  }
}

/** A tick with this much in it only recolours (no tints, flashes or scrolling). */
export const isBurst = (files: number, ids: number) => files > 5 || ids > 12;

/** The node ids in the files a refresh named. */
export function freshIds(snapshot: Snapshot, files: Iterable<string>): string[] {
  const set = new Set(files);
  if (!set.size) return [];
  return nodesOf(snapshot.nodes)
    .filter((n) => n.kind !== "external" && set.has(n.filePath))
    .map((n) => n.id);
}

/**
 * The live preview's instances to flash after a tick: on screen (`matched`: instance → node), their
 * node fresh and added or changed in Claude's diff; at most `max`.
 */
export function freshOnScreen(matched: ReadonlyMap<number, string>, fresh: Iterable<string>, snapshot: Snapshot, max = PREVIEW_MAX): number[] {
  const set = new Set(fresh);
  const out: number[] = [];
  for (const [inst, node] of matched) {
    if (!set.has(node)) continue;
    const c = changeOf(snapshot, node);
    if (c !== "added" && c !== "changed") continue;
    out.push(inst);
    if (out.length >= max) break;
  }
  return out;
}

export interface Tick {
  /** Bumped once per tick: views react to it. */
  n: number;
  ids: string[];
  files: string[];
  at: number;
  burst: boolean;
}

/**
 * The next tick from a refresh: within TICK_MS of the last one it merges into it (the union, same
 * `n` — the caller sends it when the window ends); otherwise a new tick.
 */
export function mergeTick(prev: Tick | undefined, ids: string[], files: string[], now: number): { tick: Tick; merged: boolean } {
  if (prev && now - prev.at < TICK_MS) {
    const allIds = [...new Set([...prev.ids, ...ids])];
    const allFiles = [...new Set([...prev.files, ...files])];
    return { tick: { ...prev, ids: allIds, files: allFiles, burst: isBurst(allFiles.length, allIds.length) }, merged: true };
  }
  return { tick: { n: (prev?.n ?? 0) + 1, ids, files, at: now, burst: isBurst(files.length, ids.length) }, merged: false };
}

/** Claude's total cost in a conversation: its turns' costs added up. */
export function totalCost(items: readonly { kind: string; costUsd?: number }[]): number {
  return items.reduce((sum, it) => sum + (it.kind === "end" && typeof it.costUsd === "number" ? it.costUsd : 0), 0);
}

// ── The user has the wheel: their input pauses automatic moves ───────────────────────────────────

let lastInput = 0;
/** When the user last pointed, scrolled or typed in a view (not in the Claude panel). */
export const lastUserInput = () => lastInput;
export const userBusy = (now = Date.now()) => now - lastInput < INPUT_PAUSE_MS;

let lastPanelInput = 0;
/** The user pointed, scrolled or typed in the Claude panel's conversation (its own automatic scrolling pauses: D16). */
export const markPanelInput = (at = Date.now()) => {
  lastPanelInput = at;
};
export const panelBusy = (now = Date.now()) => now - lastPanelInput < INPUT_PAUSE_MS;
/**
 * The conversation (or an open lane's transcript) follows its end (D16): only when it was at the bottom,
 * never while the user's input in the panel is under INPUT_PAUSE_MS old. The next update after the pause
 * catches up.
 */
export function followEnd(el: { scrollTop: number; scrollHeight: number }, atEnd: boolean, now = Date.now()) {
  if (atEnd && !panelBusy(now)) el.scrollTop = el.scrollHeight;
}

if (typeof window !== "undefined") {
  const mark = (e: Event) => {
    const t = e.target as Element | null;
    if (t && typeof t.closest === "function") {
      // the Claude panel and the status bar aren't the views; input in the conversation itself (reading,
      // scrolling, opening a row: not the composer, whose Send should show the message) pauses its scrolling
      if (t.closest('[data-ai-log]')) return markPanelInput();
      if (t.closest('[data-ai-panel], [aria-label="Status bar"]')) return;
    }
    lastInput = Date.now();
  };
  for (const type of ["pointerdown", "wheel", "keydown"]) window.addEventListener(type, mark, { capture: true, passive: true });
}

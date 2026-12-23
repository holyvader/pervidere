import type { ScanState } from "../store.ts";

/*
 * What the status bar says while a project is read (components/ScanStatus.tsx): one short text, one
 * bar, and the steps behind a click. Pure; tested in test/scanProgress.test.ts.
 */

const n = (x: number) => x.toLocaleString("en-US");
const secs = (ms: number) => `${(Math.max(0, ms) / 1000).toFixed(1)}s`;

export interface ScanProgress {
  /** 0–100, the whole read: files fill the first half, types the second. */
  value: number;
  text: string;
}

/**
 * The files fill the bar's first half (parsed vs. found so far: more turn up as imports are followed),
 * the types its second. TypeScript loading the project has no count: the bar waits at the middle and
 * the text has a clock.
 */
export function progressOf(scan: ScanState, now: number): ScanProgress {
  const half = scan.withTypes ? 50 : 100;
  const p = scan.parse;
  const t = scan.types;
  if (scan.phase === "structure") {
    if (scan.stage === "graph") return { value: half, text: "Building the diagram…" };
    if (!p) return { value: 0, text: "Finding files…" };
    return { value: Math.round((p.done / Math.max(1, p.total)) * half), text: `Reading files · ${n(p.done)} / ${n(p.total)}` };
  }
  if (scan.phase === "types") {
    if (!t || t.loading) return { value: half, text: `Loading types… ${t ? secs(now - t.since) : ""}`.trim() };
    return { value: Math.round(half + (t.done / Math.max(1, t.total)) * (100 - half)), text: `Adding types · ${n(t.done)} / ${n(t.total)}` };
  }
  return { value: 100, text: "" };
}

export interface ScanStep {
  name: string;
  state: "done" | "now" | "next";
  value?: string;
}

/** The read's steps, for the popover: what's done, what runs (with its count or clock), what's left. */
export function scanSteps(scan: ScanState, now: number): ScanStep[] {
  const p = scan.parse;
  const t = scan.types;
  const at = scan.phase === "structure" ? (scan.stage === "graph" ? 1 : 0) : !t || t.loading ? 2 : 3;
  const value = [p && (at > 0 ? n(p.total) : `${n(p.done)} / ${n(p.total)}`), undefined, at === 2 && t ? secs(now - t.since) : undefined, at === 3 && t ? `${n(t.done)} / ${n(t.total)}` : undefined];
  const names = ["Reading files", "Building the diagram", ...(scan.withTypes ? ["Loading types", "Adding types"] : [])];
  return names.map((name, i) => ({ name, state: i < at ? "done" : i === at ? "now" : "next", ...(value[i] ? { value: value[i] } : {}) }));
}

export type ScanOutcomeKind = "running" | "failed" | "cancelled" | "untyped";
/**
 * What the bar shows for a read: it runs, or it ended in a way worth a word. Undefined: nothing, the
 * project's own numbers are back. A quiet refresh that was stopped or got no types leaves the copy
 * on screen as it was, so only its failure is told.
 */
export function scanOutcome(scan: ScanState | undefined): ScanOutcomeKind | undefined {
  if (!scan) return undefined;
  if (scan.phase === "structure" || scan.phase === "types") return "running";
  if (scan.phase === "failed") return "failed";
  if (scan.quiet) return undefined;
  if (scan.phase === "cancelled") return "cancelled";
  return scan.typed === false ? "untyped" : undefined;
}

export const scanName = (scan: Pick<ScanState, "path">) => scan.path.split(/[\\/]/).filter(Boolean).pop() ?? scan.path;

/** The read in a few words: the popover's title, and what a screen reader hears (never the counts). */
export function scanTitle(scan: ScanState): string {
  const name = scanName(scan);
  switch (scanOutcome(scan)) {
    case "running":
      return scan.quiet || scan.reason === "outdated" ? `Updating ${name}` : `Opening ${name}`;
    case "failed":
      return `Couldn't read ${name}`;
    case "cancelled":
      return `Stopped reading ${name}`;
    case "untyped":
      return `${name} is ready, without types`;
    default:
      return `${name} is ready`;
  }
}

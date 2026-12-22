import type { Snapshot } from "@pervidere/schema";

/** The project's open tabs (Render tree / Call tree starts, store `treePins`) that still exist in this snapshot. */
export function pinsOf(snapshot: Snapshot | undefined, all: Record<string, string[]>): string[] {
  return snapshot?.rootDir ? (all[snapshot.rootDir] ?? []).filter((id) => snapshot.nodes[id]) : [];
}

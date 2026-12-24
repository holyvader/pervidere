import type { CoverageSnapshotInfo } from "@pervidere/schema/coverage";
import { create } from "zustand";

/*
 * The name of a kept run (F11 AC 7): "Keep as a baseline…" and "Rename…" in the run picker ask here,
 * inside the app (never window.prompt). The server takes 1–40 characters, no control characters.
 */
export const RUN_NAME_MAX = 40;
export const useRenameRun = create<{ run?: CoverageSnapshotInfo }>(() => ({}));
export const askRunName = (run: CoverageSnapshotInfo) => useRenameRun.setState({ run });
export const closeRunName = () => useRenameRun.setState({ run: undefined });

/** What the server will take: trimmed, 1–40 characters, no control characters; undefined when it won't. */
export function runNameOk(name: string): string | undefined {
  const t = name.trim();
  const control = [...t].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127);
  return t && t.length <= RUN_NAME_MAX && !control ? t : undefined;
}

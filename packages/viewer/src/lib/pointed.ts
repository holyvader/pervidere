import type { Snapshot } from "@pervidere/schema";
import { useMemo } from "react";
import { useExplorer } from "../store.ts";
import { type AgentRef, codeRef, refsOf, SELECTION_MAX } from "./agentRefs.ts";
import { fileNodeId, useCodeEditor } from "./codeEditor.ts";

/*
 * What may go with a message without being attached: exactly one thing, the one the chip over the
 * message box offers, and only while it's included (Bart, 2026-12-29: suggested, off by default, and
 * on or off is what's remembered, never the file). The most exact thing pointed at, in order:
 *   1. the lines selected in the code in front;
 *   2. what the details show: picked in the tree, on the diagram, in a render or call tree (all of a
 *      multiple selection);
 *   3. the file open in the editor.
 */

export interface Pointed {
  how: "lines" | "selection" | "file";
  refs: AgentRef[];
  /** More was selected than is sent. */
  cut?: boolean;
}

export interface PointedInput {
  snapshot?: Snapshot;
  selection: readonly string[];
  inspectedId?: string;
  /** The file in front in the editor's focused group. */
  file?: string;
  /** The lines selected in it, while its code is what's worked in. */
  lines?: readonly [number, number];
}

export function pointedAt({ snapshot, selection, inspectedId, file, lines }: PointedInput): Pointed | undefined {
  if (!snapshot) return undefined;
  const as = (how: Pointed["how"], refs: AgentRef[], cut = false): Pointed => ({ how, refs, ...(cut ? { cut } : {}) });
  if (file && lines) return as("lines", [codeRef(file, lines[0], lines[1])]);
  const fileId = file ? fileNodeId(snapshot, file) : undefined;
  // (the details follow the file opened: that's the open file, not a pick)
  if (!inspectedId || inspectedId !== fileId) {
    const refs = refsOf(snapshot, inspectedId ? [inspectedId] : selection);
    if (refs.length) return as("selection", refs.slice(0, SELECTION_MAX), refs.length > SELECTION_MAX);
  }
  if (!file) return undefined;
  return as("file", [{ id: fileId ?? `file:${file}`, kind: "file", label: file.split("/").pop() ?? file, path: file, open: true }]);
}

type Shown = Pick<ReturnType<typeof useExplorer.getState>, "area" | "viewMode">;
/** Lines count while the code itself is worked in (not from the diagram, nor the file's render tree). */
const linesIn = (s: Shown, c: Pick<ReturnType<typeof useCodeEditor.getState>, "active" | "picked">) =>
  s.area === "editor" && s.viewMode === "code" && c.active ? c.picked[c.active] : undefined;

export function pointedNow(): Pointed | undefined {
  const s = useExplorer.getState();
  const c = useCodeEditor.getState();
  return pointedAt({ snapshot: s.snapshot, selection: s.selection, inspectedId: s.inspectedId, file: c.active, lines: linesIn(s, c) });
}

export function usePointed(): Pointed | undefined {
  const snapshot = useExplorer((s) => s.snapshot);
  const selection = useExplorer((s) => s.selection);
  const inspectedId = useExplorer((s) => s.inspectedId);
  const inCode = useExplorer((s) => s.area === "editor" && s.viewMode === "code");
  const file = useCodeEditor((s) => s.active);
  const picked = useCodeEditor((s) => (s.active ? s.picked[s.active] : undefined));
  const lines = inCode ? picked : undefined;
  return useMemo(() => pointedAt({ snapshot, selection, inspectedId, file, lines }), [snapshot, selection, inspectedId, file, lines]);
}

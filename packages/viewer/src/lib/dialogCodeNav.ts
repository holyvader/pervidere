import type { Snapshot } from "@pervidere/schema";
import { useExplorer } from "../store.ts";
import { fetchCodeNav } from "./api.ts";
import { checkerAnswers, elementAtLine, linkedNode } from "./codeEditor.ts";

/** Where a name's declaration is, as a step of the dialog (the element around it, its line); undefined: nowhere to go. */
export async function declarationStep(s: Snapshot, file: string, line: number, col: number, name: string): Promise<{ id: string; line: number } | undefined> {
  const st = useExplorer.getState();
  if (!checkerAnswers(s)) {
    const n = st.index ? linkedNode(s, st.index, file, name) : undefined;
    return n?.filePath && n.loc ? { id: n.id, line: n.loc.line } : undefined;
  }
  const r = await fetchCodeNav("definition", s.rootDir, file, line, col, st.snapshotName).catch(() => undefined);
  const inside = r?.locations.filter((l) => !l.outside) ?? [];
  if (inside.length !== 1) return undefined;
  const l = inside[0]!;
  // at its own declaration: nowhere else to go
  if (l.file === file && l.line === line && l.col <= col && col <= l.endCol) return undefined;
  const id = elementAtLine(s, l.file, l.line);
  return id ? { id, line: l.line } : undefined;
}


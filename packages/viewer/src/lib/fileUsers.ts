import type { Snapshot } from "@pervidere/schema";
import type { GraphIndex } from "../graph/relations.ts";

/** A file that uses another: its path and the names it uses from it (the file itself: an import of it, a stylesheet…). */
export interface FileUser {
  file: string;
  names: string[];
}

/**
 * The other project files that use a file: through any relation to it or to what it declares
 * (imports, renders, calls, types…), by file, most names first. What deleting it would break.
 */
export function usersOfFile(s: Snapshot, index: GraphIndex, moduleId: string): FileUser[] {
  const self = s.nodes[moduleId];
  if (!self) return [];
  const targets = new Set([moduleId, ...Object.values(s.nodes).filter((n) => n.moduleId === moduleId).map((n) => n.id)]);
  const by = new Map<string, Set<string>>();
  for (const t of targets)
    for (const e of index.in.get(t) ?? []) {
      if (e.kind === "declares") continue;
      const from = s.nodes[e.from];
      const fileId = from ? (from.kind === "module" ? from.id : from.moduleId) : undefined;
      const file = fileId ? s.nodes[fileId] : undefined;
      if (!file || file.id === moduleId || file.kind !== "module") continue;
      const names = by.get(file.filePath) ?? new Set<string>();
      if (t !== moduleId) names.add(s.nodes[t]!.name);
      by.set(file.filePath, names);
    }
  return [...by]
    .map(([file, names]) => ({ file, names: [...names].sort() }))
    .sort((a, b) => b.names.length - a.names.length || a.file.localeCompare(b.file));
}

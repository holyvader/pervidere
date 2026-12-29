import type { GraphNode } from "@pervidere/schema";
import { nodesOf } from "./perProject.ts";

const byFile = new WeakMap<Record<string, GraphNode>, Map<string, GraphNode[]>>();

/** A snapshot's elements by the file they are in, sorted out once per snapshot: asked per row and per caret move. */
export function nodesOfFile(nodes: Record<string, GraphNode>, file: string): readonly GraphNode[] {
  let files = byFile.get(nodes);
  if (!files) {
    files = new Map();
    for (const n of nodesOf(nodes)) {
      const list = files.get(n.filePath);
      if (list) list.push(n);
      else files.set(n.filePath, [n]);
    }
    byFile.set(nodes, files);
  }
  return files.get(file) ?? [];
}

import type { GraphNode } from "@pervidere/schema";
import { createElement } from "react";
import { nodeIcon } from "../lib/kinds.tsx";

/** `nodeIcon`'s icon drawn (where a component can't be picked during render). */
export function NodeIcon({ node, ...props }: { node: Pick<GraphNode, "kind" | "filePath"> | undefined; size?: number; strokeWidth?: number }) {
  return createElement(nodeIcon(node), props);
}

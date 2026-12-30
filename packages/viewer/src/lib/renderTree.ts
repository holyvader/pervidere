import type { JsxNode } from "@pervidere/schema";

/** Elements in a render tree (each element and everything under it). */
export function countElements(nodes: readonly JsxNode[]): number {
  return nodes.reduce((n, el) => n + 1 + countElements(el.children), 0);
}

/** The names in a render tree, each once, outside in: what a closed section says is inside. */
export function elementNames(nodes: readonly JsxNode[]): string[] {
  const out = new Set<string>();
  const walk = (list: readonly JsxNode[]) => {
    for (const el of list) {
      out.add(el.tag);
      walk(el.children);
    }
  };
  walk(nodes);
  return [...out];
}

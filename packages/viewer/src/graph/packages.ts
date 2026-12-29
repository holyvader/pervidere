import type { GraphNode } from "@pervidere/schema";
import { isChangedAsset } from "../lib/diff.ts";
import { nodesOf, nodesOfKind, perProject } from "./perProject.ts";

/** Libraries hidden until the user opts in. */
export const DEFAULT_EXCLUDED = ["react", "react-dom", "vue", "svelte", "solid-js"];

/** Package a bare specifier belongs to: `@scope/pkg/x` → `@scope/pkg`, `next/link` → `next`, `node:fs` → `node`. */
export function packageOf(specifier: string): string {
  if (specifier.startsWith("node:")) return "node";
  const parts = specifier.split("/");
  return specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0]!;
}

/** The libraries a snapshot has, looked up once: store selectors ask on every change of the store. */
export const librariesHere = perProject((nodes: Record<string, GraphNode>) => new Set(nodesOfKind({ nodes }, "external").map((n) => packageOf(n.filePath))));

/** How many of the hidden libraries the project has: the others (another framework's) say nothing about it. */
export function hiddenHere(nodes: Record<string, GraphNode> | undefined, excluded: readonly string[]): number {
  if (!nodes || !excluded.length) return 0;
  const here = librariesHere(nodes);
  return excluded.filter((p) => here.has(p)).length;
}

/** How many elements a snapshot has, counted once (for store selectors). */
export function countNodes(nodes: Record<string, GraphNode> | undefined): number {
  return nodes ? nodesOf(nodes).length : 0;
}

export interface LibraryFilter {
  excluded: ReadonlySet<string>;
  /** Hide every 3rd-party package. */
  hideAll: boolean;
  /** Show the project's asset files (CSS, images, JSON); hidden by default (a diff's changed ones always show). */
  showAssets?: boolean;
}

/** A non-code project file: `asset` module nodes (and `asset:` externals in old snapshots). */
export const isAsset = (node: GraphNode | undefined) => !!node && (node.asset === true || node.id.startsWith("asset:"));

/** Whether a node is hidden by the filter: a 3rd-party library the user hid, or an asset while assets are off. */
export function isFiltered(node: GraphNode | undefined, filter: LibraryFilter): boolean {
  if (!node) return false;
  // the assets a diff touched show (and connect) like code does
  if (isAsset(node)) return !filter.showAssets && !isChangedAsset(node);
  if (node.kind !== "external") return false;
  return filter.hideAll || filter.excluded.has(packageOf(node.filePath));
}

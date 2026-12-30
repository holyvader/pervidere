import type { ChangeKind, GitStatus, GitStatusFile, Snapshot } from "@pervidere/schema";

/**
 * The Changes side view's groups (AC1): what git tracks (modified, added, deleted, renamed) and what it
 * doesn't yet. Each row keeps its own letter (M / A / D / R / U).
 */
export const CHANGE_GROUPS: readonly { title: string; of: (f: GitStatusFile) => boolean }[] = [
  { title: "Changes", of: (f) => f.status !== "untracked" },
  { title: "Untracked", of: (f) => f.status === "untracked" },
];

/** A changed file's colour, the same in every tree and list: added green, changed orange, removed red. */
export const FILE_TONE: Record<GitStatusFile["status"], ChangeKind> = { modified: "changed", added: "added", untracked: "added", deleted: "removed", renamed: "changed" };
/** What the working tree is held against, after "changed". */
export const sinceWords = (against: GitStatus["against"]) => (against === "head" ? "since the last commit" : "since the branch started");

/** The files holding a declaration the changed-elements list could name (not json, styles, assets). */
export function filesWithDeclarations(snapshot: Snapshot): Set<string> {
  const out = new Set<string>();
  for (const n of Object.values(snapshot.nodes)) if (n.kind !== "module" && n.loc && n.endLine) out.add(n.filePath);
  return out;
}

/**
 * A changed file's row opens (chevron, aria-expanded, →) only when there can be something under it (AC4):
 * not deleted, it declares something, and once its changed elements are read, at least one.
 */
export function fileExpandable(o: { /** "Show what's inside files" is on. */ inside?: boolean; gone: boolean; declares: boolean; elements?: readonly unknown[] }): boolean {
  return o.inside !== false && !o.gone && o.declares && (o.elements === undefined || o.elements.length > 0);
}

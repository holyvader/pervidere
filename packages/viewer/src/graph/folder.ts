import type { GraphNode, NodeKind, Snapshot } from "@pervidere/schema";
import { FOLDER_PREFIX } from "./drawn.ts";
import { isFiltered, type LibraryFilter } from "./packages.ts";

/** What a folder holds in the scanned model (not just what's drawn). */
export interface FolderContents {
  path: string;
  /** File modules anywhere under the folder. */
  files: GraphNode[];
  /** Declarations (components, hooks, functions, actions) in those files. */
  declarations: GraphNode[];
  /** Direct subfolders with how many scanned elements each holds. */
  subfolders: { path: string; name: string; count: number }[];
  /** Files directly in this folder (not in a subfolder). */
  directFiles: GraphNode[];
  countsByKind: Partial<Record<NodeKind, number>>;
}

export const folderPath = (id: string) => id.slice(FOLDER_PREFIX.length);

export function folderContents(s: Snapshot, path: string): FolderContents {
  const prefix = path + "/";
  const files: GraphNode[] = [];
  const declarations: GraphNode[] = [];
  const directFiles: GraphNode[] = [];
  const sub = new Map<string, number>();
  const countsByKind: Partial<Record<NodeKind, number>> = {};
  for (const n of Object.values(s.nodes)) {
    if (n.kind === "external" || !n.filePath.startsWith(prefix)) continue;
    countsByKind[n.kind] = (countsByKind[n.kind] ?? 0) + 1;
    // a declaration standing for its file (merged scan) counts as both
    if (n.kind === "module" || n.file) files.push(n);
    if (n.kind !== "module") declarations.push(n);
    const rest = n.filePath.slice(prefix.length);
    const slash = rest.indexOf("/");
    if (slash < 0) {
      if (n.kind === "module" || n.file) directFiles.push(n);
    } else {
      const name = rest.slice(0, slash);
      sub.set(name, (sub.get(name) ?? 0) + 1);
    }
  }
  const byPath = (a: GraphNode, b: GraphNode) => a.filePath.localeCompare(b.filePath);
  return {
    path,
    files: files.sort(byPath),
    declarations,
    directFiles: directFiles.sort(byPath),
    subfolders: [...sub].map(([name, count]) => ({ name, path: `${path}/${name}`, count })).sort((a, b) => a.name.localeCompare(b.name)),
    countsByKind,
  };
}

/** Ids to add for "show files inside" (deep = false) or "show everything inside" (files + declarations). */
export function folderExpansion(s: Snapshot, path: string, deep: boolean): string[] {
  const c = folderContents(s, path);
  return deep ? [...new Set([...c.files, ...c.declarations].map((n) => n.id))] : c.files.map((n) => n.id);
}

/**
 * The folders above a drawn element, as folder ids: a folder's parent (`dir:a/b` → `dir:a`), a
 * file's own folder (`a/b/x.ts` → `dir:a/b`); with `all`, every one up to the project root. A file
 * at the root, or outside the scanned folder (`../`), has none.
 */
export function foldersAbove(s: Snapshot, id: string, all: boolean): string[] {
  if (id.startsWith(FOLDER_PREFIX)) return parentFolders(id, all);
  const file = s.nodes[id];
  if (file?.kind !== "module" || file.filePath.startsWith("..")) return [];
  const slash = file.filePath.lastIndexOf("/");
  if (slash <= 0) return [];
  const own = `${FOLDER_PREFIX}${file.filePath.slice(0, slash)}`;
  return all ? [own, ...parentFolders(own, true)] : [own];
}

/** A folder's parent folder id (`dir:a/b` → `dir:a`), or all of its ancestors up to the project root. */
export function parentFolders(id: string, all: boolean): string[] {
  const out: string[] = [];
  let path = folderPath(id);
  for (let slash = path.lastIndexOf("/"); slash > 0; slash = path.lastIndexOf("/")) {
    path = path.slice(0, slash);
    out.push(`${FOLDER_PREFIX}${path}`);
    if (!all) break;
  }
  return out;
}

/**
 * What a drop from the tree draws: each folder with everything inside it (files and their
 * declarations, folders below too), each file with what it declares; other ids as they are.
 * Libraries and assets the filter hides are left out.
 */
export function withContents(s: Snapshot, ids: readonly string[], filter?: LibraryFilter): string[] {
  const out = new Set<string>();
  const files = new Set<string>();
  for (const id of ids) {
    out.add(id);
    if (id.startsWith(FOLDER_PREFIX)) for (const c of folderExpansion(s, folderPath(id), true)) out.add(c);
    else if (s.nodes[id]?.kind === "module") files.add(s.nodes[id]!.filePath);
  }
  if (files.size) for (const n of Object.values(s.nodes)) if (n.kind !== "module" && n.kind !== "external" && files.has(n.filePath)) out.add(n.id);
  return [...out].filter((id) => id.startsWith(FOLDER_PREFIX) || (s.nodes[id] && (!filter || !isFiltered(s.nodes[id]!, filter))));
}

import type { Snapshot } from "@pervidere/schema";
import { FOLDER_PREFIX } from "./drawn.ts";
import { folderExpansion, folderPath, withContents } from "./folder.ts";
import { groupMembers } from "./nameGroups.ts";
import type { LibraryFilter } from "./packages.ts";
import { plainFileKey, type TreeNode } from "./tree.ts";

/*
 * The rows picked in the Files tree (⌘ / ⇧-click), by key: an element's id, `dir:<path>` for a
 * folder, `file:<path>` for a file the scan didn't read.
 */

const PLAIN = plainFileKey("");

/** What picking a row picks: itself, or all a name group holds; nothing for a heading (Libraries) or "Loading…". */
export function pickKeys(n: TreeNode): string[] {
  if (n.placeholder) return [];
  if (n.kind === "group") return groupMembers(n).flatMap(pickKeys);
  return n.id ? [n.id] : n.kind === "folder" || n.plain ? [n.key] : [];
}

/** The path a key stands for on disk; none for a library or a route. */
function pathOf(s: Snapshot, key: string): string | undefined {
  if (key.startsWith(FOLDER_PREFIX)) return folderPath(key);
  const n = s.nodes[key];
  if (n) return n.kind === "external" || n.kind === "route" ? undefined : n.filePath;
  return key.startsWith(PLAIN) ? key.slice(PLAIN.length) : undefined;
}

/** The keys without what goes along anyway: what's in a picked folder, the declarations of a picked file. */
export function topPicks(s: Snapshot, keys: Iterable<string>): string[] {
  const all = [...keys];
  const dirs = new Set(all.filter((k) => k.startsWith(FOLDER_PREFIX)).map(folderPath));
  const files = new Set(all.flatMap((k) => (s.nodes[k]?.kind === "module" ? [s.nodes[k]!.filePath] : [])));
  return all.filter((k) => {
    const path = pathOf(s, k);
    if (path === undefined) return true;
    for (let at = path.lastIndexOf("/"); at > 0; at = path.lastIndexOf("/", at - 1)) if (dirs.has(path.slice(0, at))) return false;
    const n = s.nodes[k];
    return !n || n.kind === "module" || !files.has(path);
  });
}

/** The files and folders the keys stand for, each once; a declaration, a route or a library is none. */
export function pickedFiles(s: Snapshot, keys: Iterable<string>): { path: string; folder: boolean }[] {
  return topPicks(s, keys).flatMap((k) => {
    const n = s.nodes[k];
    const path = pathOf(s, k);
    if (!path || (n && n.kind !== "module" && !n.file)) return [];
    return [{ path, folder: k.startsWith(FOLDER_PREFIX) }];
  });
}

/** The keys the diagram can draw; a file the scan didn't read, or a folder of only those, can't be. */
export const drawable = (s: Snapshot, keys: Iterable<string>): string[] =>
  topPicks(s, keys).filter((k) => !!s.nodes[k] || (k.startsWith(FOLDER_PREFIX) && folderExpansion(s, folderPath(k), true).length > 0));

/** The drawable keys with everything inside them: what adding them adds. */
export const drawnWith = (s: Snapshot, keys: Iterable<string>, filter?: LibraryFilter): string[] => withContents(s, drawable(s, keys), filter);

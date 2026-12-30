import type { Snapshot } from "@pervidere/schema";
import { create } from "zustand";
import { sourceOf } from "./diff.ts";
import { filesTreeWork } from "../graph/tree.ts";
import { relationFilterOf, useExplorer } from "../store.ts";
import { inSlices } from "./inSlices.ts";

/**
 * Every file of the project, scanned or not (a README, `.gitignore`, a YAML config, an image), for
 * the file tree: the server lists git's files, then what .gitignore ignores (shown dimmed; an
 * ignored folder such as node_modules is one row, its contents read when it's opened: `loadDir`).
 * Outside a repository it walks the folder, the usual build folders listed as ignored. Of the
 * snapshot's version: the working tree's, or the scanned commit's. Asked again for each snapshot
 * (the files changed) and after a file is written here.
 */
export interface ProjectFiles {
  files: string[];
  ignoredFiles: string[];
  ignoredDirs: string[];
  truncated?: boolean;
}

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((f): f is string => typeof f === "string") : []);

const cache = new Map<string, ProjectFiles>();
/** The files of a snapshot's project as last listed. */
export const listedFiles = (s: Snapshot): ProjectFiles | undefined => cache.get(keyOf(s));

export async function fetchProjectFiles(root: string, sha: string): Promise<ProjectFiles> {
  const rev = sha === "worktree" ? "" : `&rev=${encodeURIComponent(sha)}`;
  const res = await fetch(`/api/code/tree?path=${encodeURIComponent(root)}${rev}`);
  const data = (await res.json()) as Record<string, unknown> & { error?: string };
  if (!res.ok || data.error || !Array.isArray(data.files)) throw new Error(data.error ?? "listing the project's files failed");
  return { files: strings(data.files), ignoredFiles: strings(data.ignoredFiles), ignoredDirs: strings(data.ignoredDirs), truncated: !!data.truncated };
}

export const keyOf = (s: Snapshot) => `${s.rootDir}|${sourceOf(s).sha}`;
const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((f, i) => f === b[i]);

/** The project's files asked for again and kept: the very same list while nothing came or went, so nothing drawn from it is worked out again. */
export async function listProjectFiles(s: Snapshot): Promise<ProjectFiles> {
  const list = await fetchProjectFiles(s.rootDir, sourceOf(s).sha);
  const was = listedFiles(s);
  if (was && !was.truncated === !list.truncated && same(was.files, list.files) && same(was.ignoredFiles, list.ignoredFiles) && same(was.ignoredDirs, list.ignoredDirs)) return was;
  cache.set(keyOf(s), list);
  return list;
}

/** The Explorer's file tree worked out a bit at a time, as its filter and the files listed so far have it: drawn, it's only looked up. */
export async function makeTree(s: Snapshot): Promise<void> {
  const files = listedFiles(s);
  await inSlices(filesTreeWork(s, relationFilterOf(useExplorer.getState()).libraries, files && { ...files, loaded: useLoadedDirs.getState().byRoot[s.rootDir] }), new AbortController().signal);
}

/** What .gitignore ignores in the working tree, files inside ignored folders too (not packages or caches): asked for when quick open opens. */
export async function fetchIgnoredFiles(root: string): Promise<string[]> {
  const res = await fetch(`/api/code/ignored?path=${encodeURIComponent(root)}`);
  const data = (await res.json()) as { files?: unknown };
  return res.ok ? strings(data.files) : [];
}

/** A path the project's .gitignore ignores, alone or by a folder it's in. */
export const isIgnored = (list: ProjectFiles, file: string) => list.ignoredFiles.includes(file) || list.ignoredDirs.some((d) => file.startsWith(`${d}/`));

/** One level of an ignored folder, as read when the tree opened it. */
export interface DirListing {
  files: string[];
  dirs: string[];
  truncated?: boolean;
  error?: string;
}

/** The ignored folders read so far, by project root, then folder (relative path). */
export const useLoadedDirs = create<{ byRoot: Record<string, Record<string, DirListing>> }>(() => ({ byRoot: {} }));

/** Reads an ignored folder's contents (again, when opened again: they may have changed). */
export async function loadDir(root: string, dir: string): Promise<void> {
  let listing: DirListing;
  try {
    const res = await fetch(`/api/code/dir?path=${encodeURIComponent(root)}&dir=${encodeURIComponent(dir)}`);
    const data = (await res.json()) as Record<string, unknown> & { error?: string };
    listing = !res.ok || data.error ? { files: [], dirs: [], error: data.error ?? "couldn't read the folder" } : { files: strings(data.files), dirs: strings(data.dirs), truncated: !!data.truncated };
  } catch (e) {
    listing = { files: [], dirs: [], error: (e as Error).message };
  }
  useLoadedDirs.setState((s) => ({ byRoot: { ...s.byRoot, [root]: { ...s.byRoot[root], [dir]: listing } } }));
}

/**
 * A path of the working tree is taken (a file, a folder holding files, an ignored folder or one read
 * so far), by the last listing: a new name avoids it (`x copy.ts`). The server refuses what's taken anyway.
 */
export function pathTaken(root: string, path: string): boolean {
  const list = cache.get(`${root}|worktree`);
  const loaded = useLoadedDirs.getState().byRoot[root] ?? {};
  if (!list) return false;
  const under = `${path}/`;
  const any = (xs: readonly string[]) => xs.some((f) => f === path || f.startsWith(under));
  return any(list.files) || any(list.ignoredFiles) || any(list.ignoredDirs) || Object.entries(loaded).some(([dir, l]) => dir === path || l.files.some((f) => `${dir}/${f}` === path) || l.dirs.some((d) => `${dir}/${d}` === path));
}

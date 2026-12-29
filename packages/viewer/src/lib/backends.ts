import type { Backend, BackendCaller, BackendFolder, BackendFolderInfo, BackendList, BackendRead, Snapshot } from "@pervidere/schema";
import { create } from "zustand";
import { buildIndex, type GraphIndex } from "../graph/relations.ts";
import { normalizeSnapshot } from "./snapshotLoad.ts";
import { folderNameOf, openCloneDialog } from "./cloneRepo.ts";
import { readSetting, writeSetting } from "./settings.ts";

/*
 * The project's backends in other repositories (`.pervidere/backends.json`, both servers' /api/backends): which
 * ones there are, where their copies are on this computer (a setting of the app, never in the file), and what was
 * read of them. A repository is read when a request into it is first opened, not with the project.
 */

/** Where copies are, by repository: `{ "github.com/acme/shop-api": "/Users/me/shop-api" }`; one without a repository by its project and name. */
export const FOLDERS_KEY = "pervidere.backendFolders";

/** As scanner/src/backends.ts `repoIdOf`: one repository, however it's reached. */
export function repoIdOf(url: string): string {
  const u = url.trim().replace(/[/\\]+$/, "").replace(/\.git$/i, "");
  const m = /^[a-z][a-z\d+.-]*:\/\/(?:[^@/]*@)?([^/:]+)(?::\d+)?\/(.+)$/i.exec(u) ?? /^(?:[^@/\s]+@)?([^/:\s]{2,}):(?!\/\/)(.+)$/.exec(u);
  return m ? `${m[1]!.toLowerCase()}/${m[2]!.replace(/^\/+/, "").toLowerCase()}` : u;
}

export interface RepoState {
  state: "reading" | "ready" | "failed";
  snapshot?: Snapshot;
  index?: GraphIndex;
  branch?: string;
  error?: string;
  /** When it was last read (ms). */
  at?: number;
}

/** A file of a backend, open read-only. */
export interface BackendCode {
  root: string;
  name: string;
  branch?: string;
  file: string;
  line?: number;
  /** The repositories gone through to get here, this one last, each at its endpoint. */
  trail?: { name: string; root: string; branch?: string; file?: string; line?: number }[];
}

interface BackendsState {
  /** What each repository's file lists, by its folder. */
  lists: Record<string, (BackendList & { loading?: boolean }) | undefined>;
  /** What was read, by the folder read. */
  repos: Record<string, RepoState | undefined>;
  folders: Record<string, string>;
  /** Who names a repository among the projects opened in the app, by its folder. */
  callers: Record<string, BackendCaller[] | undefined>;
  /** The Backends dialog: of which repository, and what it opens on. */
  dialog?: { root: string; edit?: string; choose?: boolean; add?: { answers?: string } };
  code?: BackendCode;
}

export const useBackends = create<BackendsState>(() => ({ lists: {}, repos: {}, callers: {}, folders: readSetting<Record<string, string>>(FOLDERS_KEY, {}) }));
const setList = (root: string, list: BackendsState["lists"][string]) => useBackends.setState((s) => ({ lists: { ...s.lists, [root]: list } }));
const setRepo = (dir: string, repo: RepoState) => useBackends.setState((s) => ({ repos: { ...s.repos, [dir]: repo } }));

async function ask<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api/backends${path}`, body === undefined ? undefined : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data.error ?? `Pervidere's server didn't answer (${res.status})`);
  return data;
}

const listing = new Map<string, Promise<void>>();
/** Reads the repository's list again; what's shown stays until the answer. */
export function loadBackends(root: string): Promise<void> {
  const now = listing.get(root);
  if (now) return now;
  const job = ask<BackendList>(`?path=${encodeURIComponent(root)}`)
    .then((l) => setList(root, l), (e: Error) => setList(root, { backends: [], known: {}, error: e.message }))
    .finally(() => listing.delete(root));
  listing.set(root, job);
  return job;
}

/** Finds the projects that name this repository; none of them is read yet. */
export async function loadCallers(root: string): Promise<void> {
  const callers = await ask<{ callers: BackendCaller[] }>(`/callers?path=${encodeURIComponent(root)}`).then((r) => r.callers, () => []);
  useBackends.setState((s) => ({ callers: { ...s.callers, [root]: callers } }));
}
/** A project that calls, as something to read (readBackend). */
export const asBackend = (c: BackendCaller): Backend => ({ name: c.name, answers: [] });

const folderKey = (root: string, b: Pick<Backend, "git" | "name">) => (b.git ? repoIdOf(b.git) : `${root}#${b.name}`);
/** The folder picked for it on this computer, if any. */
export const pickedFolder = (root: string, b: Backend, s: Pick<BackendsState, "folders"> = useBackends.getState()): string | undefined => s.folders[folderKey(root, b)];
/** Where a backend's copy is: the folder picked for it, else a project the app has opened. */
export function folderOf(root: string, b: Backend, s: Pick<BackendsState, "folders" | "lists"> = useBackends.getState()): string | undefined {
  return pickedFolder(root, b, s) ?? s.lists[root]?.known[b.name];
}
const joined = (dir: string, folder?: string) => (folder ? `${dir.replace(/[/\\]+$/, "")}/${folder.replace(/^[/\\.]+|[/\\]+$/g, "")}` : dir);
/** The folder read: the server's own in its repository. */
export const readDirOf = (dir: string, b: Backend) => joined(dir, b.folder);

export function setFolder(root: string, b: Backend, dir: string | undefined) {
  const folders = { ...useBackends.getState().folders };
  if (dir) folders[folderKey(root, b)] = dir;
  else delete folders[folderKey(root, b)];
  writeSetting(FOLDERS_KEY, folders);
  useBackends.setState({ folders });
}

export const checkFolder = (b: Pick<Backend, "git" | "folder">, dir: string) => ask<BackendFolder>(`/check?${new URLSearchParams({ dir, ...(b.git ? { git: b.git } : {}), ...(b.folder ? { folder: b.folder } : {}) })}`);

/** What a picked folder says about itself: its repository, and its place in it. */
export const folderInfo = (dir: string) => ask<BackendFolderInfo>(`/folder?${new URLSearchParams({ dir })}`);

/** What the form takes from a picked folder: all that a backend needs. */
export const filledFrom = (i: BackendFolderInfo) => ({ dir: i.dir, git: i.git ?? "", folder: i.folder ?? "", name: folderNameOf(i.folder || i.git || i.dir) });
/** Whether there are backends to pick from, this project's or another's: they're shown before the form for a new one. */
export const someToPick = (list: BackendList | undefined) => !!list && (!!list.backends.length || !!list.elsewhere?.length);

/** Saves the repository's list; what went wrong, if anything. */
export async function saveBackends(root: string, change: (list: Backend[]) => Backend[]): Promise<string | undefined> {
  const was = useBackends.getState().lists[root]?.backends ?? [];
  try {
    await ask("/save", { path: root, backends: change(was), was });
    return undefined;
  } catch (e) {
    return (e as Error).message;
  } finally {
    await loadBackends(root);
  }
}

/** A copy this old is read again when a request into it opens: the files, or the branch, may have changed. */
const FRESH_MS = 20_000;
/** Reads a backend's repository; once it's been read, again only when it's been a while (or `force`), what's shown staying until then. */
export async function readBackend(dir: string, b: Backend, force = false): Promise<void> {
  const at = readDirOf(dir, b);
  const cur = useBackends.getState().repos[at];
  if (cur?.state === "reading") return;
  if (!force && (cur?.state === "failed" || (cur?.at && Date.now() - cur.at < FRESH_MS))) return;
  if (!cur?.snapshot) setRepo(at, { state: "reading" });
  else if (force) setRepo(at, { ...cur, state: "reading" });
  else setRepo(at, { ...cur, at: Date.now() });
  try {
    const r = await ask<BackendRead>("/read", { dir, ...(b.folder ? { folder: b.folder } : {}), ...(b.openapi ? { openapi: b.openapi } : {}) });
    const snapshot = normalizeSnapshot(r.snapshot);
    setRepo(at, { state: "ready", snapshot, index: buildIndex(snapshot), ...(r.branch ? { branch: r.branch } : {}), at: Date.now() });
    void loadBackends(snapshot.rootDir);
  } catch (e) {
    setRepo(at, { state: "failed", error: (e as Error).message });
  }
}

/** Another project is opened: what was read for the last one goes. */
export const forgetBackends = () => useBackends.setState({ lists: {}, repos: {}, callers: {}, dialog: undefined, code: undefined });

export const openBackends = (root: string, on: { edit?: string; choose?: boolean; add?: { answers?: string } } = {}) => {
  void loadBackends(root);
  useBackends.setState({ dialog: { root, ...on } });
};
export const closeBackends = () => useBackends.setState({ dialog: undefined });
export const openBackendCode = (code: BackendCode) => useBackends.setState({ code });

/** Clones a backend with the Clone dialog; its copy is then used here, not opened as a project. */
export function cloneBackend(root: string, b: Backend, then?: () => void) {
  openCloneDialog(b.git, (dir) => {
    setFolder(root, b, dir);
    void readBackend(dir, b, true);
    then?.();
  });
}

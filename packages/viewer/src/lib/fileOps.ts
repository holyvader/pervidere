/**
 * The file tree's file actions (any project file or folder, scanned or not): new file / folder,
 * rename, duplicate, cut / copy and paste, delete. The server does the work (`/api/code/file`,
 * scanner/src/codeNav.ts `fileAction`); here: the file clipboard, the name / confirm prompts
 * (FileActionDialog), and what follows a change (tabs, the tree listed again, the project read again).
 */
import { create } from "zustand";
import type { Snapshot } from "@pervidere/schema";
import type { TreeNode } from "../graph/tree.ts";
import { useExplorer } from "../store.ts";
import { checkerAnswers, dropFile, openPlainFile, useCodeEditor } from "./codeEditor.ts";
import { isComparison } from "./diff.ts";

export type FileActionKind = "new-file" | "new-folder" | "rename" | "copy" | "delete";

/** A file or folder of the project, by its path relative to the project's root ("" is the root). */
export interface FileTarget {
  path: string;
  folder: boolean;
}

/** The tree row's file or folder (files, folders, a declaration standing for its file); routes, libraries and declarations have none. */
export function fileTargetOf(n: TreeNode): FileTarget | undefined {
  if (n.placeholder) return undefined;
  if (n.kind === "folder") return { path: n.path, folder: true };
  if (n.kind === "file" || n.file) return n.path ? { path: n.path, folder: false } : undefined;
  return undefined;
}

/** "x.ts", or "3 items". */
export const itemsName = (items: readonly FileTarget[]) => (items.length === 1 ? baseName(items[0]!.path) : `${items.length} items`);

/** Goes up when files moved away or were deleted here: rows picked before that no longer stand for anything. */
export const useFilesGone = create<{ n: number }>(() => ({ n: 0 }));
const gone = () => useFilesGone.setState((s) => ({ n: s.n + 1 }));

/** File actions need the working tree (a commit or a comparison isn't on disk to change). */
export function canChangeFiles(): boolean {
  const s = useExplorer.getState().snapshot;
  return !!s && checkerAnswers(s) && !isComparison(s);
}

const openRoot = () => useExplorer.getState().snapshot?.rootDir;

export const baseName = (p: string) => p.replace(/\/$/, "").split("/").pop() ?? p;
export const parentOf = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
const join = (dir: string, name: string) => (dir ? `${dir}/${name}` : name);

/** Where a new file or a paste goes: into a folder, beside a file. */
export const folderFor = (t: FileTarget) => (t.folder ? t.path : parentOf(t.path));

/** A name not taken yet in `dir`: `name copy.ext`, `name copy 2.ext`… */
export function freeName(name: string, taken: (path: string) => boolean, dir: string, suffix = " copy"): string {
  const dot = name.lastIndexOf(".");
  const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
  if (!taken(join(dir, name))) return name;
  for (let i = 1; ; i++) {
    const next = `${stem}${suffix}${i > 1 ? ` ${i}` : ""}${ext}`;
    if (!taken(join(dir, next))) return next;
  }
}

/** A name typed for a new or renamed item: one segment, or a relative path for new items (`a/b.ts`). */
export function nameProblem(name: string, kind: FileActionKind): string | undefined {
  const v = name.trim();
  if (!v) return "Type a name";
  if (v.startsWith("/") || /^[A-Za-z]:[\\/]/.test(v)) return "A name inside the project, not an absolute path";
  const parts = v.split("/");
  if (parts.some((p) => p === ".." || p === ".")) return "No . or .. in the name";
  if (parts.some((p) => !p)) return "No empty folder names";
  if (kind === "rename" && parts.length > 1) return "One name, no /";
  if (parts.some((p) => p === ".git")) return "Not inside .git";
  return undefined;
}

// ─── The server ─────────────────────────────────────────────────────────────────────────────────

export async function postFileAction(root: string, action: FileActionKind, file: string, to?: string, from?: string): Promise<{ ok: boolean; path?: string; trashed?: boolean; error?: string }> {
  try {
    const res = await fetch("/api/code/file", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path: root, action, file, to, from }) });
    return (await res.json()) as { ok: boolean; path?: string; trashed?: boolean; error?: string };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/** After a change: the tree and the open code read again, and the project (when the watcher isn't on). */
async function changed(root: string) {
  useCodeEditor.setState((s) => ({ written: s.written + 1 }));
  const st = useExplorer.getState();
  // (another project may have come on screen meanwhile: it isn't the one that changed)
  if (!st.watchFiles && st.snapshot?.rootDir === root) {
    const { read } = await import("./projects.ts");
    void read(root, {}, true);
  }
}

/** Tabs of a path (a file, or the files under a folder) closed: it moved or is gone. */
function closeTabs(root: string, path: string, folder: boolean, reopenAt?: string) {
  // (another project came on screen while the server worked: these tabs are its own)
  if (openRoot() !== root) return;
  const tabs = useCodeEditor.getState().tabs;
  for (const t of tabs) {
    if (t === path || (folder && t.startsWith(`${path}/`))) {
      dropFile(t);
      // (open again under its new name where the Code view is showing it; elsewhere it isn't pulled forward)
      if (reopenAt !== undefined && t === path && useExplorer.getState().viewMode === "code") openPlainFile(reopenAt);
    }
  }
}

// ─── The clipboard ──────────────────────────────────────────────────────────────────────────────

/** `root`: the project they were taken from. The clipboard outlives a switch to another project or worktree. */
export const useFileClipboard = create<{ items: FileTarget[]; cut: boolean; root?: string }>(() => ({ items: [], cut: false }));

export function copyFiles(items: FileTarget[], cut = false) {
  if (!items.length) return;
  useFileClipboard.setState({ items, cut, root: openRoot() });
  if (cut) useExplorer.getState().notify(`Cut ${itemsName(items)}: paste it into a folder`, "info");
}

/** The other project the clipboard's files are from; undefined when they're the open one's. */
export function clipboardFrom(): string | undefined {
  const { root } = useFileClipboard.getState();
  return root && root !== openRoot() ? root : undefined;
}

/** What the clipboard holds can go into `dir` (not a folder into itself). */
export function canPasteInto(dir: string): boolean {
  const { items } = useFileClipboard.getState();
  if (clipboardFrom()) return items.length > 0;
  return items.length > 0 && items.every((t) => !(t.folder && (dir === t.path || dir.startsWith(`${t.path}/`))));
}

/** The files among these with text not saved yet: moved now, that text would have nowhere to go. */
async function unsavedAmong(root: string, items: readonly FileTarget[]): Promise<string[]> {
  const { unsavedTexts } = await import("./openProjects.ts");
  return unsavedTexts(root).map((u) => u.file).filter((f) => items.some((t) => f === t.path || (t.folder && f.startsWith(`${t.path}/`))));
}

/** Several done one after another: a name just given is taken for the next one, and one that fails doesn't stop the rest. */
async function each(items: readonly FileTarget[], taken: (path: string) => boolean, act: (t: FileTarget, taken: (path: string) => boolean) => Promise<{ made?: string; error?: string }>) {
  const made: string[] = [];
  const failed: { item: FileTarget; error: string }[] = [];
  for (const t of items) {
    const r = await act(t, (p) => taken(p) || made.includes(p));
    if (r.error) failed.push({ item: t, error: r.error });
    else if (r.made) made.push(r.made);
  }
  return { made, failed };
}

/** "Couldn't paste a.ts: why", and how many more. */
const failure = (verb: string, failed: { item: FileTarget; error: string }[]) =>
  `Couldn't ${verb} ${baseName(failed[0]!.item.path)}${failed.length > 1 ? ` and ${failed.length - 1} more` : ""}: ${failed[0]!.error}`;

/**
 * Pastes into a folder, from this project or the one the files were copied in: copies get a free name
 * (`x copy.ts`) when the name is taken; a cut moves, and the clipboard empties (Finder's and VS Code's rule).
 */
export async function pasteInto(dir: string, taken: (path: string) => boolean): Promise<void> {
  const st = useExplorer.getState();
  const s = st.snapshot;
  const clip = useFileClipboard.getState();
  const { items, cut } = clip;
  if (!s || !items.length || !canPasteInto(dir)) return;
  const from = clipboardFrom();
  if (cut) {
    const unsaved = await unsavedAmong(from ?? s.rootDir, items);
    if (unsaved.length) return st.notify(`${unsaved.length === 1 ? `${baseName(unsaved[0]!)} has` : `${unsaved.length} of the files have`} unsaved changes: save, then paste again`, "warning");
  }
  const { made, failed } = await each(items, taken, async (t, isTaken) => {
    if (cut && !from && parentOf(t.path) === dir) return {}; // moving it where it is: nothing to do
    const to = join(dir, freeName(baseName(t.path), isTaken, dir));
    const r = await postFileAction(s.rootDir, cut ? "rename" : "copy", t.path, to, from);
    if (!r.ok) return { error: r.error ?? "unknown error" };
    if (cut && !from) closeTabs(s.rootDir, t.path, t.folder, t.folder ? undefined : to);
    return { made: to };
  });
  // (what couldn't be moved stays cut; something copied meanwhile stays too)
  if (cut && useFileClipboard.getState().items === items) useFileClipboard.setState(failed.length ? { items: failed.map((f) => f.item) } : { items: [], cut: false, root: undefined });
  const done = made.length ? `${cut ? "Moved" : "Pasted"} ${made.length === 1 ? baseName(made[0]!) : `${made.length} items`}${dir ? ` into ${dir}` : ""}` : "";
  if (failed.length) st.notify(`${done ? `${done}. ` : ""}${failure("paste", failed)}`, "failed");
  else if (done) st.notify(done, "done");
  if (!made.length) return;
  if (cut) gone();
  if (cut && from) await leftProject(from);
  await changed(s.rootDir);
}

/** Files moved out of a project kept in the background: read again, so they aren't there when it's back on screen. */
async function leftProject(root: string) {
  const [{ slotOf }, { read }] = await Promise.all([import("./openProjects.ts"), import("./projects.ts")]);
  if (slotOf(root)) void read(root, {}, true);
}

/** A copy of each beside it (`x copy.ts`). */
export async function duplicate(items: readonly FileTarget[], taken: (path: string) => boolean): Promise<void> {
  const st = useExplorer.getState();
  const s = st.snapshot;
  if (!s) return;
  const { made, failed } = await each(items.filter((t) => t.path), taken, async (t, isTaken) => {
    const dir = parentOf(t.path);
    const to = join(dir, freeName(baseName(t.path), isTaken, dir));
    const r = await postFileAction(s.rootDir, "copy", t.path, to);
    return r.ok ? { made: to } : { error: r.error ?? "unknown error" };
  });
  if (failed.length) st.notify(failure("duplicate", failed), "failed");
  else if (made.length) st.notify(`Created ${made.length === 1 ? baseName(made[0]!) : `${made.length} copies`}`, "done");
  if (made.length) await changed(s.rootDir);
}

// ─── The prompts (FileActionDialog) ─────────────────────────────────────────────────────────────

export interface FileAsk {
  kind: "new-file" | "new-folder" | "rename" | "delete";
  /** The folder a new item goes into; the item renamed or deleted. */
  target: FileTarget;
  /** Several deleted at once (`target` is the first of them). */
  targets?: FileTarget[];
  busy?: boolean;
  error?: string;
}

export const useFileAsk = create<{ ask?: FileAsk }>(() => ({}));

export const askNewFile = (dir: string) => useFileAsk.setState({ ask: { kind: "new-file", target: { path: dir, folder: true } } });
export const askNewFolder = (dir: string) => useFileAsk.setState({ ask: { kind: "new-folder", target: { path: dir, folder: true } } });
export const askRename = (t: FileTarget) => t.path && useFileAsk.setState({ ask: { kind: "rename", target: t } });
export const askDeletePath = (t: FileTarget) => t.path && useFileAsk.setState({ ask: { kind: "delete", target: t } });
export const askDeletePaths = (items: FileTarget[]) => (items.length === 1 ? askDeletePath(items[0]!) : items.length && useFileAsk.setState({ ask: { kind: "delete", target: items[0]!, targets: items } }));
export const cancelFileAsk = () => useFileAsk.setState({ ask: undefined });
// a prompt is about the project it was asked in: answered over another one, it would rename or delete there
useExplorer.subscribe((s, p) => {
  if (s.snapshot?.rootDir !== p.snapshot?.rootDir && useFileAsk.getState().ask) cancelFileAsk();
});

/** The prompt answered: a name typed (new, rename) or the delete confirmed. */
export async function confirmFileAsk(name = ""): Promise<void> {
  const { ask } = useFileAsk.getState();
  const st = useExplorer.getState();
  const s = st.snapshot;
  if (!ask || !s) return cancelFileAsk();
  const { kind, target } = ask;
  if (kind === "delete") return deleteAsked(ask, s);
  const problem = nameProblem(name, kind);
  if (problem) return void useFileAsk.setState({ ask: { ...ask, error: problem } });
  useFileAsk.setState({ ask: { ...ask, busy: true, error: undefined } });
  const typed = name.trim().replace(/\/+$/, "");
  const file = kind === "rename" ? join(parentOf(target.path), typed) : join(target.path, typed);
  if (kind === "rename" && file === target.path) return cancelFileAsk();
  const r = await postFileAction(s.rootDir, kind, kind === "rename" ? target.path : file, kind === "rename" ? file : undefined);
  if (!r.ok) return void useFileAsk.setState({ ask: { ...ask, busy: false, error: r.error ?? "It didn't work" } });
  cancelFileAsk();
  if (kind === "rename") {
    closeTabs(s.rootDir, target.path, target.folder, target.folder ? undefined : file);
    st.notify(`Renamed to ${baseName(file)}`, "done");
    gone();
  } else {
    st.notify(`Created ${typed}`, "done");
    if (kind === "new-file") openPlainFile(file);
  }
  await changed(s.rootDir);
}

/** The delete confirmed: each to the Trash (or removed), its tabs closed; what couldn't be deleted stays asked about, with why. */
async function deleteAsked(ask: FileAsk, s: Snapshot): Promise<void> {
  const st = useExplorer.getState();
  const items = ask.targets ?? [ask.target];
  useFileAsk.setState({ ask: { ...ask, busy: true, error: undefined } });
  let trashed = true;
  const { made: deleted, failed } = await each(items, () => false, async (t) => {
    const r = await postFileAction(s.rootDir, "delete", t.path);
    if (!r.ok) return { error: r.error ?? "It didn't work" };
    trashed &&= !!r.trashed;
    closeTabs(s.rootDir, t.path, t.folder);
    return { made: t.path };
  });
  if (failed.length) {
    const left = failed.map((f) => f.item);
    useFileAsk.setState({ ask: { kind: "delete", target: left[0]!, targets: left.length > 1 ? left : undefined, error: items.length > 1 ? failure("delete", failed) : failed[0]!.error } });
  } else cancelFileAsk();
  if (!deleted.length) return;
  const shown = st.inspectedId ?? st.selectedId;
  const file = shown ? s.nodes[shown]?.filePath : undefined;
  if (file && deleted.some((p) => file === p || file.startsWith(`${p}/`))) {
    st.inspect(undefined);
    st.select(undefined);
  }
  const what = deleted.length === 1 ? baseName(deleted[0]!) : `${deleted.length} items`;
  st.notify(trashed ? `${what} moved to the Trash` : `${what} deleted`, "done");
  gone();
  await changed(s.rootDir);
}

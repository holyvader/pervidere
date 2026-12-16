/**
 * The file tree's file actions (any project file or folder, scanned or not): new file / folder,
 * rename, duplicate, cut / copy and paste, delete. The server does the work (`/api/code/file`,
 * scanner/src/codeNav.ts `fileAction`); here: the file clipboard, the name / confirm prompts
 * (FileActionDialog), and what follows a change (tabs, the tree listed again, the project read again).
 */
import { create } from "zustand";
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

/** File actions need the working tree (a commit or a comparison isn't on disk to change). */
export function canChangeFiles(): boolean {
  const s = useExplorer.getState().snapshot;
  return !!s && checkerAnswers(s) && !isComparison(s);
}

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

export async function postFileAction(root: string, action: FileActionKind, file: string, to?: string): Promise<{ ok: boolean; path?: string; trashed?: boolean; error?: string }> {
  try {
    const res = await fetch("/api/code/file", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path: root, action, file, to }) });
    return (await res.json()) as { ok: boolean; path?: string; trashed?: boolean; error?: string };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/** After a change: the tree and the open code read again, and the project (when the watcher isn't on). */
async function changed() {
  useCodeEditor.setState((s) => ({ written: s.written + 1 }));
  const st = useExplorer.getState();
  if (!st.watchFiles && st.snapshot) {
    const { read } = await import("./projects.ts");
    void read(st.snapshot.rootDir, {}, true);
  }
}

/** Tabs of a path (a file, or the files under a folder) closed: it moved or is gone. */
function closeTabs(path: string, folder: boolean, reopenAt?: string) {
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

export const useFileClipboard = create<{ items: FileTarget[]; cut: boolean }>(() => ({ items: [], cut: false }));

export function copyFiles(items: FileTarget[], cut = false) {
  if (!items.length) return;
  useFileClipboard.setState({ items, cut });
  const what = items.length === 1 ? baseName(items[0]!.path) : `${items.length} items`;
  useExplorer.getState().notify(cut ? `Cut ${what}: paste it into a folder` : `Copied ${what}`);
}

/** What the clipboard holds can go into `dir` (not a folder into itself). */
export function canPasteInto(dir: string): boolean {
  const { items } = useFileClipboard.getState();
  return items.length > 0 && items.every((t) => !(t.folder && (dir === t.path || dir.startsWith(`${t.path}/`))));
}

/**
 * Pastes into a folder: copies get a free name (`x copy.ts`) when the name is taken; a cut moves,
 * and the clipboard empties (Finder's and VS Code's rule).
 */
export async function pasteInto(dir: string, taken: (path: string) => boolean): Promise<void> {
  const st = useExplorer.getState();
  const s = st.snapshot;
  const { items, cut } = useFileClipboard.getState();
  if (!s || !items.length || !canPasteInto(dir)) return;
  const made: string[] = [];
  for (const t of items) {
    const name = baseName(t.path);
    if (cut && parentOf(t.path) === dir) continue; // moving it where it is: nothing to do
    const to = join(dir, freeName(name, taken, dir));
    const r = await postFileAction(s.rootDir, cut ? "rename" : "copy", t.path, to);
    if (!r.ok) {
      st.notify(`Couldn't paste ${name}: ${r.error ?? "unknown error"}`);
      break;
    }
    if (cut) closeTabs(t.path, t.folder, t.folder ? undefined : to);
    made.push(to);
  }
  if (cut) useFileClipboard.setState({ items: [], cut: false });
  if (made.length) {
    st.notify(`${cut ? "Moved" : "Pasted"} ${made.length === 1 ? baseName(made[0]!) : `${made.length} items`}${dir ? ` into ${dir}` : ""}`);
    await changed();
  }
}

/** A copy beside it (`x copy.ts`). */
export async function duplicate(t: FileTarget, taken: (path: string) => boolean): Promise<void> {
  const st = useExplorer.getState();
  const s = st.snapshot;
  if (!s || !t.path) return;
  const dir = parentOf(t.path);
  const to = join(dir, freeName(baseName(t.path), taken, dir));
  const r = await postFileAction(s.rootDir, "copy", t.path, to);
  if (!r.ok) return void st.notify(`Couldn't duplicate ${baseName(t.path)}: ${r.error ?? "unknown error"}`);
  st.notify(`Created ${baseName(to)}`);
  await changed();
}

// ─── The prompts (FileActionDialog) ─────────────────────────────────────────────────────────────

export interface FileAsk {
  kind: "new-file" | "new-folder" | "rename" | "delete";
  /** The folder a new item goes into; the item renamed or deleted. */
  target: FileTarget;
  busy?: boolean;
  error?: string;
}

export const useFileAsk = create<{ ask?: FileAsk }>(() => ({}));

export const askNewFile = (dir: string) => useFileAsk.setState({ ask: { kind: "new-file", target: { path: dir, folder: true } } });
export const askNewFolder = (dir: string) => useFileAsk.setState({ ask: { kind: "new-folder", target: { path: dir, folder: true } } });
export const askRename = (t: FileTarget) => t.path && useFileAsk.setState({ ask: { kind: "rename", target: t } });
export const askDeletePath = (t: FileTarget) => t.path && useFileAsk.setState({ ask: { kind: "delete", target: t } });
export const cancelFileAsk = () => useFileAsk.setState({ ask: undefined });

/** The prompt answered: a name typed (new, rename) or the delete confirmed. */
export async function confirmFileAsk(name = ""): Promise<void> {
  const { ask } = useFileAsk.getState();
  const st = useExplorer.getState();
  const s = st.snapshot;
  if (!ask || !s) return cancelFileAsk();
  const { kind, target } = ask;
  if (kind !== "delete") {
    const problem = nameProblem(name, kind);
    if (problem) return void useFileAsk.setState({ ask: { ...ask, error: problem } });
  }
  useFileAsk.setState({ ask: { ...ask, busy: true, error: undefined } });
  const typed = name.trim().replace(/\/+$/, "");
  const file = kind === "rename" ? join(parentOf(target.path), typed) : kind === "delete" ? target.path : join(target.path, typed);
  if (kind === "rename" && file === target.path) return cancelFileAsk();
  const r = await postFileAction(s.rootDir, kind === "rename" ? "rename" : kind, kind === "rename" ? target.path : file, kind === "rename" ? file : undefined);
  if (!r.ok) return void useFileAsk.setState({ ask: { ...ask, busy: false, error: r.error ?? "It didn't work" } });
  cancelFileAsk();
  if (kind === "delete") {
    closeTabs(target.path, target.folder);
    const shown = st.inspectedId ?? st.selectedId;
    const n = shown ? s.nodes[shown] : undefined;
    if (n?.filePath && (n.filePath === target.path || n.filePath.startsWith(`${target.path}/`))) {
      st.inspect(undefined);
      st.select(undefined);
    }
    st.notify(r.trashed ? `${baseName(target.path)} moved to the Trash` : `${baseName(target.path)} deleted`);
  } else if (kind === "rename") {
    closeTabs(target.path, target.folder, target.folder ? undefined : file);
    st.notify(`Renamed to ${baseName(file)}`);
  } else {
    st.notify(`Created ${typed}`);
    if (kind === "new-file") openPlainFile(file);
  }
  await changed();
}

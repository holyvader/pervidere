import type { MenuEntry } from "@pervidere/design-system";
import { IconAgent, IconCode, IconCopy, IconCut, IconDuplicate, IconEdit, IconNewFile, IconNewFolder, IconPaste, IconSearch, IconTerminal, IconTrash } from "@pervidere/design-system/icons";
import type { TreeNode } from "../../graph/tree.ts";
import { useAgent } from "../../lib/agent.ts";
import { openPlainFile, useCodeEditor } from "../../lib/codeEditor.ts";
import {
  askDeletePath,
  askNewFile,
  askNewFolder,
  askRename,
  canChangeFiles,
  canPasteInto,
  copyFiles,
  duplicate,
  type FileTarget,
  fileTargetOf,
  folderFor,
  pasteInto,
  useFileClipboard,
} from "../../lib/fileOps.ts";
import { currentRoot, newTerminal } from "../../lib/terminal.ts";
import { pathTaken } from "../../lib/projectFiles.ts";
import { useExplorer } from "../../store.ts";
import { apartFromCopy } from "./elementMenu.tsx";
import { pathCopySubmenu, revealEntries } from "./fileMenu.tsx";
import { folderContractEntry } from "../contracts/contractsMenu.tsx";
import { historyEntries } from "./historyMenu.tsx";
import { I, later } from "./menuParts.ts";

/*
 * The file tree's file actions, for any file or folder of the project (scanned or not): VS Code's and
 * JetBrains' explorer menu. Shortcuts (on a focused row): ⌘X / ⌘C / ⌘V, ⌘D duplicate, F2 rename, ⌘⌫ delete.
 */

const mac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
const mod = mac ? "⌘" : "Ctrl+";
export const FILE_KEYS = { cut: `${mod}X`, copy: `${mod}C`, paste: `${mod}V`, duplicate: `${mod}D`, rename: "F2", delete: mac ? "⌘⌫" : "Delete" } as const;

const taken = (p: string) => {
  const root = useExplorer.getState().snapshot?.rootDir;
  return !!root && pathTaken(root, p);
};

/** New file… · New folder… (into the folder, or beside the file). */
export function newEntries(t: FileTarget): MenuEntry[] {
  if (!canChangeFiles()) return [];
  const dir = folderFor(t);
  return [
    { type: "item", value: "new-file", label: "New file…", icon: <IconNewFile size={I} />, onSelect: later(() => askNewFile(dir)) },
    { type: "item", value: "new-folder", label: "New folder…", icon: <IconNewFolder size={I} />, onSelect: later(() => askNewFolder(dir)) },
  ];
}

/** Paste (into the folder, or beside the file): what was cut or copied in the tree. */
export function pasteEntry(t: FileTarget): MenuEntry | undefined {
  if (!canChangeFiles()) return undefined;
  const { items, cut } = useFileClipboard.getState();
  const dir = folderFor(t);
  const hint = items.length ? `${items.length === 1 ? items[0]!.path.split("/").pop() : `${items.length} items`} · ${FILE_KEYS.paste}` : FILE_KEYS.paste;
  return { type: "item", value: "paste", label: cut ? "Paste (move here)" : "Paste", icon: <IconPaste size={I} />, hint, disabled: !canPasteInto(dir), onSelect: () => void pasteInto(dir, taken) };
}

/** The place's own file actions: New · Cut · Copy · Paste · Duplicate · Rename… (· Find in folder…). */
export function fileActionEntries(t: FileTarget): MenuEntry[] {
  const out: MenuEntry[] = [...newEntries(t)];
  if (canChangeFiles() && t.path) {
    out.push(
      { type: "item", value: "cut", label: "Cut", icon: <IconCut size={I} />, hint: FILE_KEYS.cut, onSelect: () => copyFiles([t], true) },
      { type: "item", value: "copy-file", label: "Copy", icon: <IconCopy size={I} />, hint: FILE_KEYS.copy, onSelect: () => copyFiles([t]) },
    );
  }
  const paste = pasteEntry(t);
  if (paste) out.push(paste);
  if (canChangeFiles() && t.path) {
    out.push(
      { type: "item", value: "duplicate", label: "Duplicate", icon: <IconDuplicate size={I} />, hint: FILE_KEYS.duplicate, onSelect: () => void duplicate(t, taken) },
      { type: "item", value: "rename", label: "Rename…", icon: <IconEdit size={I} />, hint: FILE_KEYS.rename, onSelect: later(() => askRename(t)) },
    );
  }
  if (t.folder && canChangeFiles()) out.push({ type: "item", value: "open-terminal", label: "Open in Terminal", icon: <IconTerminal size={I} />, onSelect: later(() => void newTerminal(terminalFolder(t.path))) });
  if (t.folder) out.push({ type: "item", value: "find-in-folder", label: t.path ? "Find in folder…" : "Find in files…", icon: <IconSearch size={I} />, onSelect: () => findInFolder(t.path) });
  if (t.folder) out.push(...folderContractEntry(t.path));
  return out;
}

/** The folder on disk (undefined: the project's own). */
function terminalFolder(path: string): string | undefined {
  const root = currentRoot();
  return path && root ? `${root.replace(/\/$/, "")}/${path}` : undefined;
}

/** Find in files, only under the folder. */
export function findInFolder(dir: string) {
  useCodeEditor.setState((s) => {
    const prev = s.results?.kind === "search" ? (s.results.search ?? {}) : {};
    return { results: { kind: "search", name: "", from: { file: "", line: 1 }, search: { ...prev, include: dir ? `${dir}/**` : undefined } } };
  });
}

/** Delete… for a file or folder that isn't a scanned file (those have Delete file…, listing their users). */
export function deletePathEntry(t: FileTarget): MenuEntry[] {
  if (!canChangeFiles() || !t.path) return [];
  return [{ type: "item", value: "delete-path", label: t.folder ? "Delete folder…" : "Delete…", icon: <IconTrash size={I} />, hint: FILE_KEYS.delete, onSelect: later(() => askDeletePath(t)) }];
}

/** "Ask Claude about this file": its path mentioned in the next message. */
export function askClaudePath(t: FileTarget): MenuEntry {
  return {
    type: "item",
    value: "ask-claude",
    label: t.folder ? "Ask Claude about this folder" : "Ask Claude about this file",
    icon: <IconAgent size={I} />,
    onSelect: () => {
      const st = useAgent.getState();
      if (!st.open) st.setOpen(true);
      st.insertText(`@${t.path || "."}${t.folder && t.path ? "/" : ""} `);
    },
  };
}

/**
 * A row the scan didn't model (a README, package.json, a folder), or the project's root: Open ·
 * the file actions · Copy ▸ · Reveal in Finder · Ask Claude · Delete…
 */
export function plainRowMenu(t: FileTarget, extra?: MenuEntry[]): MenuEntry[] {
  const open: MenuEntry[] = [...(t.folder ? [] : [{ type: "item" as const, value: "open", label: "Open", icon: <IconCode size={I} />, onSelect: later(() => openPlainFile(t.path)) }]), ...historyEntries(t.path, { folder: t.folder })];
  const copyReveal: MenuEntry[] = [pathCopySubmenu(t.path || "."), ...revealEntries(t.path || ".")];
  return apartFromCopy(joined(open, fileActionEntries(t), extra, copyReveal, [askClaudePath(t)], deletePathEntry(t)));
}

function joined(...gs: (MenuEntry[] | undefined)[]): MenuEntry[] {
  const out: MenuEntry[] = [];
  for (const g of gs) {
    if (!g?.length) continue;
    if (out.length) out.push({ type: "separator" });
    out.push(...g);
  }
  return out;
}

/** The tree row's keys: ⌘X / ⌘C / ⌘V, ⌘D, F2, ⌘⌫ (Delete). True when one was handled. */
export function fileRowKey(n: TreeNode, e: { key: string; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean }, deleteScanned?: () => void): boolean {
  const t = fileTargetOf(n);
  if (!t || !canChangeFiles() || e.altKey) return false;
  const cmd = mac ? e.metaKey : e.ctrlKey;
  const k = e.key.toLowerCase();
  if (cmd && !e.shiftKey && k === "c" && t.path) return copyFiles([t]), true;
  if (cmd && !e.shiftKey && k === "x" && t.path) return copyFiles([t], true), true;
  if (cmd && !e.shiftKey && k === "v") {
    if (canPasteInto(folderFor(t))) void pasteInto(folderFor(t), taken);
    return true;
  }
  if (cmd && !e.shiftKey && k === "d" && t.path) return void duplicate(t, taken), true;
  if (e.key === "F2" && t.path) return askRename(t), true;
  if (t.path && ((mac && e.metaKey && e.key === "Backspace") || (!mac && e.key === "Delete"))) {
    if (deleteScanned) deleteScanned();
    else askDeletePath(t);
    return true;
  }
  return false;
}

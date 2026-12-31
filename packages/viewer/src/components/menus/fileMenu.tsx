import type { MenuEntry } from "@pervidere/design-system";
import { IconCopy, IconRevealFile } from "@pervidere/design-system/icons";
import { canRevealFiles, REVEAL_LABEL, revealFile } from "../../lib/revealFile.ts";
import { useExplorer } from "../../store.ts";
import { copyText, I } from "./menuParts.ts";

/** For files and folders that aren't elements (any file of the project, a project folder). */

const baseName = (p: string) => p.replace(/\/$/, "").split("/").pop() || p;

/** An absolute path for a path relative to the open project (absolute ones as they are). */
export function absolutePath(path: string, root = useExplorer.getState().snapshot?.rootDir): string {
  if (path.startsWith("/") || /^[A-Za-z]:[\\/]/.test(path) || !root) return path;
  return `${root.replace(/\/$/, "")}/${path}`;
}

/** Copy ▸ Name · Relative path · Absolute path (· Path:line). `path` relative to the project, or absolute. */
export function pathCopySubmenu(path: string, opts: { line?: number; root?: string } = {}): MenuEntry {
  const abs = absolutePath(path, opts.root);
  const root = (opts.root ?? useExplorer.getState().snapshot?.rootDir)?.replace(/\/$/, "");
  const rel = root && abs.startsWith(`${root}/`) ? abs.slice(root.length + 1) : path;
  const entries: MenuEntry[] = [
    { type: "item", value: "copy:name", label: "Name", onSelect: () => copyText(baseName(path), "name") },
    { type: "item", value: "copy:rel", label: "Relative path", onSelect: () => copyText(rel, "relative path") },
    { type: "item", value: "copy:abs", label: "Absolute path", onSelect: () => copyText(abs, "path") },
  ];
  if (opts.line) entries.push({ type: "item", value: "copy:line", label: "Path:line", onSelect: () => copyText(`${rel}:${opts.line}`, "path and line") });
  return { type: "submenu", value: "copy", label: "Copy", icon: <IconCopy size={I} />, entries };
}

/** Reveal in Finder (the desktop app only). */
export function revealEntries(path: string, root?: string): MenuEntry[] {
  if (!canRevealFiles()) return [];
  const abs = absolutePath(path, root);
  return [{ type: "item", value: "reveal-os", label: REVEAL_LABEL, icon: <IconRevealFile size={I} />, onSelect: () => void revealFile(abs).catch((e: Error) => useExplorer.getState().notify(e.message, "failed")) }];
}

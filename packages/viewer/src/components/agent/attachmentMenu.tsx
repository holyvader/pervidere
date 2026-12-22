import { aiName } from "../../lib/agent.ts";
import type { MenuEntry } from "@pervidere/design-system";
import { IconClose, IconCopy, IconDownload, IconSearch } from "@pervidere/design-system/icons";
import { create } from "zustand";
import { type AgentFile, fileUrl, seenInline, sizeText } from "../../lib/agentFiles.ts";
import { useExplorer } from "../../store.ts";
import { copyText, groups, I } from "../menus/elementMenu.tsx";

/*
 * Attachments' actions (Attachments.tsx draws them): the tooltip, the preview's state, Save a copy,
 * Copy image, and the right-click menu (CLAUDE.md: every surface has one).
 */

/** What a file's tooltip says: its type and size, and how Claude gets it. */
export function fileTitle(f: AgentFile): string {
  const how = seenInline(f) ? (f.kind === "image" ? `${aiName()} sees it` : `${aiName()} reads it`) : `${aiName()} gets its path and reads it from there`;
  const scaled = f.scaled ? ` · scaled down from ${f.scaled[0]} × ${f.scaled[1]}` : "";
  return `${f.name} · ${f.type || "unknown type"} · ${sizeText(f.size)}${scaled}\n${how}`;
}

interface PreviewState {
  list: AgentFile[];
  at: number;
}
export const usePreview = create<PreviewState>(() => ({ list: [], at: -1 }));
/** Opens the preview on `f` (← / → walk `list`). */
export const previewFile = (f: AgentFile, list: readonly AgentFile[] = [f]) => usePreview.setState({ list: [...list], at: Math.max(0, list.findIndex((g) => g.id === f.id)) });
export const closePreview = () => usePreview.setState({ list: [], at: -1 });

/** Saves a copy through the browser's download (the desktop app asks where). */
export function saveCopy(f: AgentFile) {
  const url = fileUrl(f);
  if (!url) return;
  const a = document.createElement("a");
  a.href = url;
  a.download = f.name;
  document.body.append(a);
  a.click();
  a.remove();
}

/** Puts an image on the clipboard (as PNG: the one image type every clipboard takes). */
export async function copyImage(f: AgentFile) {
  const url = fileUrl(f);
  if (!url) return;
  try {
    const blob = await (await fetch(url)).blob();
    let png = blob;
    if (blob.type !== "image/png") {
      const img = await createImageBitmap(blob);
      const c = document.createElement("canvas");
      c.width = img.width;
      c.height = img.height;
      c.getContext("2d")!.drawImage(img, 0, 0);
      png = await new Promise<Blob>((ok, fail) => c.toBlob((b) => (b ? ok(b) : fail(new Error("no image"))), "image/png"));
    }
    await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
    useExplorer.getState().notify("Copied the image");
  } catch {
    useExplorer.getState().notify("Couldn't copy the image");
  }
}

/** The right-click menu of an attachment: Preview · Copy ▸ · Save a copy · Remove (in the composer). */
// Preview waits for the menu to go: a dialog opened while the menu's layer is still up is taken for
// its child layer and dismissed with it.
export function attachmentMenu(f: AgentFile, opts: { list?: readonly AgentFile[]; onRemove?: () => void; inPreview?: boolean } = {}): MenuEntry[] {
  return groups(
    opts.inPreview ? [] : [{ type: "item", value: "preview", label: "Preview", icon: <IconSearch size={I} />, onSelect: () => setTimeout(() => previewFile(f, opts.list), 0) }],
    [
      ...(f.kind === "image" ? [{ type: "item" as const, value: "copy-image", label: "Copy image", icon: <IconCopy size={I} />, onSelect: () => void copyImage(f) }] : []),
      { type: "item", value: "copy-name", label: "Copy name", icon: <IconCopy size={I} />, onSelect: () => copyText(f.name, "the name") },
      { type: "item", value: "save", label: "Save a copy…", icon: <IconDownload size={I} />, onSelect: () => saveCopy(f) },
    ],
    opts.onRemove ? [{ type: "item", value: "remove", label: "Don't attach", icon: <IconClose size={I} />, onSelect: opts.onRemove }] : [],
  );
}


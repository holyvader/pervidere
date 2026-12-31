import { IconChevronDown, IconChevronRight, IconFolder } from "@pervidere/design-system/icons";
import type { MouseEvent } from "react";
import { absolutePath } from "../../lib/allChanges.ts";

/**
 * A folder's path cut in the middle: the last folder always shows, the start gives way (an ellipsis).
 * Its parent lays it out as a row (`display: flex; min-width: 0`). The All changes window's folder
 * headers and the Changes view's rows (AC2) use it.
 */
export function FolderLabel({ dir }: { dir: string }) {
  if (!dir) return <span className="pv-allch__folder-tail">/</span>;
  const cut = dir.lastIndexOf("/");
  return (
    <>
      {cut > 0 && <span className="pv-allch__folder-head">{dir.slice(0, cut + 1)}</span>}
      <span className="pv-allch__folder-tail">{dir.slice(cut + 1)}</span>
    </>
  );
}

/** A folder over its files in a list of changes: a click folds it. `data-m-dir` is what the All changes window's menu reads. `rootDir`: a folder above the project (`..`) is shown by its name. */
export function FolderRow({ dir, rootDir, open, onFlip, onContextMenu }: { dir: string; rootDir?: string; open: boolean; onFlip: () => void; onContextMenu?: (e: MouseEvent) => void }) {
  const above = rootDir !== undefined && /^\.\.(\/\.\.)*$/.test(dir) ? absolutePath(rootDir, dir) : undefined;
  return (
    <button type="button" className="pv-tree__row pv-allch__folder" data-m-dir={dir} data-menu="" aria-expanded={open} title={above ? `${dir} · ${above}` : dir || "The project's root folder"} onClick={onFlip} onContextMenu={onContextMenu}>
      <span className="pv-tree__chev" aria-hidden>
        {open ? <IconChevronDown size={12} /> : <IconChevronRight size={12} />}
      </span>
      <span className="pv-tree__icon" aria-hidden>
        <IconFolder size={14} />
      </span>
      <FolderLabel dir={above ? `${dir} (${above.slice(above.lastIndexOf("/") + 1)})` : dir} />
    </button>
  );
}

import type { MenuEntry } from "@pervidere/design-system";
import { IconCopy, IconOpen, IconWorktree } from "@pervidere/design-system/icons";
import type { WorktreeAsk } from "../../lib/chatWorktree.ts";
import { copyText, groups } from "../menus/menuParts.ts";

/** The card's menu: open or create │ copy the branch, the task. */
export function worktreeCardEntries(ask: WorktreeAsk, a: { open?: () => void; create?: () => void }): MenuEntry[] {
  return groups(
    [
      ...(a.open ? [{ type: "item" as const, value: "open", label: "Open worktree", icon: <IconOpen size={14} />, onSelect: a.open }] : []),
      ...(a.create ? [{ type: "item" as const, value: "create", label: "Create and open", icon: <IconWorktree size={14} />, onSelect: a.create }] : []),
    ],
    [
      { type: "item", value: "copy-branch", label: "Copy branch name", icon: <IconCopy size={14} />, onSelect: () => copyText(ask.branch, "branch name") },
      ...(ask.task ? [{ type: "item" as const, value: "copy-task", label: "Copy task", onSelect: () => copyText(ask.task!, "the task") }] : []),
    ],
  );
}

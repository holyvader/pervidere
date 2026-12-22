import type { MenuEntry } from "@pervidere/design-system";
import { IconCheck } from "@pervidere/design-system/icons";
import { I, copyText, groups } from "../menus/elementMenu.tsx";

/** Where Start work puts the ticket's branch: a new worktree (the open checkout stays as it is) or this checkout. */
export type BranchWhere = "worktree" | "here";

/** The dialog's right-click menu: create in either place, copy the name, cancel. */
export function branchMenuEntries(a: { name: string; where: BranchWhere; canCreate: boolean; create: (where: BranchWhere) => void; cancel: () => void }): MenuEntry[] {
  return groups(
    [
      { type: "item", value: "worktree", label: "Create in a new worktree", icon: a.where === "worktree" ? <IconCheck size={I} /> : undefined, disabled: !a.canCreate, onSelect: () => a.create("worktree") },
      { type: "item", value: "here", label: "Create and switch this checkout", icon: a.where === "here" ? <IconCheck size={I} /> : undefined, disabled: !a.canCreate, onSelect: () => a.create("here") },
    ],
    [{ type: "item", value: "copy", label: "Copy branch name", onSelect: () => copyText(a.name, "branch name") }],
    [{ type: "item", value: "cancel", label: "Cancel", onSelect: a.cancel }],
  );
}


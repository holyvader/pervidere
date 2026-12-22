import { isAppBranch } from "@pervidere/schema/legacy";
import type { MenuEntry } from "@pervidere/design-system";
import { IconAgent, IconArrowDown, IconBranch, IconCopy, IconHistory, IconPreview, IconRescan } from "@pervidere/design-system/icons";
import { copyText, groups, I } from "../menus/elementMenu.tsx";
import { askClaudeAbout } from "../menus/textMenu.tsx";

/*
 * The top bar's branch picker (GitControls' BranchChip): the chip, its rows and its empty area.
 * Group order as every menu: navigate · the place's own actions · Copy · Ask Claude · destructive last.
 * Pure: the callbacks come from the chip, so the entries are unit tested (test/branchPickerMenus.test.ts).
 */

const item = (value: string, label: string, onSelect: () => void, more: Partial<Extract<MenuEntry, { type: "item" }>> = {}): MenuEntry => ({ type: "item", value, label, onSelect, ...more });
const copy = (entries: MenuEntry[]): MenuEntry => ({ type: "submenu", value: "copy", label: "Copy", icon: <IconCopy size={I} />, entries });

/** A remote branch's local twin: `origin/feat/x` → `feat/x` (what a checkout of it lands on). */
export const localTwin = (name: string, remote: boolean) => (remote ? name.slice(name.indexOf("/") + 1) : name);

export interface PickerRowMenu {
  /** As listed (`origin/release/1.0` for a remote-only branch). */
  name: string;
  remote: boolean;
  /** What's checked out now (null: detached). */
  current: string | null;
  /** Its newest commit is shown read-only right now. */
  viewing?: boolean;
  subject?: string;
  checkout: () => void;
  view: () => void;
  history: () => void;
  /** Back to the working tree (the checked-out row). */
  worktree: () => void;
}

/** A branch row: Check out (⏎) · View read-only · Show history │ Copy ▸ │ Ask Claude. The checked-out one: Show the working tree instead. */
export function pickerRowMenu(r: PickerRowMenu): MenuEntry[] {
  const twin = localTwin(r.name, r.remote);
  const isCurrent = r.current === twin;
  const thread = isAppBranch(twin);
  const checkout = isCurrent
    ? item("worktree", "Show the working tree", r.worktree, { icon: <IconBranch size={I} />, hint: "⏎" })
    : item("checkout", r.remote ? `Check out (as ${twin})` : "Check out", r.checkout, {
        icon: <IconBranch size={I} />,
        hint: thread ? "Claude thread" : "⏎",
        disabled: thread,
      });
  return groups(
    [
      checkout,
      item("view", "View read-only (newest commit)", r.view, { icon: <IconPreview size={I} />, disabled: !!r.viewing, ...(r.viewing ? { hint: "shown" } : {}) }),
      item("history", "Show history in the Git log", r.history, { icon: <IconHistory size={I} /> }),
    ],
    [copy([item("copy:name", "Branch name", () => copyText(r.name, "the branch name")), ...(r.remote ? [item("copy:local", "Local name", () => copyText(twin, "the local name"))] : []), ...(r.subject ? [item("copy:subject", "Last commit message", () => copyText(r.subject!, "the message"))] : [])])],
    [item("ask", "Ask Claude about this branch", () => askClaudeAbout(`the git branch ${r.name}${r.subject ? ` (newest commit: ${r.subject})` : ""}`), { icon: <IconAgent size={I} /> })],
  );
}

export interface PickerChipMenu {
  /** What the chip names (the checked-out branch, or the one viewed). */
  name: string;
  viewing: boolean;
  canFetch: boolean;
  canPull: boolean;
  open: () => void;
  worktree: () => void;
  /** Check out the branch being viewed (only while viewing). */
  checkoutViewed: () => void;
  fetch: () => void;
  pull: () => void;
  history: () => void;
}

/** The chip: Branches… · (viewing: Check out <it> · Back to the working tree) · Fetch · Update project │ Copy ▸ │ Show in ▸ Git log. */
export function pickerChipMenu(c: PickerChipMenu): MenuEntry[] {
  return groups(
    [item("open", "Branches…", c.open, { icon: <IconBranch size={I} /> }), ...(c.viewing ? [item("checkout-viewed", `Check out ${c.name}`, c.checkoutViewed), item("worktree", "Back to the working tree", c.worktree)] : [])],
    [item("fetch", "Fetch", c.fetch, { icon: <IconRescan size={I} />, disabled: !c.canFetch }), item("pull", "Update project", c.pull, { icon: <IconArrowDown size={I} />, disabled: !c.canPull })],
    [copy([item("copy:name", "Branch name", () => copyText(c.name, "the branch name"))]), { type: "submenu", value: "show-in", label: "Show in", entries: [item("show:git", "Git log", c.history, { icon: <IconHistory size={I} /> })] }],
  );
}

/** The picker's empty area (headers, gaps): Fetch · Update project │ Back to the working tree. */
export function pickerAreaMenu(c: Pick<PickerChipMenu, "canFetch" | "canPull" | "fetch" | "pull" | "worktree">): MenuEntry[] {
  return groups([item("worktree", "Show the working tree", c.worktree)], [item("fetch", "Fetch", c.fetch, { icon: <IconRescan size={I} />, disabled: !c.canFetch }), item("pull", "Update project", c.pull, { icon: <IconArrowDown size={I} />, disabled: !c.canPull })]);
}

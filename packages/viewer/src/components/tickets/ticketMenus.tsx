import type { MenuEntry } from "@pervidere/design-system";
import { IconClose, IconCopy, IconExternal, IconRescan, IconTicket } from "@pervidere/design-system/icons";
import type { BranchIssue } from "@pervidere/schema/plugins";
import { issueUrl } from "../../lib/pluginBridge.ts";
import { openInBrowser } from "../../lib/pluginLinks.ts";
import { copyText, groups, I, later } from "../menus/elementMenu.tsx";

/* The menus of attaching a ticket (picker, field), and the entries every place with a branch shares. */

const item = (value: string, label: string, onSelect: () => void, extra: Partial<Extract<MenuEntry, { type: "item" }>> = {}): MenuEntry => ({ type: "item", value, label, onSelect, ...extra });

/** "Attach a ticket…", or "Change ticket…" and "Detach ticket" for a branch that has one. */
export function attachEntries(issue: BranchIssue | undefined, a: { attach: () => void; detach: () => void }): MenuEntry[] {
  return [
    item("attach-ticket", issue ? "Change ticket…" : "Attach a ticket…", later(a.attach), { icon: <IconTicket size={I} /> }),
    ...(issue ? [item("detach-ticket", "Detach ticket", a.detach)] : []),
  ];
}

function linkEntries(issue: BranchIssue): { browser: MenuEntry[]; copy: MenuEntry[] } {
  const url = issueUrl(issue);
  return {
    browser: url ? [item("browser", `Open ${issue.kicker} in the browser`, () => openInBrowser(url), { icon: <IconExternal size={I} /> })] : [],
    copy: [item("copy:key", `Copy ${issue.kicker}`, () => copyText(issue.kicker, issue.kicker), { icon: <IconCopy size={I} /> }), ...(url ? [item("copy:link", "Copy the link", () => copyText(url, "the link"))] : [])],
  };
}

/** The picker: on a ticket, or its empty area. */
export function pickerMenu(o: { issue?: BranchIssue; attach?: () => void; label: string; query: string; clear: () => void; cancel: () => void }): MenuEntry[] {
  const l = o.issue && linkEntries(o.issue);
  return groups(
    l?.browser ?? [],
    [...(o.issue && o.attach ? [item("attach", o.label, o.attach, { icon: <IconTicket size={I} />, hint: "⏎" })] : []), ...(o.query ? [item("clear", "Clear the search", o.clear, { icon: <IconRescan size={I} /> })] : [])],
    l?.copy ?? [],
    [item("cancel", "Cancel", o.cancel, { hint: "Esc" })],
  );
}

/** The Ticket field of New worktree and New branch. */
export function fieldMenu(issue: BranchIssue | undefined, a: { pick: () => void; remove: () => void }): MenuEntry[] {
  const l = issue && linkEntries(issue);
  return groups(
    l?.browser ?? [],
    [item("pick", issue ? "Change ticket…" : "Attach a ticket…", later(a.pick), { icon: <IconTicket size={I} /> })],
    l?.copy ?? [],
    issue ? [item("remove", "Remove the ticket", a.remove, { icon: <IconClose size={I} /> })] : [],
  );
}

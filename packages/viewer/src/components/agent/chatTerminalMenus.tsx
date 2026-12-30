import type { MenuEntry } from "@pervidere/design-system";
import { IconAgent, IconCheck, IconClose, IconCopy, IconOpen, IconTerminal } from "@pervidere/design-system/icons";
import type { ProposedEdit, TerminalInfo } from "@pervidere/schema";
import { chatTerminalHooks } from "../../lib/agent.ts";
import { backToChat, openInTerminal } from "../../lib/chatTerminal.ts";
import { keyHint } from "../../lib/keymap.ts";
import type { TerminalLink } from "../../lib/terminalView.ts";
import { selectThread } from "../../lib/threads.ts";
import { copyText, groups, I } from "../menus/menuParts.ts";
import { linkItems, type TerminalActions, textItems } from "../terminal/terminalMenus.tsx";

export const DOCK_OFF = "Dock mode is for Chat: go back to it first";

const item = (value: string, label: string, onSelect: () => void, extra: Partial<Extract<MenuEntry, { type: "item" }>> = {}): MenuEntry => ({ type: "item", value, label, onSelect, ...extra });

/** A chat's way into its assistant's program, or back. */
export const modeEntries = (root: string, thread: string, busy: boolean): MenuEntry[] =>
  chatTerminalHooks.holds(root, thread)
    ? [item("chat", "Back to Chat", () => (selectThread(thread), backToChat(root, thread)), { icon: <IconAgent size={I} /> })]
    : [item("terminal", "Open in the terminal", () => (selectThread(thread), void openInTerminal(root, thread)), { icon: <IconTerminal size={I} />, disabled: busy })];

/** The program's screen: the link under the pointer · its waiting edit, Back to Chat · copy and paste. (No Ask: this is the one asked.) */
export function chatTerminalMenu(t: TerminalInfo, o: { link?: TerminalLink; selection: string }, a: Pick<TerminalActions, "openLink" | "copy" | "paste" | "selectAll"> & { review?: () => void; again?: () => void }): MenuEntry[] {
  const { root, thread, session } = t.assistant!;
  return groups(
    linkItems(o.link, a.openLink),
    [...(a.review ? [item("review", "Review the edit", a.review, { icon: <IconOpen size={I} /> })] : []), ...(a.again ? [item("again", "Start again", a.again)] : []), ...modeEntries(root, thread, false)],
    [...textItems(o.selection, t.exitCode !== undefined, a), item("copy-folder", "Copy folder path", () => copyText(t.cwd, "folder path")), ...(session ? [item("copy-session", "Copy conversation ID", () => copyText(session, "the conversation's ID"))] : [])],
  );
}

/** A proposed edit over the editor: the file · accept, later · copy · reject. */
export const editMenu = (edit: ProposedEdit, selection: string, a: { open: () => void; accept: () => void; later: () => void; reject: () => void }): MenuEntry[] =>
  groups(
    edit.isNew ? [] : [item("open", "Open the file", a.open, { icon: <IconOpen size={I} /> })],
    [item("accept", "Accept", a.accept, { icon: <IconCheck size={I} />, hint: keyHint("acceptEdit") }), item("later", "Answer later", a.later, { hint: "Esc" })],
    [...(selection ? [item("copy", "Copy", () => copyText(selection, "the selection"), { icon: <IconCopy size={I} /> })] : []), item("copy-path", "Copy path", () => copyText(edit.file, "the path"))],
    [item("reject", "Reject", a.reject, { icon: <IconClose size={I} /> })],
  );

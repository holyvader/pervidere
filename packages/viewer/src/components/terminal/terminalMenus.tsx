import type { MenuEntry } from "@pervidere/design-system";
import { IconAgent, IconClear, IconClose, IconCopy, IconExternal, IconOpen, IconPaste, IconPlus } from "@pervidere/design-system/icons";
import type { TerminalInfo } from "@pervidere/schema";
import { keyHint } from "../../lib/keymap.ts";
import type { TerminalLink } from "../../lib/terminalView.ts";
import { copyText, groups, I } from "../menus/menuParts.ts";
import { askClaudeAbout } from "../menus/textMenu.tsx";

/** What the menus do, as the panel's callbacks (so the entries are testable without a terminal). */
export interface TerminalActions {
  openLink: (l: TerminalLink) => void;
  copy: () => void;
  paste: () => void;
  selectAll: () => void;
  clear: () => void;
  open: () => void;
  close: (ids: string[]) => void;
}
const item = (value: string, label: string, onSelect: () => void, extra: Partial<Extract<MenuEntry, { type: "item" }>> = {}): MenuEntry => ({ type: "item", value, label, onSelect, ...extra });

const newItem = (a: TerminalActions) => item("new", "New terminal", a.open, { icon: <IconPlus size={I} />, hint: keyHint("newTerminal") });
const closeItem = (t: TerminalInfo, a: TerminalActions) => item("close", "Close terminal", () => a.close([t.id]), { icon: <IconClose size={I} /> });
const folderItem = (t: TerminalInfo) => item("copy-folder", "Copy folder path", () => copyText(t.cwd, "folder path"));

export const linkItems = (link: TerminalLink | undefined, open: TerminalActions["openLink"]): MenuEntry[] =>
  !link
    ? []
    : "url" in link
      ? [item("open-link", "Open link", () => open(link), { icon: <IconExternal size={I} /> }), item("copy-link", "Copy link", () => copyText(link.url, "link"))]
      : [item("open-link", "Open at line", () => open(link), { icon: <IconOpen size={I} /> }), item("copy-link", "Copy path:line", () => copyText(`${link.file}:${link.line}`, "path and line"))];
export const textItems = (selection: string, ended: boolean, a: Pick<TerminalActions, "copy" | "paste" | "selectAll">): MenuEntry[] => [
  item("copy", "Copy", a.copy, { icon: <IconCopy size={I} />, hint: keyHint("terminalCopy"), disabled: !selection }),
  item("paste", "Paste", a.paste, { icon: <IconPaste size={I} />, hint: keyHint("terminalPaste"), disabled: ended }),
  item("select-all", "Select all", a.selectAll),
];
const askItems = (selection: string): MenuEntry[] => (selection.trim() ? [item("ask", "Ask Claude about the selection", () => askClaudeAbout(selection.trim()), { icon: <IconAgent size={I} /> })] : []);
const clearItem = (clear: () => void) => item("clear", "Clear", clear, { icon: <IconClear size={I} />, hint: keyHint("terminalClear") || undefined });

/** A script's screen in the Scripts tab: the link under the pointer · its log · copy, paste · Ask Claude · clear. */
export const scriptScreenMenu = (ended: boolean, o: { link?: TerminalLink; selection: string }, a: Omit<TerminalActions, "open" | "close"> & { events: () => void }): MenuEntry[] =>
  groups(linkItems(o.link, a.openLink), [item("events", "Show as a log", a.events)], textItems(o.selection, ended, a), askItems(o.selection), [clearItem(a.clear)]);

/** The terminal's own menu: the link under the pointer · copy, paste · clear, new · Ask Claude · close. */
export function terminalMenu(t: TerminalInfo, o: { link?: TerminalLink; selection: string }, a: TerminalActions): MenuEntry[] {
  const { link, selection } = o;
  return groups(
    linkItems(link, a.openLink),
    [...textItems(selection, t.exitCode !== undefined, a), folderItem(t)],
    [newItem(a)],
    askItems(selection),
    [clearItem(a.clear), closeItem(t, a)],
  );
}

/** A terminal tab's menu. */
export function terminalTabMenu(t: TerminalInfo, own: readonly TerminalInfo[], a: TerminalActions): MenuEntry[] {
  const others = own.filter((x) => x.id !== t.id).map((x) => x.id);
  return groups([newItem(a)], [folderItem(t)], [closeItem(t, a), item("close-others", "Close other terminals", () => a.close(others), { disabled: !others.length })]);
}

/** The strip beside the tabs, and the tab with no terminal in it. */
export const terminalAreaMenu = (a: TerminalActions, hide: () => void): MenuEntry[] => groups([newItem(a)], [item("hide", "Minimize the panel", hide, { hint: keyHint("panel") })]);

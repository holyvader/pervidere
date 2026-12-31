import type { MenuEntry } from "@pervidere/design-system";
import { IconAgent, IconBell, IconClose, IconCopy, IconEvent, IconSettings, IconTrash } from "@pervidere/design-system/icons";
import { clearNotices, type FlowNotice, noticeText, openNotice, removeNotice } from "../../lib/flowNotices.ts";
import { useExplorer } from "../../store.ts";
import { copyText, groups, I } from "./menuParts.ts";
import { askClaudeAbout } from "./textMenu.tsx";

/*
 * What flows told you (lib/flowNotices.ts): the menu of its card, of a row in the list behind the status
 * bar's bell, and of the bell and the list's empty area.
 */

const open = (n: FlowNotice, run: () => void): MenuEntry => ({ type: "item", value: "open", label: n.chat ? "Open chat" : "Open run", icon: <IconEvent size={I} />, onSelect: run });
const words = (n: FlowNotice): MenuEntry[][] => [
  [{ type: "item", value: "copy", label: "Copy message", icon: <IconCopy size={I} />, onSelect: () => copyText(n.text.replaceAll("`", ""), "the message") }],
  [{ type: "item", value: "ask", label: "Ask Claude about this notification", icon: <IconAgent size={I} />, onSelect: () => askClaudeAbout(noticeText(n)) }],
];

/** The card's. `open`: left out when its run is on screen; `closeAll`: when more wait. */
export const flowNoticeEntries = (n: FlowNotice, on: { open?: () => void; close: () => void; closeAll?: () => void }): MenuEntry[] =>
  groups(on.open && [open(n, on.open)], ...words(n), [
    { type: "item", value: "close", label: "Close", icon: <IconClose size={I} />, onSelect: on.close },
    ...(on.closeAll ? [{ type: "item" as const, value: "close-all", label: "Close all", onSelect: on.closeAll }] : []),
  ]);

/** A row's in the list. */
export const notificationEntries = (n: FlowNotice): MenuEntry[] => groups([open(n, () => openNotice(n.id))], ...words(n), [{ type: "item", value: "remove", label: "Remove", icon: <IconTrash size={I} />, onSelect: () => removeNotice(n.id) }]);

/** The bell, and the list's empty area. */
export const notificationsAreaEntries = (list: FlowNotice[], show?: () => void): MenuEntry[] =>
  groups(
    show && [{ type: "item", value: "show", label: "Show notifications", icon: <IconBell size={I} />, onSelect: show }],
    [{ type: "item", value: "settings", label: "Notification settings…", icon: <IconSettings size={I} />, onSelect: () => useExplorer.getState().setSettingsOpen(true, "Assistants") }],
    [{ type: "item", value: "copy-all", label: "Copy all notifications", icon: <IconCopy size={I} />, disabled: !list.length, onSelect: () => copyText(list.map(noticeText).join("\n"), "the notifications") }],
    [{ type: "item", value: "clear", label: "Clear all notifications", icon: <IconTrash size={I} />, disabled: !list.length, onSelect: clearNotices }],
  );

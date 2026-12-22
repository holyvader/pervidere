import type { MenuEntry } from "@pervidere/design-system";
import { IconClear } from "@pervidere/design-system/icons";
import { keyHint } from "../../lib/keymap.ts";
import { eventMessage, eventStack, fieldText, firstAppFrame, type LogEvent } from "../../lib/logParse.ts";
import { copyText, groups } from "../menus/elementMenu.tsx";
import { askClaudeAbout, selectionGroup } from "../menus/textMenu.tsx";

/** What an event's menu acts with (the structured output passes its own state's actions). */
export interface LogEventActions {
  open?: (file: string, line: number, col?: number) => void;
  toggle?: () => void;
  expanded?: boolean;
  /** `key:value` into the filter box. */
  filterBy?: (term: string) => void;
  hideLike?: () => void;
  showRaw?: () => void;
  clear?: () => void;
  /** The field right-clicked (a chip), for Filter by. */
  field?: [string, string | number | boolean | null];
  selection?: string;
  /** No Ask Claude (a test, a place without the agent). */
  noClaude?: boolean;
}

/**
 * An output event's right-click menu (CLAUDE.md order): Open first app frame, Expand · Filter by
 * field, Hide lines like this · Copy ▸ message / JSON / stack / raw, Show in Raw · Ask Claude ·
 * Clear output.
 */
export function logEventMenu(e: LogEvent, a: LogEventActions): MenuEntry[] {
  const frame = e.kind === "json" || e.kind === "error" ? firstAppFrame(e.frames) : undefined;
  const site: { file: string; line: number; col?: number } | undefined = frame?.file && frame.line ? { file: frame.file, line: frame.line, ...(frame.col ? { col: frame.col } : {}) } : e.kind === "error" && e.reportedAt ? e.reportedAt : undefined;
  const expandable = e.kind !== "text";
  const stack = eventStack(e);
  const copies: MenuEntry[] = [
    { type: "item", value: "copy-message", label: "Message", onSelect: () => copyText(eventMessage(e), "the message") },
    ...(e.kind === "json" ? [{ type: "item" as const, value: "copy-json", label: "JSON", onSelect: () => copyText(JSON.stringify(e.json, null, 2), "the JSON") }] : []),
    ...(stack ? [{ type: "item" as const, value: "copy-stack", label: "Stack", onSelect: () => copyText(stack, "the stack") }] : []),
    { type: "item", value: "copy-raw", label: "Raw text", onSelect: () => copyText(e.raw, "the text") },
  ];
  const isError = e.level === "error" && e.kind !== "request";
  return groups(
    [
      ...(site && a.open ? [{ type: "item" as const, value: "open-frame", label: frame ? "Open first app frame" : "Open where it was reported", hint: `${site.file.split("/").pop()}:${site.line}`, onSelect: () => a.open!(site.file, site.line, site.col) }] : []),
      ...(expandable && a.toggle ? [{ type: "item" as const, value: "toggle", label: a.expanded ? "Collapse" : "Expand", onSelect: a.toggle }] : []),
    ],
    [
      ...(a.field && a.filterBy ? [{ type: "item" as const, value: "filter-field", label: `Filter by ${a.field[0]} = ${fieldText(a.field[1])}`, onSelect: () => a.filterBy!(`${a.field![0]}:${fieldText(a.field![1])}`) }] : []),
      ...(a.hideLike ? [{ type: "item" as const, value: "hide-like", label: "Hide lines like this", onSelect: a.hideLike }] : []),
    ],
    selectionGroup(a.selection ?? ""),
    [{ type: "submenu", value: "copy", label: "Copy", entries: copies }, ...(a.showRaw ? [{ type: "item" as const, value: "show-raw", label: "Show in Raw", onSelect: a.showRaw }] : [])],
    a.noClaude ? [] : [{ type: "item", value: "ask", label: isError ? "Ask Claude about this error" : "Ask Claude about this line", onSelect: () => askClaudeAbout(e.raw.length > 6000 ? `${e.raw.slice(0, 6000)}\n…` : e.raw) }],
    a.clear ? [{ type: "item", value: "clear", label: "Clear output", icon: <IconClear size={14} />, hint: keyHint("clearOutput"), onSelect: a.clear }] : [],
  );
}

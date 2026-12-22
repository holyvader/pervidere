import type { MenuEntry } from "@pervidere/design-system";
import { IconAgent, IconArrowDown, IconArrowUp, IconCopy, IconUndo } from "@pervidere/design-system/icons";
import type { QuickHunk } from "../../lib/quickDiff.ts";

export interface QuickDiffActions {
  /** Opens the peek on this change (the bar's menu when it isn't open there yet). */
  show?: () => void;
  step: (by: 1 | -1) => void;
  copyOld: () => void;
  ask: () => void;
  /** Undefined when the file can't be edited here. */
  revert?: () => void;
  close?: () => void;
}

export const KIND_LABEL: Record<QuickHunk["kind"], string> = { added: "Added", changed: "Changed", removed: "Removed" };
export const lineWord = (n: number) => `${n} line${n === 1 ? "" : "s"}`;

/** The menu of a change bar and of its peek: navigate · copy · Ask Claude · Revert last. */
export function quickDiffEntries(hunk: QuickHunk, count: number, a: QuickDiffActions): MenuEntry[] {
  const nav: MenuEntry[] = [
    ...(a.show ? [{ type: "item" as const, value: "qd-show", label: "Show change", onSelect: a.show }] : []),
    { type: "item", value: "qd-prev", label: "Previous change", icon: <IconArrowUp size={14} />, disabled: count < 2, onSelect: () => a.step(-1) },
    { type: "item", value: "qd-next", label: "Next change", icon: <IconArrowDown size={14} />, disabled: count < 2, onSelect: () => a.step(1) },
    ...(a.close ? [{ type: "item" as const, value: "qd-close", label: "Close", hint: "Esc", onSelect: a.close }] : []),
  ];
  const copy: MenuEntry[] = [{ type: "item", value: "qd-copy", label: "Copy old text", icon: <IconCopy size={14} />, disabled: !hunk.oldLines.length, onSelect: a.copyOld }];
  const ask: MenuEntry[] = [{ type: "item", value: "qd-ask", label: "Ask Claude about this change", icon: <IconAgent size={14} />, onSelect: a.ask }];
  const revert: MenuEntry[] = [{ type: "item", value: "qd-revert", label: "Revert this change", icon: <IconUndo size={14} />, disabled: !a.revert, onSelect: () => a.revert?.() }];
  return [nav, copy, ask, revert].flatMap((g, i) => (i ? [{ type: "separator" as const, value: `qd-sep${i}` }, ...g] : g));
}


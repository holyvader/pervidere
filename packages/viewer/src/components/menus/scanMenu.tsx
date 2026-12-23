import type { MenuEntry } from "@pervidere/design-system";
import { IconAgent, IconClose, IconCopy, IconRescan } from "@pervidere/design-system/icons";
import { scanOutcome, scanTitle } from "../../lib/scanProgress.ts";
import type { ScanState } from "../../store.ts";
import { copyText, groups, I } from "./elementMenu.tsx";
import { pathCopySubmenu, revealEntries } from "./fileMenu.tsx";
import { askClaudeAbout } from "./textMenu.tsx";

export interface ScanMenuActions {
  /** Opens the popover (the status bar's item only). */
  show?: () => void;
  retry: () => void;
  cancel: () => void;
  dismiss: () => void;
}

const item = (value: string, label: string, onSelect: () => void, extra: Partial<Extract<MenuEntry, { type: "item" }>> = {}): MenuEntry => ({ type: "item", value, label, onSelect, ...extra });

/** Reading a project, in the status bar and its popover: show · try again │ copy and reveal │ Ask Claude (a failure) │ Cancel or Dismiss. */
export function scanMenuEntries(scan: ScanState, a: ScanMenuActions): MenuEntry[] {
  const running = scanOutcome(scan) === "running";
  const why = [scanTitle(scan), scan.message].filter(Boolean).join("\n");
  return groups(
    [...(a.show ? [item("show", running ? "Show the steps" : "Show why", a.show)] : []), ...(running ? [] : [item("retry", "Try again", a.retry, { icon: <IconRescan size={I} /> })])],
    [...(scan.message ? [item("copy-why", "Copy the message", () => copyText(why, "the message"), { icon: <IconCopy size={I} /> })] : []), pathCopySubmenu(scan.path, { root: scan.path }), ...revealEntries(scan.path, scan.path)],
    scan.message ? [item("ask", "Ask Claude about this", () => askClaudeAbout(why), { icon: <IconAgent size={I} /> })] : [],
    [running ? item("cancel", "Cancel reading", a.cancel, { icon: <IconClose size={I} /> }) : item("dismiss", "Dismiss", a.dismiss, { icon: <IconClose size={I} /> })],
  );
}

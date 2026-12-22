import type { MenuEntry } from "@pervidere/design-system";
import type { CoverageSnapshotInfo } from "@pervidere/schema/coverage";
import { create } from "zustand";
import { copyText } from "../menus/elementMenu.tsx";

/*
 * The name of a kept run (F11 AC 7): "Keep as a baseline…" and "Rename…" in the run picker ask here,
 * inside the app (never window.prompt). The server takes 1–40 characters, no control characters.
 */
export const RUN_NAME_MAX = 40;
export const useRenameRun = create<{ run?: CoverageSnapshotInfo }>(() => ({}));
export const askRunName = (run: CoverageSnapshotInfo) => useRenameRun.setState({ run });
export const closeRunName = () => useRenameRun.setState({ run: undefined });

/** What the server will take: trimmed, 1–40 characters, no control characters; undefined when it won't. */
export function runNameOk(name: string): string | undefined {
  const t = name.trim();
  const control = [...t].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127);
  return t && t.length <= RUN_NAME_MAX && !control ? t : undefined;
}

/** The dialog's menu: Keep / Rename · Cancel │ Copy the name. */
export function renameRunMenu(name: string, save: () => void, pinned: boolean): MenuEntry[] {
  return [
    { type: "item", value: "save", label: pinned ? "Rename" : "Keep as a baseline", onSelect: save, disabled: !runNameOk(name) },
    { type: "item", value: "cancel", label: "Cancel", onSelect: closeRunName },
    { type: "separator" },
    { type: "item", value: "copy", label: "Copy the name", onSelect: () => copyText(name, "the name"), disabled: !name },
  ];
}


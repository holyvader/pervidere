import type { MenuEntry } from "@pervidere/design-system";
import { IconAgent, IconCodeDiff, IconCommit, IconCopy, IconOpen, IconPush, IconRescan, IconViewDiagram } from "@pervidere/design-system/icons";
import type { GitStatusFile } from "@pervidere/schema";
import type { ReactNode } from "react";
import { keyHint } from "../../lib/keymap.ts";
import { copyText, groups, I } from "../menus/elementMenu.tsx";
import { pathCopySubmenu, revealEntries } from "../menus/fileMenu.tsx";

/*
 * The Commit dialog's right-click menus (CLAUDE.md: every surface has one), in the standing group
 * order: navigate · the place's own actions · copy and reveal · Ask Claude (here: Claude writes the
 * message) · destructive last (none: nothing here deletes). Pure builders over the dialog's actions,
 * tested in test/commitDialog.test.ts.
 */

export interface CommitMenuActions {
  /** Ticked files / all files. */
  ticked: number;
  total: number;
  busy: boolean;
  hooks: boolean;
  commit: () => void;
  commitPush: () => void;
  generate: () => void;
  tickAll: (on: boolean, paths?: string[]) => void;
  setHooks: (on: boolean) => void;
  refresh: () => void;
  /** Leaves the dialog for the All changes window. */
  allChanges: () => void;
  close: () => void;
}

const it = (value: string, label: string, onSelect: () => void, o: { icon?: ReactNode; disabled?: boolean; hint?: string } = {}): MenuEntry => ({ type: "item", value, label, onSelect, ...o });

/** The window's own menu (empty space, the bar, the status line). */
export function commitWindowMenu(a: CommitMenuActions): MenuEntry[] {
  const cant = a.busy || !a.ticked;
  return groups(
    [it("all-changes", "Show in All changes", a.allChanges, { icon: <IconViewDiagram size={I} /> })],
    [
      it("commit", a.ticked ? `Commit ${a.ticked === 1 ? "1 file" : `${a.ticked} files`}` : "Commit", a.commit, { icon: <IconCommit size={I} />, disabled: cant, hint: keyHint("commit") }),
      it("commit-push", "Commit and push", a.commitPush, { icon: <IconPush size={I} />, disabled: cant, hint: keyHint("commitPush") }),
      it("tick-all", "Tick every file", () => a.tickAll(true), { disabled: a.ticked === a.total }),
      it("untick-all", "Untick every file", () => a.tickAll(false), { disabled: !a.ticked }),
      it("hooks", a.hooks ? "Don't run git hooks" : "Run git hooks", () => a.setHooks(!a.hooks)),
      it("refresh", "Refresh the changes", a.refresh, { icon: <IconRescan size={I} />, disabled: a.busy }),
    ],
    [it("generate", "Write the message with Claude", a.generate, { icon: <IconAgent size={I} />, disabled: cant })],
    [it("close", "Close", a.close)],
  );
}

/** A file row: its diff, tick, tick only it, copy / reveal, open in Code (leaves the dialog). */
export function commitFileMenu(f: GitStatusFile, o: { ticked: boolean; showDiff: () => void; toggle: () => void; only: () => void; openInCode?: () => void }): MenuEntry[] {
  const gone = f.status === "deleted";
  return groups(
    [it("diff", "Show diff", o.showDiff, { icon: <IconCodeDiff size={I} /> }), ...(o.openInCode && !gone ? [it("open", "Open in Code", o.openInCode, { icon: <IconOpen size={I} /> })] : [])],
    [it("tick", o.ticked ? "Untick" : "Tick", o.toggle), it("only", "Tick only this file", o.only)],
    [pathCopySubmenu(f.path), ...(f.from ? [it("copy-from", "Copy the old path", () => copyText(f.from!, "the old path"), { icon: <IconCopy size={I} /> })] : []), ...(gone ? [] : revealEntries(f.path))],
  );
}

/** A folder heading: tick / untick its files, copy their paths. */
export function commitFolderMenu(dir: string, paths: string[], o: { tickAll: (on: boolean, paths?: string[]) => void }): MenuEntry[] {
  const n = paths.length;
  return groups(
    [it("tick-these", `Tick these ${n}`, () => o.tickAll(true, paths)), it("untick-these", "Untick these", () => o.tickAll(false, paths))],
    [it("copy-paths", "Copy paths", () => copyText(paths.join("\n"), `${n} paths`), { icon: <IconCopy size={I} /> }), ...(dir ? [it("copy-dir", "Copy folder path", () => copyText(dir, "the folder path"))] : [])],
  );
}

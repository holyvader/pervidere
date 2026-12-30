import type { MenuEntry } from "@pervidere/design-system";
import { IconAgent, IconCodeDiff, IconCommit, IconContracts, IconCopy, IconOpen, IconPlay, IconPush, IconRescan, IconViewDiagram } from "@pervidere/design-system/icons";
import type { GitStatusFile } from "@pervidere/schema";
import type { ReactNode } from "react";
import type { CommitContracts } from "../../lib/commitContracts.ts";
import { askText } from "../../lib/contractsView.ts";
import { keyHint } from "../../lib/keymap.ts";
import { pathCopySubmenu, revealEntries } from "../menus/fileMenu.tsx";
import { filesListMenu } from "../gitlog/gitLogMenus.tsx";
import { copyText, groups, I } from "../menus/menuParts.ts";
import { askClaudeAbout } from "../menus/textMenu.tsx";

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

/** A folder, or the bar over the list: tick / untick its files, the list as a tree or flat, copy their paths. */
export function commitFolderMenu(dir: string, paths: string[], o: { tickAll: (on: boolean, paths?: string[]) => void; listing?: Parameters<typeof filesListMenu>[0] }): MenuEntry[] {
  const n = paths.length;
  return groups(
    [it("tick-these", `Tick these ${n}`, () => o.tickAll(true, paths)), it("untick-these", "Untick these", () => o.tickAll(false, paths))],
    o.listing ? filesListMenu(o.listing) : [],
    [it("copy-paths", "Copy paths", () => copyText(paths.join("\n"), `${n} paths`), { icon: <IconCopy size={I} /> }), ...(dir ? [it("copy-dir", "Copy folder path", () => copyText(dir, "the folder path"))] : [])],
  );
}

/** The line about contracts: see them, test or read them again, copy, have the broken ones fixed. */
export function commitContractsMenu(c: CommitContracts, a: { show: () => void; run: () => void; again: () => void; running: boolean }): MenuEntry[] {
  const testable = c.lines.filter((l) => l.line.tests.length);
  return groups(
    [it("contracts-show", "Show in Contracts", a.show, { icon: <IconContracts size={I} /> })],
    [...(testable.length ? [it("contracts-run", "Run their tests", a.run, { icon: <IconPlay size={I} />, disabled: a.running })] : []), it("contracts-again", "Check again", a.again, { icon: <IconRescan size={I} /> })],
    [it("contracts-copy", "Copy", () => copyText([c.text, ...c.lines.map((l) => `${l.line.id} ${l.line.text}`)].join("\n"), "the text"), { icon: <IconCopy size={I} /> })],
    c.kind === "broken" && [it("contracts-ask", "Ask Claude to fix", () => askClaudeAbout(c.lines.map(askText).join("\n\n")), { icon: <IconAgent size={I} /> })],
  );
}

import type { MenuEntry } from "@pervidere/design-system";
import { IconAgent, IconCheck, IconCodeDiff, IconContracts, IconCopy, IconOpen, IconUndo } from "@pervidere/design-system/icons";
import { aiName } from "../../lib/agent.ts";
import { checkAll, showContracts, useContracts } from "../../lib/contracts.ts";
import { acceptEdit, undoEdit } from "../../lib/contractsGuard.ts";
import { checkAsText, type ContractEdit, type ContractsItem, sendBackText, sentText, type SentContracts, type TurnFinding } from "../../lib/contractsTurn.ts";
import { folderName } from "../../lib/contractsView.ts";
import { openDiff } from "../../lib/gitStatus.ts";
import { pathCopySubmenu } from "../menus/fileMenu.tsx";
import { copyText, groups, I } from "../menus/menuParts.ts";
import { askClaudeAbout } from "../menus/textMenu.tsx";
import { openInCode } from "../tests/testsMenu.tsx";

/* Right-click menus of the contracts' parts in a conversation (ContractsCard.tsx). */

const item = (value: string, label: string, onSelect: () => void, extra: Partial<Extract<MenuEntry, { type: "item" }>> = {}): MenuEntry => ({ type: "item", value, label, onSelect, ...extra });
const folderOf = (file: string) => (file.startsWith(".contracts/") ? "" : file.slice(0, file.indexOf("/.contracts/")));

/** The line in the Contracts view (the contract file, when that view doesn't have it). */
export function showFinding(b: TurnFinding) {
  const has = useContracts.getState().info?.folders.some((f) => f.files.some((x) => x.file === b.file && x.lines.some((l) => l.id === b.id)));
  if (has) showContracts({ folder: folderOf(b.file), line: `${b.file}#${b.id}` });
  else openInCode(b.file, b.line);
}
export const showEdit = (e: ContractEdit) => (e.before === null ? openInCode(e.file) : openDiff(e.file));

export const sentMenu = (s: SentContracts): MenuEntry[] =>
  groups(s.folders.map((f) => item(`show:${f}`, `Show the contract of ${folderName(f)}`, () => showContracts({ folder: f }), { icon: <IconContracts size={I} /> })), [item("copy", "Copy", () => copyText(`${s.folders.map(folderName).join(", ")}: ${sentText(s)}, about ${s.tokens} tokens`, "the text"), { icon: <IconCopy size={I} /> })]);

export const findingMenu = (b: TurnFinding): MenuEntry[] =>
  groups(
    [item("show-line", "Show in Contracts", () => showFinding(b), { icon: <IconContracts size={I} /> }), item("open-line", "Open in the contract", () => openInCode(b.file, b.line), { icon: <IconOpen size={I} /> })],
    [item("copy-finding", "Copy the text", () => copyText([`${b.id} ${b.text}`, ...b.why].join("\n"), "the text"), { icon: <IconCopy size={I} /> }), pathCopySubmenu(b.file, { line: b.line })],
    [item("ask-finding", "Ask Claude to fix", () => askClaudeAbout(sendBackText([b])), { icon: <IconAgent size={I} /> })],
  );

export const editMenu = (e: ContractEdit, id: string, readOnly: boolean): MenuEntry[] =>
  groups(
    [item("show-edit", e.before === null ? "Open the contract" : "Show the change", () => showEdit(e), { icon: <IconCodeDiff size={I} /> })],
    [pathCopySubmenu(e.file)],
    e.state === "waiting" && !readOnly && [item("accept", "Accept", () => acceptEdit(e.file, id), { icon: <IconCheck size={I} /> }), item("undo", e.before === null ? "Delete it" : "Put it back", () => void undoEdit(e, id), { icon: <IconUndo size={I} /> })],
  );

export const contractsItemMenu = (it: ContractsItem, readOnly: boolean): MenuEntry[] =>
  groups(
    [item("show", "Show Contracts", () => showContracts(it.broken[0] ? { folder: folderOf(it.broken[0].file) } : undefined), { icon: <IconContracts size={I} /> })],
    !readOnly && !!it.failed && [item("check-now", "Check all contracts now", () => (showContracts(), void checkAll()), { icon: <IconCheck size={I} /> })],
    [item("copy", "Copy the check", () => copyText(checkAsText(it, aiName()), "the check"), { icon: <IconCopy size={I} /> })],
    !readOnly && it.broken.length > 0 && !it.sent && [item("ask", "Ask Claude to try again", () => askClaudeAbout(sendBackText(it.broken)), { icon: <IconAgent size={I} /> })],
  );

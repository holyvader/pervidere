import type { MenuEntry } from "@pervidere/design-system";
import { IconAgent, IconContracts, IconCopy, IconOpen, IconPlay, IconPlus, IconRescan, IconTag, IconTicket } from "@pervidere/design-system/icons";
import { toldText, type ContractFile, type ContractNote, type ContractProblem, type TestProof, type Violation } from "@pervidere/schema/contracts";
import { checkAll, createContract, loadContracts, pickFolder, pickLine, hasTicket, listBy, moveReasons, pickTag, recordKnown, runLines, searchFor, showContracts, showLine, type Tagging, useContracts, contractViews } from "../../lib/contracts.ts";
import { openInBrowser } from "../../lib/pluginLinks.ts";
import { askTagsText, askText, askWhyText, checkText, evidence, type FolderView, type FileContracts, folderName, type LineView, type TagGroup, type TaggedContract, withReasonsInline, type CantRun } from "../../lib/contractsView.ts";
import { closeDraft, dropDraft, saveDraft, tickFile, useContractsDraft, writeContracts } from "../../lib/contractsDraft.ts";
import { canChangeFiles } from "../../lib/fileOps.ts";
import { installRunner, setTestsTab, showTests, useTests } from "../../lib/tests.ts";
import { useExplorer } from "../../store.ts";
import { pathCopySubmenu, revealEntries } from "../menus/fileMenu.tsx";
import { copyText, groups, I } from "../menus/menuParts.ts";
import { askClaudeAbout } from "../menus/textMenu.tsx";
import { openInCode } from "../tests/testsMenu.tsx";

/*
 * The Contracts view's right-click menus, in the group order of CLAUDE.md: navigate · own actions ·
 * copy / reveal · Ask Claude.
 */

const item = (value: string, label: string, onSelect: () => void, extra: Partial<Extract<MenuEntry, { type: "item" }>> = {}): MenuEntry => ({ type: "item", value, label, onSelect, ...extra });
const testsBusy = () => useTests.getState().run?.status === "running";

/** What a line says, as it goes to the clipboard. */
export const lineText = (v: LineView) => [`${v.line.id} ${v.line.text}`, ...(v.line.steps ?? []), ...(v.line.checks ?? []).map(checkText), ...toldText(v.line)].join("\n");

/** Every new import violation can be written down (a rule of a folder above is written where it lives). */
export const canRecord = (v: LineView) => canChangeFiles() && v.proof.violations.some((x) => !x.known);

/** Nobody wrote down why, and it can be: in the contract's own folder, by an assistant. */
export const canAskWhy = (v: LineView) => canChangeFiles() && !v.exempt && v.from === undefined && !v.line.because;

export const openLine = (v: LineView) => openInCode(v.file, v.line.line);

export const tagContract = (f: ContractFile) => useContracts.setState({ tagging: { file: f.file, title: f.title, tags: f.tags ?? [] } satisfies Tagging });
export const tagLine = (v: LineView) => useContracts.setState({ tagging: { file: v.file, title: `${v.line.id} ${v.line.text}`, tags: v.line.tags ?? [], id: v.line.id, line: v.line.line } satisfies Tagging });
const tagIcon = { icon: <IconTag size={I} /> };
const tagsEntry = (f: ContractFile, label = "Tags…"): MenuEntry[] => (canChangeFiles() ? [item(`tags:${f.file}`, label, () => tagContract(f), tagIcon)] : []);

export async function newContract(dir: string) {
  const file = await createContract(dir);
  if (file) openInCode(file);
}

/** Named for the assistant in use, and gone without one (lib/assistantMenus.ts). */
const writeEntry = (label: string, dir?: string): MenuEntry[] => (canChangeFiles() ? [item("write", label, () => writeContracts(dir), { icon: <IconAgent size={I} /> })] : []);

/** The view's own entries, on its empty space and the status bar's item. */
export function areaMenu(): MenuEntry[] {
  const { info, checking } = useContracts.getState();
  const shown = useExplorer.getState().pluginSpace?.view === "contracts";
  const { list } = useContracts.getState();
  return groups(
    !shown && [item("show-contracts", "Show Contracts", () => showContracts(), { icon: <IconContracts size={I} /> })],
    [
      item("check-all", "Check all", () => void checkAll(), { icon: <IconPlay size={I} />, disabled: !info?.folders.length || !!checking || testsBusy() }),
      item("refresh", "Read the contracts again", () => void loadContracts(), { icon: <IconRescan size={I} /> }),
      ...(canChangeFiles() && !info?.folders.some((f) => !f.dir) ? [item("new-root", "New contract for the whole project", () => void newContract(""), { icon: <IconPlus size={I} /> })] : []),
      ...(shown && info?.folders.length ? [item("list-by", list === "tags" ? "List by folder" : "List by tag", () => listBy(list === "tags" ? "folders" : "tags"), tagIcon)] : []),
    ],
    [...writeEntry("Write contracts with Claude"), ...(canChangeFiles() && info?.folders.length ? [item("ask-tags", "Ask Claude to tag the contracts", () => askClaudeAbout(askTagsText(contractViews())), { icon: <IconAgent size={I} /> })] : [])],
  );
}

export function folderMenu(v: FolderView): MenuEntry[] {
  const lines = v.files.flatMap((f) => f.lines);
  const tested = lines.filter((l) => l.line.tests.length);
  const inline = withReasonsInline(v);
  return groups(
    [item("show-folder", "Show contract", () => showContracts({ folder: v.folder.dir }), { icon: <IconContracts size={I} /> }), ...v.files.map(({ file }) => item(`open:${file.file}`, `Open ${file.file.split("/").pop()}`, () => openInCode(file.file), { icon: <IconOpen size={I} /> }))],
    [item("run-folder", "Run its tests", () => void runLines(tested), { icon: <IconPlay size={I} />, disabled: !tested.length || testsBusy() }), ...(canChangeFiles() && inline.length ? [item("move-reasons", "Move the reasons to their own file", () => void moveReasons(inline))] : []), ...v.files.flatMap(({ file }) => tagsEntry(file, v.files.length > 1 ? `Tags of ${file.title}…` : "Tags…"))],
    [pathCopySubmenu(v.folder.dir || "."), ...revealEntries(v.folder.dir || ".")],
    writeEntry("Write more of its contracts with Claude", v.folder.dir),
  );
}

export function lineMenu(v: LineView): MenuEntry[] {
  return groups(
    [
      item("open-line", "Open in the contract", () => openLine(v), { icon: <IconOpen size={I} /> }),
      ...(v.line.why ? [item("open-why", "Open its reason", () => openInCode(v.line.why!.file, v.line.why!.line), { icon: <IconOpen size={I} /> })] : []),
      ...v.line.tests.map((t) => item(`test:${t.id}`, `Open test in ${t.file.split("/").pop()}${t.line ? `:${t.line}` : ""}`, () => openInCode(t.file, t.line), { icon: <IconOpen size={I} /> })),
      ...(v.from !== undefined ? [item("show-from", `Show in ${folderName(v.from)}`, () => (pickFolder(v.from!), pickLine(`${v.file}#${v.line.id}`)), { icon: <IconContracts size={I} /> })] : []),
    ],
    [
      ...(v.line.tests.length ? [item("run-line", v.line.tests.length === 1 ? "Run its test" : "Run its tests", () => void runLines([v]), { icon: <IconPlay size={I} />, disabled: testsBusy() })] : []),
      ...(canRecord(v) ? [item("record-known", "Record as known", () => void recordKnown(v))] : []),
      ...(canChangeFiles() && v.from === undefined ? [item("tag-line", "Tags…", () => tagLine(v), tagIcon)] : []),
    ],
    [
      {
        type: "submenu",
        value: "copy",
        label: "Copy",
        icon: <IconCopy size={I} />,
        entries: [
          item("copy-id", "ID", () => copyText(v.line.id, "the ID")),
          item("copy-text", "Text", () => copyText(lineText(v), "the text")),
          item("copy-proof", "Proof", () => copyText(evidence(v), "the proof")),
          item("copy-place", "Path:line", () => copyText(`${v.file}:${v.line.line}`, "path and line")),
        ],
      },
    ],
    [
      ...(!v.exempt && (v.state === "broken" || (v.state === "noproof" && !v.line.checks)) ? [item("ask-line", v.state === "broken" ? "Ask Claude to fix" : "Ask Claude to write the test", () => askClaudeAbout(askText(v)), { icon: <IconAgent size={I} /> })] : []),
      ...(canAskWhy(v) ? [item("ask-why", "Ask Claude to write down why", () => askClaudeAbout(askWhyText(v)), { icon: <IconAgent size={I} /> })] : []),
    ],
  );
}

/** A tag: in the list, over its lines, on a contract or a line. */
export function tagMenu(g: Pick<TagGroup, "key" | "name"> & Partial<TagGroup>): MenuEntry[] {
  const tested = (g.contracts ?? []).flatMap((c) => c.lines).filter((l) => l.line.tests.length);
  return groups(
    [item("show-tag", g.key ? `Show ${g.name}` : "Show what has no tag", () => pickTag(g.key), tagIcon)],
    !!g.contracts && [item("run-tag", "Run its tests", () => void runLines(tested), { icon: <IconPlay size={I} />, disabled: !tested.length || testsBusy() })],
    !!g.key && [item("copy-tag", "Copy the tag", () => copyText(g.name, "the tag"), { icon: <IconCopy size={I} /> })],
  );
}
/** One contract: its row under a tag, its title. */
export function contractMenu({ dir, file, lines }: TaggedContract): MenuEntry[] {
  const tested = lines.filter((l) => l.line.tests.length);
  return groups(
    [item("open-contract", `Open ${file.file.split("/").pop()}`, () => openInCode(file.file), { icon: <IconOpen size={I} /> }), item("show-folder", `Show ${folderName(dir)}`, () => (listBy("folders"), pickFolder(dir)), { icon: <IconContracts size={I} /> })],
    [item("run-contract", "Run its tests", () => void runLines(tested), { icon: <IconPlay size={I} />, disabled: !tested.length || testsBusy() }), ...tagsEntry(file)],
    [pathCopySubmenu(file.file), ...revealEntries(file.file)],
  );
}

/** A ticket's entry elsewhere (the chat, the branch's ticket): the lines that came from it, when there are any. */
export function ticketLinesEntry(key: string): MenuEntry[] {
  return hasTicket(key) ? [item("contract-lines", "Show its contract lines", () => showLinesOf(key), { icon: <IconContracts size={I} /> })] : [];
}
export function showLinesOf(key: string) {
  closeDraft();
  showContracts();
  searchFor(key);
}

/** A ticket no tracker in the app opens. */
export function ticketNoteMenu(t: string, url?: string): MenuEntry[] {
  return groups(!!url && [item("open-browser", "Open in browser", () => openInBrowser(url), { icon: <IconTicket size={I} /> })], ticketLinesEntry(t), [item("copy-key", "Copy number", () => copyText(t, "the number"), { icon: <IconCopy size={I} /> }), ...(url ? [item("copy-link", "Copy link", () => copyText(url, "the link"))] : [])]);
}

export function testMenu(t: TestProof): MenuEntry[] {
  return groups(
    [item("open-test", "Open test", () => openInCode(t.test.file, t.failedLine ?? t.test.line), { icon: <IconOpen size={I} /> }), item("show-in-tests", "Show in Tests", () => showTests(t.test.id))],
    [pathCopySubmenu(t.test.file, t.test.line ? { line: t.test.line } : {}), ...(t.message ? [item("copy-message", "Copy the message", () => copyText(t.message!, "the message"))] : []), ...revealEntries(t.test.file)],
  );
}

/** What the last run printed. */
export const showOutput = () => (setTestsTab("output"), showTests());

/** A reason why tests couldn't run, over the list. */
export function cantRunMenu(r: CantRun): MenuEntry[] {
  return groups(
    [item("show-output", "Show output", showOutput, { icon: <IconOpen size={I} /> })],
    r.install && [item("install", "Install packages", installRunner)],
    [item("copy-message", "Copy the message", () => copyText(r.message, "the message"), { icon: <IconCopy size={I} /> })],
    [item("ask-cant-run", "Ask Claude to fix", () => askClaudeAbout(`${r.tests === 1 ? "A test" : `${r.tests} tests`} couldn't run. Please find out why and put it right:\n${r.message}`), { icon: <IconAgent size={I} /> })],
  );
}

/** A rule from beside the code: to its contract first, then what it offers there. */
export function lineInCodeMenu(v: LineView): MenuEntry[] {
  return [item("show-line", "Show in Contracts", () => showLine(v), { icon: <IconContracts size={I} /> }), ...lineMenu(v).filter((e) => !(e.type === "item" && e.value === "show-from"))];
}
/** A broken import rule, under the import. */
export const breakMenu = lineInCodeMenu;
/** What a file's contracts are, on the file's own line in Code. */
export function fileContractsMenu(f: FileContracts, file: string): MenuEntry[] {
  const tested = f.about.filter((l) => l.line.tests.length);
  return groups(
    [item("show-contract", `Show the contract of ${folderName(f.dir).replace("Whole", "the whole")}`, () => (listBy("folders"), showContracts({ folder: f.dir })), { icon: <IconContracts size={I} /> })],
    [item("run-file", "Run the tests of this file's lines", () => void runLines(tested), { icon: <IconPlay size={I} />, disabled: !tested.length || testsBusy() })],
    [pathCopySubmenu(file)],
  );
}

export function violationMenu(v: Violation): MenuEntry[] {
  return groups([item("open-import", "Open the import", () => openInCode(v.from, v.line), { icon: <IconOpen size={I} /> })], [pathCopySubmenu(v.from, { line: v.line }), ...revealEntries(v.from)]);
}

export function noteMenu(n: ContractNote): MenuEntry[] {
  return groups([item("open-note", "Open", () => openInCode(n.file), { icon: <IconOpen size={I} /> })], [pathCopySubmenu(n.file), ...revealEntries(n.file)]);
}

export function problemMenu(p: ContractProblem): MenuEntry[] {
  return groups([item("open-problem", "Open in the contract", () => openInCode(p.file, p.line), { icon: <IconOpen size={I} /> })], [item("copy-problem", "Copy the message", () => copyText(p.message, "the message"), { icon: <IconCopy size={I} /> }), pathCopySubmenu(p.file, { line: p.line })]);
}

/** A folder's entry in the Files tree: its contract, or a first one. */
export function folderContractEntry(dir: string): MenuEntry[] {
  const has = useContracts.getState().info?.folders.some((f) => f.dir === dir);
  if (has) return [item("show-contract", "Show contract", () => showContracts({ folder: dir }), { icon: <IconContracts size={I} /> })];
  if (!canChangeFiles() || dir.split("/").includes(".contracts")) return [];
  return [item("new-contract", "New contract", () => void newContract(dir), { icon: <IconContracts size={I} /> }), ...writeEntry("Write its contract with Claude", dir)];
}

/** Write contracts' own page, and the side panel's line about it. */
export function draftMenu(): MenuEntry[] {
  const { open, draft, busy } = useContractsDraft.getState();
  return groups(
    [open ? item("back", "Back to the contracts", closeDraft, { icon: <IconContracts size={I} /> }) : item("show-draft", "Show them", () => writeContracts(), { icon: <IconContracts size={I} /> })],
    draft?.state === "ready" && [item("save-draft", "Save the ticked ones", () => void saveDraft(), { disabled: busy })],
    !!draft && [item("drop-draft", draft.state === "working" ? "Stop" : draft.state === "ready" ? "Discard" : "Try again", () => void dropDraft(), { disabled: busy })],
  );
}
const textOf = (f: ContractFile, rows: readonly LineView[]) => [f.title, f.intro ?? "", ...rows.map(lineText)].filter(Boolean).join("\n");
export const draftFileMenu = (f: ContractFile, rows: readonly LineView[], on: boolean): MenuEntry[] =>
  groups([item("tick", on ? "Leave it out" : "Save it too", () => tickFile(f.file, !on))], [item("copy-file", "Copy its lines", () => copyText(textOf(f, rows), "the lines"), { icon: <IconCopy size={I} /> }), item("copy-place", "Copy its path", () => copyText(f.file, "the path"))]);
export function draftLineMenu(l: LineView): MenuEntry[] {
  return groups(
    l.proof.violations.length > 0 && l.proof.violations.slice(0, 5).map((v, i) => item(`import:${i}`, `Open ${v.from.split("/").pop()}:${v.line}`, () => openInCode(v.from, v.line), { icon: <IconOpen size={I} /> })),
    [item("copy-line", "Copy the line", () => copyText(lineText(l), "the line"), { icon: <IconCopy size={I} /> }), item("copy-id", "Copy the ID", () => copyText(l.line.id, "the ID"))],
  );
}

import type { MenuEntry } from "@pervidere/design-system";
import { IconAgent, IconChevronDown, IconChevronRight, IconChevronsDown, IconChevronsUp, IconCommit, IconCopy, IconDiff, IconGitGraph, IconPullRequest, IconUser } from "@pervidere/design-system/icons";
import type { GitBlameCommit, GitRequest } from "@pervidere/schema";
import { useAgent } from "../../lib/agent.ts";
import { blameApplies, blameOn, closeCommitPopover, openCommitPopover, showCommitDiff, showCommitForLine, showCommitInGit, toggleBlame, withGitRefs } from "../../lib/blame.ts";
import type { FoldActions } from "../../lib/codeUi.ts";
import { openCommitDialog } from "../../lib/commitDialog.ts";
import { showRequestChanges } from "../../lib/gitLogActions.ts";
import { useExplorer } from "../../store.ts";
import { copyText, groups, I, later } from "../menus/menuParts.ts";
import { askClaudeAbout } from "../menus/textMenu.tsx";

/*
 * Git blame's right-click menus (GT2): the line numbers', an annotation block's and the commit
 * popover's, in the shared order navigate · own actions · copy · Ask Claude. Tested in test/blame.test.ts.
 */

const item = (value: string, label: string, onSelect: () => void, more: Partial<Extract<MenuEntry, { type: "item" }>> = {}): MenuEntry => ({ type: "item", value, label, onSelect, ...more });
const copyMenu = (entries: MenuEntry[]): MenuEntry => ({ type: "submenu", value: "copy", label: "Copy", icon: <IconCopy size={I} />, entries });
const root = () => useExplorer.getState().snapshot?.rootDir ?? "";
const requestWord = (r: GitRequest) => (r.provider === "gitlab" ? `!${r.number}` : `#${r.number}`);

/** "Annotate with Git Blame" or "Close Annotations", by the file's state. */
export const annotateEntry = (file: string): MenuEntry =>
  blameOn(file) ? item("blame-close", "Close Annotations", () => toggleBlame(file, false), { icon: <IconUser size={I} /> }) : item("blame-annotate", "Annotate with Git Blame", () => toggleBlame(file, true), { icon: <IconUser size={I} /> });

/** The request a commit came with, opened in the Compare dialog (the Git log reads the refs first, for its base branch). */
export function openBlameRequest(r: GitRequest) {
  const dir = root();
  closeCommitPopover();
  if (dir) withGitRefs(dir, () => showRequestChanges(r));
}

/** A commit as Claude reads it, quoted into the message box. */
export function askAboutCommit(c: GitBlameCommit, file: string, line: number, request?: GitRequest) {
  const pr = request ? ` (${request.provider === "gitlab" ? "merge request" : "pull request"} ${requestWord(request)}${request.title ? ` “${request.title}”` : ""})` : "";
  askClaudeAbout(`Commit ${c.sha.slice(0, 8)} “${c.summary}” by ${c.author}, ${c.date.slice(0, 10)}${pr}: it last changed ${file} line ${line}. Why was it changed, and what did it change?`);
}

/** The line numbers' menu, and with `fold` the fold chevrons': folding, the line's commit and annotations (working tree in a repository), copy, Ask Claude. */
export function lineNumberMenu(p: { file: string; line: number; writable: boolean; at: { x: number; y: number }; fold?: FoldActions }): MenuEntry[] {
  const git = p.writable && blameApplies();
  const { fold } = p;
  return groups(
    fold
      ? [
          ...(fold.toggle ? [item("fold", fold.folded ? "Unfold" : "Fold", fold.toggle, { icon: fold.folded ? <IconChevronDown size={I} /> : <IconChevronRight size={I} /> })] : []),
          item("fold-all", "Fold All", fold.foldAll, { icon: <IconChevronsUp size={I} /> }),
          item("unfold-all", "Unfold All", fold.unfoldAll, { icon: <IconChevronsDown size={I} /> }),
        ]
      : [],
    git ? [item("blame-line", `Show commit for line ${p.line}`, later(() => void showCommitForLine(p.file, p.line, p.at)), { icon: <IconCommit size={I} /> })] : [],
    git ? [annotateEntry(p.file)] : [],
    [
      copyMenu([
        item("copy:line", "Path:line", () => copyText(`${p.file}:${p.line}`, "path and line"), { hint: `:${p.line}` }),
        item("copy:rel", "Relative path", () => copyText(p.file, "relative path")),
      ]),
    ],
    [item("ask", `Ask Claude about line ${p.line}`, () => useAgent.getState().attachLines(p.file, p.line, p.line), { icon: <IconAgent size={I} /> })],
  );
}

/** A commit's actions, shared by an annotation block and the popover. */
function commitEntries(c: GitBlameCommit, file: string, line: number, request: GitRequest | undefined, details: MenuEntry[]): MenuEntry[] {
  const dir = root();
  return groups(
    [
      ...details,
      item("show-commit", "Show Commit in Git Log", later(() => showCommitInGit(dir, c.sha)), { icon: <IconGitGraph size={I} /> }),
      item("show-diff", "Show Diff for This Commit", later(() => showCommitDiff(dir, c.sha)), { icon: <IconDiff size={I} /> }),
      ...(request ? [item("show-request", `Show ${requestWord(request)}'s Changes`, later(() => openBlameRequest(request)), { icon: <IconPullRequest size={I} /> })] : []),
    ],
    [annotateEntry(file)],
    [
      copyMenu([
        item("copy:sha", "Hash", () => copyText(c.sha, "the hash")),
        item("copy:short", "Short hash", () => copyText(c.sha.slice(0, 8), "the short hash")),
        item("copy:message", "Message", () => copyText(c.summary, "the message")),
        item("copy:author", "Author", () => copyText(c.email ? `${c.author} <${c.email}>` : c.author, "the author")),
        ...(request?.url ? [item("copy:request", `Link to ${requestWord(request)}`, () => copyText(request.url!, "the link"))] : []),
      ]),
    ],
    [item("ask", "Ask Claude about this change", () => askAboutCommit(c, file, line, request), { icon: <IconAgent size={I} /> })],
  );
}

/** Lines not committed yet: Commit this file… · annotations · copy · Ask Claude. */
function uncommittedEntries(file: string, line: number): MenuEntry[] {
  return groups(
    [item("commit-file", "Commit This File…", later(() => void openCommitDialog({ only: [file] })), { icon: <IconCommit size={I} /> })],
    [annotateEntry(file)],
    [copyMenu([item("copy:line", "Path:line", () => copyText(`${file}:${line}`, "path and line"))])],
    [item("ask", `Ask Claude about line ${line}`, () => useAgent.getState().attachLines(file, line, line), { icon: <IconAgent size={I} /> })],
  );
}

/** An annotation block's menu (its line's commit). */
export function blockMenu(p: { file: string; line: number; commit: GitBlameCommit | undefined; at: { x: number; y: number }; request?: GitRequest }): MenuEntry[] {
  const c = p.commit;
  if (!c || c.uncommitted) return uncommittedEntries(p.file, p.line);
  return commitEntries(c, p.file, p.line, p.request, [item("details", "Show Commit Details", later(() => openCommitPopover(p.file, p.line, c.sha, p.at)), { icon: <IconCommit size={I} /> })]);
}

/** The commit popover's menu. */
export function popoverMenu(p: { file: string; line: number; commit: GitBlameCommit | undefined; request?: GitRequest }): MenuEntry[] {
  const c = p.commit;
  if (!c || c.uncommitted) return uncommittedEntries(p.file, p.line);
  return commitEntries(c, p.file, p.line, p.request, []);
}

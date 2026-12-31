import { alwaysLabel } from "../../lib/questions.ts";
import { runsAtOnce, type SlashCommand } from "../../lib/slashCommands.ts";
import type { MenuEntry } from "@pervidere/design-system";
import { IconAgent, IconArrowUp, IconCheck, IconChevronDown, IconChevronRight, IconClose, IconCode, IconCodeDiff, IconCopy, IconEdit, IconQuote, IconStop, IconWorktree } from "@pervidere/design-system/icons";
import type { AgentLimit, McpCommand, SkillDef } from "@pervidere/schema";
import { type AgentItem, aiName, type QueuedMessage, useAgent } from "../../lib/agent.ts";
import { queuedToWorktree, useTrustWaits } from "../../lib/chatWorktree.ts";
import { reviewTrust } from "../../lib/workspaceTrust.ts";
import { answerCheckpoint } from "../../lib/agentLoop.ts";
import { checkAsText } from "../../lib/contractsTurn.ts";
import { limitsText } from "../../lib/planLimits.ts";
import { fileNodeOf } from "../../lib/changedElements.ts";
import { stepText, type TurnFile } from "../../lib/conversationGroups.ts";
import { openDiff } from "../../lib/gitStatus.ts";
import { pathCopySubmenu, revealEntries } from "../menus/fileMenu.tsx";
import { openCode } from "../../lib/codeEditor.ts";
import { showEntry } from "../../lib/libraryPlace.ts";
import { useExplorer, showCode } from "../../store.ts";
import { showInSubmenu } from "../menus/elementMenu.tsx";
import { copyText, groups, I, later } from "../menus/menuParts.ts";
import { askClaudeAbout, quoted, selectedTextAt, selectionGroup } from "../menus/textMenu.tsx";
import type { ChatPlace } from "./chatAt.ts";

/*
 * The Claude panel's right-click menu for an entry of the conversation (CLAUDE.md: every surface
 * has one): copy it, quote it into the next message, open the file it names, answer a question.
 * Element mentions and chips keep their own (the element menu).
 */

/** An entry as plain text (what Copy puts on the clipboard). */
export function itemText(it: AgentItem): string | undefined {
  switch (it.kind) {
    case "user":
    case "text":
    case "note":
    case "error":
    case "plan":
    case "checkpoint":
      return it.text;
    case "tool":
      return it.summary;
    case "file":
      return it.path;
    case "permission":
      return it.input || it.summary;
    case "contracts":
      return checkAsText(it, aiName());
    case "end":
      return it.text;
    default:
      return undefined;
  }
}

/** The whole conversation as Markdown: your messages quoted, Claude's as they are. */
export function conversationText(items: AgentItem[]): string {
  return items
    .map((it) => (it.kind === "user" ? `**You:** ${it.text}${it.files?.length ? `${it.text ? " " : ""}(attached: ${it.files.map((f) => f.name).join(", ")})` : ""}` : it.kind === "text" || it.kind === "plan" ? it.text : it.kind === "tool" ? `_${it.name}: ${it.summary}_` : it.kind === "contracts" ? checkAsText(it, aiName()) : it.kind === "permission" && it.answers ? `_${it.input}_\n**You:** ${it.answers.join("\n")}` : undefined))
    .filter((x): x is string => !!x)
    .join("\n\n");
}

const openFile = (path: string) => {
  showCode();
  openCode({ file: path, line: 1 });
};

/** The entry's own items. */
export function itemEntries(it: AgentItem, readOnly: boolean, at?: ChatPlace): MenuEntry[] {
  const text = itemText(it);
  const out: MenuEntry[] = [];
  const quote = !readOnly && text && (it.kind === "user" || it.kind === "text" || it.kind === "plan" || it.kind === "error");
  if (it.kind === "permission" && it.questions) {
    if (it.state === "waiting" && !readOnly) {
      const form = typeof document === "undefined" ? null : document.getElementById(`question-${it.id}`) as HTMLFormElement | null;
      out.push(
        { type: "item", value: "send-answers", label: it.form?.url ? "Open page" : it.form && !it.questions.length ? "Accept" : "Send answers", disabled: !form?.querySelector("button[type=submit]:enabled"), onSelect: () => form?.requestSubmit() },
        { type: "item", value: "skip", label: it.form ? "Decline" : "Skip", onSelect: () => void useAgent.getState().answer(it.id, false) },
      );
    }
    out.push({ type: "item", value: "copy-item", label: "Copy questions", icon: <IconCopy size={I} />, onSelect: () => copyText(it.input, "the questions") });
    if (it.answers) out.push({ type: "item", value: "copy-answers", label: "Copy answers", icon: <IconCopy size={I} />, onSelect: () => copyText(it.answers!.join("\n"), "the answers") });
    const url = it.form?.url;
    if (url) out.push({ type: "item", value: "copy-link", label: "Copy link", icon: <IconCopy size={I} />, onSelect: () => copyText(url, "the link") });
    return out;
  }
  // a checkpoint's Request changes needs its comment, so only the card has it; an action's no doesn't
  if (it.kind === "checkpoint" && it.state === "waiting" && !readOnly) {
    out.push({ type: "item", value: "approve", label: it.yes ?? "Approve", icon: <IconCheck size={I} />, onSelect: () => answerCheckpoint(it.id, true, "") });
    if (it.yes) out.push({ type: "item", value: "decline", label: "Don't", icon: <IconClose size={I} />, onSelect: () => answerCheckpoint(it.id, false, "") });
  }
  if (it.kind === "permission" && it.state === "waiting" && !readOnly) {
    out.push(
      { type: "item", value: "allow", label: it.local ? "Run them" : "Allow", icon: <IconCheck size={I} />, onSelect: () => void useAgent.getState().answer(it.id, true) },
      ...(it.local ? [{ type: "item" as const, value: "always", label: "Always allow in this project", icon: <IconCheck size={I} />, onSelect: () => void useAgent.getState().answer(it.id, true, true) }] : []),
      ...(it.always ? [{ type: "item" as const, value: "always", label: alwaysLabel(it.always), icon: <IconCheck size={I} />, onSelect: () => void useAgent.getState().answer(it.id, true, true) }] : []),
      { type: "item", value: "deny", label: it.local ? "Not now" : "Deny", icon: <IconClose size={I} />, onSelect: () => void useAgent.getState().answer(it.id, false) },
      { type: "separator" },
    );
  }
  const path = it.kind === "file" ? it.path : it.kind === "tool" && it.name !== "Bash" && /\.[a-z0-9]+$/i.test(it.summary) && !/\s/.test(it.summary) ? it.summary : undefined;
  if (path && at) out.push({ type: "item", value: "show-file", label: "Show the change", icon: <IconCodeDiff size={I} />, onSelect: () => at.showFile(path) });
  else if (path) out.push({ type: "item", value: "open-file", label: "Open file", icon: <IconCode size={I} />, onSelect: () => openFile(path) });
  if (text) {
    const label = it.kind === "user" || it.kind === "text" ? "Copy message" : it.kind === "tool" && it.name === "Bash" ? "Copy command" : it.kind === "permission" ? "Copy what it runs" : path ? "Copy path" : it.kind === "plan" ? "Copy plan" : "Copy";
    out.push({ type: "item", value: "copy-item", label, icon: <IconCopy size={I} />, onSelect: () => copyText(text, label.replace(/^Copy /, "the ").replace(/^Copy$/, "the text")) });
  }
  if (quote) out.push({ type: "item", value: "quote", label: "Quote in reply", icon: <IconQuote size={I} />, onSelect: () => (at ? at.compose(quoted(text)) : askClaudeAbout(text)) });
  if (it.kind === "user" && !readOnly) out.push({ type: "item", value: "again", label: "Edit as a new message", onSelect: () => (at ? at.compose(it.text) : (useAgent.getState().setOpen(true), useAgent.getState().insertText(it.text))) });
  return out;
}

/** The menu for a right-click at `target` in a conversation of `items`. */
export function conversationMenu(target: EventTarget | null, items: AgentItem[], readOnly: boolean, at?: ChatPlace): MenuEntry[] {
  const el = (target as HTMLElement | null)?.closest?.<HTMLElement>("[data-item]");
  const it = el ? items[Number(el.dataset.item)] : undefined;
  return groups(
    selectionGroup(selectedTextAt(target)),
    it ? itemEntries(it, readOnly, at) : [],
    items.length ? [{ type: "item", value: "copy-all", label: "Copy conversation", onSelect: () => copyText(conversationText(items), "the conversation") }] : [],
  );
}

/** A changed file in its turn's card: open it or its diff · Show in ▸ / Copy ▸ / Reveal · Ask Claude. */
export function fileBadgeMenu(f: TurnFile): MenuEntry[] {
  const snap = useExplorer.getState().snapshot;
  const node = snap ? fileNodeOf(snap, f.path) : undefined;
  const showIn = node ? showInSubmenu(node.id) : undefined;
  const gone = f.status === "D";
  return groups(
    gone
      ? []
      : [
          { type: "item", value: "open", label: "Open file", icon: <IconCode size={I} />, onSelect: () => openFile(f.path) },
          { type: "item", value: "diff", label: "Open diff", icon: <IconCodeDiff size={I} />, onSelect: () => openDiff(f.path) },
        ],
    [...(showIn ? [showIn] : []), pathCopySubmenu(f.path), ...(gone ? [] : revealEntries(f.path))],
    node ? [{ type: "item", value: "ask", label: "Ask Claude about this file", icon: <IconAgent size={I} />, onSelect: () => useAgent.getState().attach([node.id]) }] : [],
  );
}

/** Opens a changed file: the file in Code (a deleted one has nothing to open). */
export const openTurnFile = (f: TurnFile) => {
  if (f.status !== "D") openFile(f.path);
};

/** A turn's changed-files card: Review changes · show / hide the files · copy their paths. `review`: only while there's something to review. */
export function filesCardMenu(files: readonly TurnFile[], open: boolean, toggle: () => void, review?: () => void): MenuEntry[] {
  return groups(
    review ? [{ type: "item", value: "review", label: "Review changes", icon: <IconCodeDiff size={I} />, onSelect: later(review) }] : [],
    [{ type: "item", value: "toggle", label: open ? "Hide the files" : "Show the files", icon: open ? <IconChevronDown size={I} /> : <IconChevronRight size={I} />, onSelect: toggle }],
    [{ type: "item", value: "copy-paths", label: files.length === 1 ? "Copy path" : "Copy paths", icon: <IconCopy size={I} />, onSelect: () => copyText(files.map((f) => f.path).join("\n"), files.length === 1 ? "the path" : "the paths") }],
  );
}

/** A folder in that card: fold it · Copy ▸ its path · its files' paths · Reveal. */
export function folderMenu(dir: string, files: readonly TurnFile[], open: boolean, toggle: () => void): MenuEntry[] {
  return groups(
    [{ type: "item", value: "toggle", label: open ? "Hide its files" : "Show its files", icon: open ? <IconChevronDown size={I} /> : <IconChevronRight size={I} />, onSelect: toggle }],
    [
      ...(dir ? [pathCopySubmenu(dir)] : []),
      { type: "item", value: "copy-paths", label: "Copy its files' paths", onSelect: () => copyText(files.map((f) => f.path).join("\n"), "the paths") },
      ...(dir ? revealEntries(dir) : []),
    ],
  );
}

/** A folded activity row: unfold / fold it · copy what ran. */
export function activityMenu(steps: readonly { item: AgentItem }[], open: boolean, toggle: () => void): MenuEntry[] {
  const commands = steps.flatMap(({ item }) => (item.kind === "tool" && item.name === "Bash" ? [item.summary] : []));
  const lines = steps.map(({ item }) => stepText(item)).filter(Boolean);
  return groups(
    [{ type: "item", value: "toggle", label: open ? "Hide the steps" : "Show the steps", icon: open ? <IconChevronDown size={I} /> : <IconChevronRight size={I} />, onSelect: toggle }],
    [
      { type: "item", value: "copy-steps", label: "Copy the steps", icon: <IconCopy size={I} />, onSelect: () => copyText(lines.join("\n"), "the steps") },
      ...(commands.length ? [{ type: "item" as const, value: "copy-commands", label: commands.length === 1 ? "Copy command" : "Copy commands", icon: <IconCopy size={I} />, onSelect: () => copyText(commands.join("\n"), commands.length === 1 ? "the command" : "the commands") }] : []),
    ],
  );
}

/** What Claude left running in the background: stop it · copy what it is. */
export function backgroundMenu(tasks: readonly string[], stop: () => void): MenuEntry[] {
  return groups(
    [{ type: "item", value: "stop", label: "Stop it", icon: <IconStop size={I} />, onSelect: stop }],
    [{ type: "item", value: "copy", label: "Copy what runs", icon: <IconCopy size={I} />, onSelect: () => copyText(tasks.join("\n"), "what runs") }],
  );
}

/** A message waiting in the queue: Send now · In a new worktree · Edit · Copy · Remove. */
export function queuedMenu(q: QueuedMessage, at?: ChatPlace): MenuEntry[] {
  const a = useAgent.getState();
  const untrusted = Object.values(useTrustWaits.getState()).some((w) => w?.id === q.id);
  return groups(
    [
      ...(untrusted
        ? [{ type: "item" as const, value: "trust", label: "Review trust", icon: <IconArrowUp size={I} />, onSelect: later(reviewTrust) }]
        : [
      { type: "item", value: "send-now", label: "Send now", icon: <IconArrowUp size={I} />, onSelect: () => void a.sendQueuedNow(q.id, at) },
      // (it is made from the project on screen)
      ...(at ? [] : [{ type: "item", value: "worktree", label: "Do it in a new worktree", icon: <IconWorktree size={I} />, onSelect: () => void queuedToWorktree(q.id) }]),
          ] as MenuEntry[]),
      {
        type: "item",
        value: "edit",
        label: "Edit (back to the message box)",
        icon: <IconEdit size={I} />,
        onSelect: () => {
          const text = a.unqueue(q.id, !at, at);
          if (text) (at?.compose ?? a.insertText)(text);
        },
      },
    ],
    [{ type: "item", value: "copy", label: "Copy message", icon: <IconCopy size={I} />, onSelect: () => copyText(q.text, "the message") }],
    [{ type: "item", value: "remove", label: "Remove from the queue", icon: <IconClose size={I} />, onSelect: () => void a.unqueue(q.id, false, at) }],
  );
}

/** The plan-limits ring (and its list): show the list · copy them. */
export function usageMenu(rows: readonly AgentLimit[], cost: number, show?: () => void): MenuEntry[] {
  return groups(
    show ? [{ type: "item", value: "show", label: "Show usage", onSelect: show }] : [],
    [
      ...(rows.length ? [{ type: "item" as const, value: "copy", label: "Copy limits", icon: <IconCopy size={I} />, onSelect: () => copyText(limitsText(rows), "the limits") }] : []),
      ...(cost > 0 ? [{ type: "item" as const, value: "copy-cost", label: "Copy cost", icon: <IconCopy size={I} />, onSelect: () => copyText(`$${cost.toFixed(2)}`, "the cost") }] : []),
    ],
  );
}

/** A built-in command in the "/" list: run it (or write it, to add to) · copy its name. */
export function commandMenu(c: SlashCommand, use: () => void, write: () => void): MenuEntry[] {
  return groups(
    runsAtOnce(c) ? [{ type: "item", value: "run", label: "Run", onSelect: use }] : [],
    [{ type: "item", value: "write", label: "Write in the message box", onSelect: write }],
    [{ type: "item", value: "copy", label: "Copy name", icon: <IconCopy size={I} />, onSelect: () => copyText(`/${c.name}`, "the name") }],
  );
}

const mcpSettings: MenuEntry = { type: "item", value: "servers", label: "Show the MCP servers", onSelect: () => useExplorer.getState().setSettingsOpen(true, "MCP servers") };
/** An MCP server's command in the "/" list. */
export const mcpCommandMenu = (c: McpCommand, write: () => void): MenuEntry[] =>
  groups([{ type: "item", value: "write", label: "Write in the message box", onSelect: write }], [mcpSettings], [{ type: "item", value: "copy", label: "Copy name", icon: <IconCopy size={I} />, onSelect: () => copyText(`/${c.name}`, "the name") }]);
/** The row that asks the servers. */
export const mcpAskMenu = (ask: () => void, asking: boolean): MenuEntry[] => groups([{ type: "item", value: "ask", label: "Show their commands", disabled: asking, onSelect: ask }], [mcpSettings]);

/** A skill in the "/" list: use it · show it in Agents & flows · copy its name · switch it on or off. */
export function skillMenu(s: SkillDef, use: () => void): MenuEntry[] {
  const a = useAgent.getState();
  const off = a.skillsOff.includes(s.name);
  return groups(
    [{ type: "item", value: "use", label: "Use", onSelect: use }],
    [{ type: "item", value: "library", label: "Show in Agents & flows", onSelect: () => showEntry("skill", s) }],
    [{ type: "item", value: "copy", label: "Copy name", icon: <IconCopy size={I} />, onSelect: () => copyText(`/${s.name}`, "the name") }],
    [{ type: "item", value: "toggle", label: off ? "Switch on for this project" : "Switch off for this project", onSelect: () => a.setSkillOff(s.name, !off) }],
  );
}

import type { MenuEntry } from "@pervidere/design-system";
import { IconAgent, IconArrowDown, IconCheckpoint, IconComment, IconContracts, IconCopy, IconEdit, IconForward, IconLayout, IconLineUpColumn, IconLineUpRow, IconParallel, IconPlay, IconPlus, IconRedo, IconScripts, IconTrash, IconUndo, IconUngroup } from "@pervidere/design-system/icons";
import { type FlowEventKind, onlyStarts } from "@pervidere/schema";
import { ACTION_KINDS, ACTIONS } from "../../lib/flowActionWords.ts";
import { EVENT_GROUPS, EVENTS } from "../../lib/flowEvents.ts";
import { type AddKind, currentGraph, pickedIds, reverseProblem, useLoopEditor, whensOf } from "../../lib/loopEditor.ts";
import { type GroupCheck, groupCheck } from "../../lib/loopEdits.ts";
import { branchesOf, caseWords, GROUP_MAX, groupOf, isFixed } from "../../lib/loopGraph.ts";
import { isMac } from "../../lib/keymap.ts";
import { copyText, groups, I } from "../menus/menuParts.ts";
import { removeAndFocus } from "./removeStep.ts";

/*
 * The flow editor's menus (CLAUDE.md: every surface has one): what the toolbar's buttons open, and the
 * right-click menus of a step (on the canvas, in the list, a chip in the panel), of several, of a
 * connection and of the empty canvas.
 */

type Item = Extract<MenuEntry, { type: "item" }>;
const it = (value: string, label: string, onSelect: () => void, more: Partial<Item> = {}): Item => ({ type: "item", value, label, onSelect, ...more });
const ed = () => useLoopEditor.getState();
const KEY = isMac ? { group: "⌘G", ungroup: "⇧⌘G", all: "⌘A", undo: "⌘Z", redo: "⇧⌘Z", remove: "⌫" } : { group: "Ctrl+G", ungroup: "Ctrl+Shift+G", all: "Ctrl+A", undo: "Ctrl+Z", redo: "Ctrl+Shift+Z", remove: "Del" };
export { KEY as LOOP_KEYS };

export const focusName = () => requestAnimationFrame(() => document.querySelector<HTMLInputElement>("[data-loop-step-name]")?.focus());
/** Adds a step and puts the cursor in its name. */
export const addAndName = (kind: AddKind) => void (ed().addStep(kind) && focusName());

/** What can start a flow (the toolbar's Start, the canvas menu's Add ▸ Start). */
export const startEntries = (): MenuEntry[] => groups(...EVENT_GROUPS.map((g) => g.map((k) => it(`add:start:${k}`, EVENTS[k].when, () => void ed().addStep(`start:${k}`)))));
/** What a flow can wait for halfway (Checkpoint ▸ Wait for…). */
export const waitEntries = (): MenuEntry[] => groups(...EVENT_GROUPS.map((g) => g.filter((k: FlowEventKind) => !onlyStarts(k)).map((k) => it(`add:event:${k}`, EVENTS[k].when.replace(/^When /, "Until "), () => void ed().addStep(`event:${k}`)))));
/** What the app can do in git as a step (the toolbar's Do, the canvas menu's Add ▸ Do). */
export const actionEntries = (): MenuEntry[] => ACTION_KINDS.map((k) => it(`add:do:${k}`, ACTIONS[k].label, () => void ed().addStep(`do:${k}`)));
export const checkEntries = (): MenuEntry[] => [
  it("add:script", "A script", () => addAndName("script"), { icon: <IconScripts size={I} />, note: "One from package.json passes or fails" }),
  it("add:contracts", "Contracts", () => addAndName("contracts"), { icon: <IconContracts size={I} />, note: "Do the project's contracts still hold?" }),
];
export const checkpointEntries = (): MenuEntry[] => [
  it("add:human", "Ask me", () => addAndName("human"), { icon: <IconCheckpoint size={I} />, note: "The flow waits for your answer" }),
  { type: "submenu", value: "add:wait", label: "Wait for…", entries: waitEntries() },
];
/** Every kind of step, for the canvas's own menu. */
const addEntries = (): MenuEntry[] => [
  { type: "submenu", value: "add:start", label: "Start", entries: startEntries() },
  it("add:agent", "Step", () => addAndName("agent")),
  it("add:parallel", "Parallel group", () => addAndName("parallel")),
  it("add:script", "Check", () => addAndName("script")),
  it("add:contracts", "Contracts", () => addAndName("contracts")),
  it("add:human", "Checkpoint", () => addAndName("human")),
  { type: "submenu", value: "add:wait", label: "Wait for…", entries: waitEntries() },
  { type: "submenu", value: "add:do", label: "Do…", entries: actionEntries() },
  it("add:end", "End", () => addAndName("end")),
];
/** The toolbar's Arrange. */
export function arrangeEntries(): MenuEntry[] {
  const layout = currentGraph(ed())?.layout ?? "LR";
  const way = (v: "LR" | "TB", label: string, icon: React.ReactNode) => it(`layout:${v}`, label, () => ed().setLayout(v), { icon, ...(layout === v ? { hint: "✓" } : {}) });
  return groups([it("arrange", "Arrange all steps", () => ed().arrange(), { icon: <IconLayout size={I} /> })], [way("LR", "Left to right", <IconForward size={I} />), way("TB", "Top to bottom", <IconArrowDown size={I} />)]);
}
/** The ways to run it (Run now's arrow). */
export const runEntries = (now: () => void, withMessage: () => void, off: { now?: boolean; message?: boolean }): MenuEntry[] => [
  it("run", "Run now", now, { icon: <IconPlay size={I} />, disabled: off.now, note: "In the Flows view, with nothing to type" }),
  it("run-message", "Run with a message", withMessage, { icon: <IconComment size={I} />, disabled: off.message, note: "What you write in the chat is the task" }),
];

const askEntry = (ids: readonly string[]): Item => it("ask", ids.length > 1 ? "Ask Claude to change these…" : "Ask Claude to change this…", () => {
    ed().askAbout(ids);
    // after the menu has given the focus back
    setTimeout(() => {
      const line = document.querySelector<HTMLInputElement>("[data-flow-ask]");
      line?.focus();
      line?.setSelectionRange(line.value.length, line.value.length);
    }, 60);
  }, { icon: <IconAgent size={I} /> });
const groupEntry = (ids: readonly string[], can: GroupCheck): Item => it("group", can.label, () => void ed().group(ids), { icon: <IconParallel size={I} />, hint: KEY.group, disabled: !can.ok, note: can.why });

/** The menu of what is selected when `id` is part of it, else of that step alone. */
export function stepEntries(id: string): MenuEntry[] {
  const g = currentGraph(ed());
  const n = g?.nodes.find((x) => x.id === id);
  if (!g || !n) return [];
  const picked = pickedIds(ed());
  if (picked.length > 1 && picked.includes(id)) return severalEntries(picked);
  const inGroup = !!groupOf(g, id);
  const full = branchesOf(g, id).length >= GROUP_MAX;
  return groups(
    [
      it("edit", isFixed(n) && !(n.kind === "event" && (n.every || n.files)) ? "Show" : "Edit", () => (ed().select(id), focusName()), { icon: <IconEdit size={I} /> }),
      ...(!inGroup && n.kind !== "end" && n.kind !== "contracts" && n.kind !== "human" && n.kind !== "parallel" ? [it("start", "Set as start", () => ed().setStart(id), { disabled: g.start === id })] : []),
      ...(n.kind === "parallel"
        ? [
            it("branch", "Add a step to it", () => void ed().addBranch(id), { icon: <IconPlus size={I} />, disabled: full, ...(full ? { note: `At most ${GROUP_MAX} steps run in parallel` } : {}) }),
            it("ungroup", "Ungroup", () => void ed().ungroup(id), { icon: <IconUngroup size={I} />, hint: KEY.ungroup, note: "The steps run one after another" }),
          ]
        : []),
    ],
    [it("copy", "Copy name", () => copyText(n.label, "the name"), { icon: <IconCopy size={I} /> })],
    [askEntry([id])],
    [it("remove", n.kind === "parallel" ? "Remove group and its steps" : "Remove step", () => removeAndFocus([id]), { icon: <IconTrash size={I} />, hint: KEY.remove })],
  );
}

/** Several selected steps: run them in parallel, line them up, copy, ask, remove. What can't be done stays, with the reason. */
export function severalEntries(ids: readonly string[]): MenuEntry[] {
  const g = currentGraph(ed());
  if (!g) return [];
  const names = g.nodes.filter((n) => ids.includes(n.id)).map((n) => n.label);
  const tops = new Set(ids.map((id) => groupOf(g, id)?.id ?? id)).size;
  return groups(
    [groupEntry(ids, groupCheck(g, ids))],
    [
      it("row", "Line up in a row", () => void ed().lineUp(ids, true), { icon: <IconLineUpRow size={I} />, disabled: tops < 2 }),
      it("column", "Line up in a column", () => void ed().lineUp(ids, false), { icon: <IconLineUpColumn size={I} />, disabled: tops < 2 }),
    ],
    [it("copy", "Copy names", () => copyText(names.join("\n"), "the names"), { icon: <IconCopy size={I} /> })],
    [askEntry(ids)],
    [it("remove", `Remove ${ids.length} steps`, () => removeAndFocus(ids), { icon: <IconTrash size={I} />, hint: KEY.remove })],
  );
}

/** A connection's menu: edit it in the panel, when it's taken, reverse, remove. */
export function edgeEntries(id: string): MenuEntry[] {
  const g = currentGraph(ed());
  const e = g?.edges.find((x) => x.id === id);
  if (!g || !e) return [];
  const from = g.nodes.find((n) => n.id === e.from);
  const out = g.edges.filter((x) => x.from === e.from);
  const why = reverseProblem(g, id);
  return groups(
    [
      it("edit", "Edit connection", () => ed().openEdge(id), { icon: <IconEdit size={I} /> }),
      { type: "submenu", value: "when", label: "Taken", entries: whensOf(from).map((w) => it(`when:${w}`, caseWords(from?.kind, w, out.length === 1), () => ed().setWhen(id, w), { hint: e.when === w ? "✓" : undefined, disabled: w !== e.when && out.some((x) => x.when === w) })) },
    ],
    [it("reverse", "Reverse", () => void ed().reverse(id), { disabled: !!why, ...(why ? { note: why } : {}) })],
    [it("remove", "Remove connection", () => ed().removeConnection(id), { icon: <IconTrash size={I} /> })],
  );
}

/** The empty canvas (and the panel's empty room): add a step, select, undo, arrange, fit. */
export function paneEntries(fit?: () => void): MenuEntry[] {
  const s = ed();
  const g = currentGraph(s);
  const h = s.current ? s.history[s.current] : undefined;
  return groups(
    [{ type: "submenu", value: "add", label: "Add", icon: <IconPlus size={I} />, entries: addEntries() }],
    [
      it("all", "Select all", selectAll, { hint: KEY.all, disabled: !g?.nodes.length }),
      it("undo", "Undo", s.undo, { icon: <IconUndo size={I} />, hint: KEY.undo, disabled: !h?.past.length }),
      it("redo", "Redo", s.redo, { icon: <IconRedo size={I} />, hint: KEY.redo, disabled: !h?.next.length }),
    ],
    [{ type: "submenu", value: "arrange", label: "Arrange", icon: <IconLayout size={I} />, entries: arrangeEntries() }, ...(fit ? [it("fit", "Fit view", fit)] : [])],
  );
}
/** Every step that isn't in a group, and the groups. */
export function selectAll() {
  const g = currentGraph(ed());
  if (g) ed().pick(g.nodes.filter((n) => !groupOf(g, n.id)).map((n) => n.id));
}

/** An import rule, in the settings of an event about the architecture. */
export const ruleEntries = (r: { id: string; text: string; file: string }): MenuEntry[] => [
  {
    type: "submenu",
    value: "copy",
    label: "Copy",
    entries: [
      { type: "item", value: "copy:id", label: "Rule's ID", onSelect: () => copyText(r.id, "the ID") },
      { type: "item", value: "copy:text", label: "Rule", onSelect: () => copyText(`${r.id} ${r.text}`, "the rule") },
      { type: "item", value: "copy:file", label: "Contract's path", onSelect: () => copyText(r.file, "the path") },
    ],
  },
];

import type { MenuEntry } from "@pervidere/design-system";
import { IconCopy, IconPlus, IconTrash } from "@pervidere/design-system/icons";
import type { LoopWhen } from "@pervidere/schema";
import { ACTION_KINDS, ACTIONS } from "../../lib/flowActionWords.ts";
import { EVENT_GROUPS, EVENTS } from "../../lib/flowEvents.ts";
import { type AddKind, currentGraph, useLoopEditor, whensOf } from "../../lib/loopEditor.ts";
import { groupOf, isFixed } from "../../lib/loopGraph.ts";
import { copyText, groups, I } from "../menus/elementMenu.tsx";
import { removeStepAndFocus } from "./removeStep.ts";

/*
 * The flow editor's right-click menus (CLAUDE.md: every surface has one): a step (in the canvas or
 * the step list), a connection, and the empty canvas.
 */

export const ADD_LABELS: { kind: AddKind; label: string }[] = [
  { kind: "agent", label: "Step" },
  { kind: "script", label: "Check" },
  { kind: "contracts", label: "Contracts" },
  { kind: "human", label: "Checkpoint" },
  { kind: "end", label: "End" },
  { kind: "parallel", label: "Parallel group" },
];

const focusName = () => requestAnimationFrame(() => document.querySelector<HTMLInputElement>("[data-loop-step-name]")?.focus());

/** The events a flow can start on or wait for (the toolbar's When, the canvas menu's Add ▸ When). */
export const eventEntries = (): MenuEntry[] => groups(...EVENT_GROUPS.map((g) => g.map((k) => ({ type: "item" as const, value: `add:event:${k}`, label: EVENTS[k].when, onSelect: () => void useLoopEditor.getState().addStep(`event:${k}`) }))));

/** What the app can do in git as a step (the toolbar's Do, the canvas menu's Add ▸ Do). */
export const actionEntries = (): MenuEntry[] => ACTION_KINDS.map((k) => ({ type: "item" as const, value: `add:do:${k}`, label: ACTIONS[k].label, onSelect: () => void useLoopEditor.getState().addStep(`do:${k}`) }));

/** A step's menu: edit, start, add a branch (a group), copy, remove. */
export function stepEntries(id: string): MenuEntry[] {
  const ed = useLoopEditor.getState();
  const g = currentGraph(ed);
  const n = g?.nodes.find((x) => x.id === id);
  if (!g || !n) return [];
  const inGroup = !!groupOf(g, id);
  return groups(
    [
      { type: "item", value: "edit", label: isFixed(n) && !(n.kind === "event" && (n.every || n.files)) ? "Show" : "Edit", onSelect: () => (ed.select(id), ed.setPane("step"), focusName()) },
      ...(!inGroup && n.kind !== "end" && n.kind !== "contracts" ? [{ type: "item" as const, value: "start", label: "Set as start", disabled: g.start === id, onSelect: () => ed.setStart(id) }] : []),
      ...(n.kind === "parallel" ? [{ type: "item" as const, value: "branch", label: "Add branch", icon: <IconPlus size={I} />, onSelect: () => void ed.addBranch(id) }] : []),
    ],
    [{ type: "item", value: "copy", label: "Copy name", icon: <IconCopy size={I} />, onSelect: () => copyText(n.label, "the name") }],
    [{ type: "item", value: "remove", label: "Remove step", icon: <IconTrash size={I} />, hint: "⌫", onSelect: () => removeStepAndFocus(id) }],
  );
}

const WHEN_LABEL: Record<LoopWhen, string> = { always: "Always", pass: "When it passes", fail: "When it fails" };

/** A connection's menu: when it's taken, reverse, remove. */
export function edgeEntries(id: string): MenuEntry[] {
  const ed = useLoopEditor.getState();
  const e = currentGraph(ed)?.edges.find((x) => x.id === id);
  if (!e) return [];
  const whens = whensOf(currentGraph(ed)?.nodes.find((n) => n.id === e.from));
  return groups(
    [{ type: "submenu", value: "when", label: "Taken", entries: whens.map((w) => ({ type: "item" as const, value: `when:${w}`, label: WHEN_LABEL[w], hint: e.when === w ? "✓" : undefined, onSelect: () => ed.setWhen(id, w) })) }],
    [{ type: "item", value: "reverse", label: "Reverse", onSelect: () => void ed.reverse(id) }],
    [{ type: "item", value: "remove", label: "Remove connection", icon: <IconTrash size={I} />, onSelect: () => ed.removeConnection(id) }],
  );
}

/** The empty canvas: add a step, arrange, layout, fit. */
export function paneEntries(fit: () => void): MenuEntry[] {
  const ed = useLoopEditor.getState();
  const layout = currentGraph(ed)?.layout ?? "LR";
  return groups(
    [{ type: "submenu", value: "add", label: "Add", icon: <IconPlus size={I} />, entries: [...ADD_LABELS.map((a) => ({ type: "item" as const, value: `add:${a.kind}`, label: a.label, onSelect: () => void (ed.addStep(a.kind) && focusName()) })), { type: "submenu" as const, value: "add:event", label: "When…", entries: eventEntries() }, { type: "submenu" as const, value: "add:do", label: "Do…", entries: actionEntries() }] }],
    [
      { type: "item", value: "arrange", label: "Arrange", onSelect: () => ed.arrange() },
      { type: "item", value: "layout", label: layout === "LR" ? "Lay out top to bottom" : "Lay out left to right", onSelect: () => ed.setLayout(layout === "LR" ? "TB" : "LR") },
      { type: "item", value: "fit", label: "Fit view", onSelect: fit },
    ],
  );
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

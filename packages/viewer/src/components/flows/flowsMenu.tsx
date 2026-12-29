import type { MenuEntry } from "@pervidere/design-system";
import { IconAgent, IconCodeDiff, IconCopy, IconFlows, IconOpen, IconPlay, IconStop, IconTrash } from "@pervidere/design-system/icons";
import type { LibraryScope, LoopGraph } from "@pervidere/schema";
import { scopeFolder } from "../../lib/agentLibrary.ts";
import { armLoop, stopLoop } from "../../lib/agentLoop.ts";
import { openAllChanges } from "../../lib/compareDialog.ts";
import { finishRun, type FlowRun, flowId, runName, runNow, askPlace, columnRuns, runOf, runsOf, showRun, talkAbout, useFlowRuns } from "../../lib/flowRuns.ts";
import { startEvent, turnFlowOff, useFlowTriggers } from "../../lib/flowTriggers.ts";
import { goToFlow, type PillFlow, putAway } from "../../lib/flowPill.ts";
import { useExplorer } from "../../store.ts";
import { useLoopEditor } from "../../lib/loopEditor.ts";
import { shownName } from "../../lib/shownName.ts";
import { openWorkspace } from "../../lib/threads.ts";
import { copyText, groups, I } from "../menus/menuParts.ts";

/** The right-click menus of the Flows view: a flow, a run. */

export const isOn = (root: string, scope: LibraryScope, name: string) => !!useFlowTriggers.getState().on[flowId(root, scope, name)];
/** On: asks where it works and says what that means; off: at once. */
export function flipFlow(root: string, graph: LoopGraph, scope: LibraryScope) {
  if (isOn(root, scope, graph.name)) turnFlowOff(root, scope, graph.name);
  else askPlace({ root, graph, scope, on: true });
}
export const editFlow = (root: string, graph: LoopGraph, scope: LibraryScope) => useLoopEditor.getState().openLoop(root, graph, graph, scope);

export const flowEntries = (root: string, graph: LoopGraph, scope: LibraryScope, remove?: () => void, pin?: MenuEntry): MenuEntry[] =>
  groups(
    [
      { type: "item", value: "open", label: "Open in the flow editor", icon: <IconOpen size={I} />, onSelect: () => editFlow(root, graph, scope) },
      { type: "item", value: "run", label: "Run now", icon: <IconPlay size={I} />, onSelect: () => void runNow(root, graph, scope, graph) },
      { type: "item", value: "run-with", label: "Run with a message…", onSelect: () => void armLoop(root, graph, graph, scope) },
      ...(startEvent(graph) ? [{ type: "item" as const, value: "on", label: isOn(root, scope, graph.name) ? "Turn off" : "Turn on…", onSelect: () => flipFlow(root, graph, scope) }] : []),
      ...(pin ? [pin] : []),
    ],
    [
      { type: "item", value: "copy-name", label: "Copy name", icon: <IconCopy size={I} />, onSelect: () => copyText(shownName(graph), "the name") },
      ...(graph.title ? [{ type: "item" as const, value: "copy-id", label: "Copy ID", onSelect: () => copyText(graph.name, "the ID") }] : []),
      { type: "item", value: "copy-path", label: "Copy file path", onSelect: () => copyText(`${scopeFolder(scope)}/loops/${graph.name}.json`, "the path") },
    ],
    remove && [{ type: "item", value: "delete", label: "Delete…", icon: <IconTrash size={I} />, onSelect: remove }],
  );

/** `graph`: the run's flow, while it's still there. */
export const runEntries = (root: string, r: FlowRun, graph: LoopGraph | undefined, discard?: () => void): MenuEntry[] => {
  const waiting = r.changes === "waiting" && r.state !== "running";
  return groups(
    [
      { type: "item", value: "show", label: "Show the run", icon: <IconFlows size={I} />, onSelect: () => void showRun(root, r.id) },
      ...(graph ? [{ type: "item" as const, value: "open", label: "Open its flow", icon: <IconOpen size={I} />, onSelect: () => editFlow(root, graph, r.scope) }] : []),
      ...(r.state === "running" ? [{ type: "item" as const, value: "stop", label: "Stop", icon: <IconStop size={I} />, onSelect: () => void stopLoop() }] : graph ? [{ type: "item" as const, value: "again", label: "Run now", icon: <IconPlay size={I} />, onSelect: () => void runNow(root, graph, r.scope, graph) }] : []),
    ],
    reviewEntries(root, r),
    waiting && [
      { type: "item", value: "take", label: "Take its changes", onSelect: () => void finishRun(root, r, "apply") },
      { type: "item", value: "keep", label: "Keep them as a branch", onSelect: () => void finishRun(root, r, "keep") },
      ...(discard ? [{ type: "item" as const, value: "discard", label: "Discard them…", onSelect: discard }] : []),
    ],
    [{ type: "item", value: "copy", label: "Copy how it went", icon: <IconCopy size={I} />, onSelect: () => copyText([runName(r), r.why, r.state, r.detail].filter(Boolean).join("\n"), "how it went") }],
    r.state !== "running" && [{ type: "item", value: "ask", label: "Ask Claude about it", icon: <IconAgent size={I} />, onSelect: () => talkAbout(root, r) }],
  );
};
/** The top bar's flow: a run's menu, or the chat's flow. In another project only what doesn't need it open. */
export function pillEntries(f: PillFlow, graph: LoopGraph | undefined): MenuEntry[] {
  const r = runOf(f.root, f.id);
  const away: MenuEntry[] = f.state === "running" ? [] : [{ type: "item", value: "away", label: "Put it away", onSelect: () => putAway(f) }];
  if (f.run && r && useExplorer.getState().snapshot?.rootDir === f.root) return groups(runEntries(f.root, r, graph), r.changes === "waiting" ? undefined : away);
  return groups(
    [
      { type: "item", value: "show", label: f.run ? "Show the run" : "Show the chat", icon: <IconFlows size={I} />, onSelect: () => goToFlow(f) },
      ...(f.state === "running" ? [{ type: "item" as const, value: "stop", label: "Stop", icon: <IconStop size={I} />, onSelect: () => void stopLoop() }] : []),
    ],
    [{ type: "item", value: "copy", label: "Copy how it went", icon: <IconCopy size={I} />, onSelect: () => copyText([f.name, f.why, f.state, f.detail].filter(Boolean).join("\n"), "how it went") }],
    away,
  );
}
/** The Runs column, off a run: the flow whose runs it lists (none: every flow's). */
export const columnEntries = (root: string, graph: LoopGraph | undefined, scope: LibraryScope = "project"): MenuEntry[] => {
  const runs = columnRuns(runsOf(root), graph && flowId(root, scope, graph.name), root);
  return groups(
    graph && [
      { type: "item", value: "run", label: "Run now", icon: <IconPlay size={I} />, onSelect: () => void runNow(root, graph, scope, graph) },
      { type: "item", value: "open", label: "Open in the flow editor", icon: <IconOpen size={I} />, onSelect: () => editFlow(root, graph, scope) },
      { type: "item", value: "all", label: "Show the runs of all flows", onSelect: () => useFlowRuns.setState({ of: undefined }) },
    ],
    !!runs.length && [{ type: "item", value: "copy", label: "Copy how they went", icon: <IconCopy size={I} />, onSelect: () => copyText(runs.map((r) => [runName(r), r.why, r.state, r.detail].filter(Boolean).join(" · ")).join("\n"), "how they went") }],
  );
};
/** Where its changes are looked at: its own copy as a project of its own, or the project's changes. */
export const reviewEntries = (root: string, r: FlowRun): MenuEntry[] =>
  r.where === "copy"
    ? r.changes === "waiting" || r.state === "running"
      ? [{ type: "item", value: "copy-open", label: "Open its copy", icon: <IconCodeDiff size={I} />, onSelect: () => void openWorkspace(root, r.id) }]
      : []
    : [{ type: "item", value: "review", label: "Review the project's changes", icon: <IconCodeDiff size={I} />, onSelect: openAllChanges }];

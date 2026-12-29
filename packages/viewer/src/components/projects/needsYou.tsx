import type { MenuEntry } from "@pervidere/design-system";
import { IconProjects } from "@pervidere/design-system/icons";
import { useMemo } from "react";
import { besidesPill, pillFlow, useFlowPill } from "../../lib/flowPill.ts";
import { useFlowRuns } from "../../lib/flowRuns.ts";
import { useClaudeTabStates, workspaceLabels } from "../../lib/openProjects.ts";
import { labelOf } from "../../lib/projectLabels.ts";
import { useProjectsPanel } from "../../lib/projectsPanel.ts";
import { pickSideView } from "../../lib/sideViews.ts";
import { threadsWithState, useThreads } from "../../lib/threads.ts";
import { useExplorer } from "../../store.ts";
import { copyText, groups, I } from "../menus/menuParts.ts";

/* The top bar's "N needs you" outside its component: who waits, where a click goes, its menu. */

/** The open folders whose Claude waits for an answer (a thread's copy counts as its own folder), but not for the flow beside it: its own pill says so. */
export function useNeedsYou(): string[] {
  const states = useClaudeTabStates((s) => s);
  const runs = useFlowRuns((s) => s.runs);
  const chat = useFlowPill((s) => s.chat);
  return useMemo(() => {
    const dirs = Object.keys(states).filter((k) => states[k] === "needs-input").sort();
    const { byProject } = useThreads.getState();
    const of = (dir: string) => Object.keys(byProject).find((r) => r === dir || byProject[r]!.list.some((t) => t.dir === dir && !t.flow)) ?? dir;
    return besidesPill(dirs, pillFlow({ runs, chat, news: {} })?.flow, of, (root) => threadsWithState(root, true).filter((t) => t.state === "needs-input").map((t) => t.rec.id));
  }, [states, runs, chat]);
}

export const nameOf = (dir: string) => {
  const ws = workspaceLabels.of(dir);
  return ws ? `${ws.title} (${ws.project})` : labelOf(dir);
};

/** The Projects panel, filtered to the rows waiting for you. */
export function showNeedsYou() {
  useProjectsPanel.setState({ chip: "needs", filter: "" });
  if (useExplorer.getState().snapshot) pickSideView("projects");
}

/** The chip's right-click menu: each waiting folder, the panel, copy the names. */
export function needsYouMenuEntries(dirs: string[], open: (dir: string) => void, show: () => void): MenuEntry[] {
  return groups(
    dirs.map((dir) => ({ type: "item" as const, value: `open:${dir}`, label: `Open ${nameOf(dir)}`, onSelect: () => open(dir) })),
    [{ type: "item", value: "show", label: "Show in Projects", icon: <IconProjects size={I} />, onSelect: show }],
    [{ type: "item", value: "copy", label: "Copy names", onSelect: () => copyText(dirs.map(nameOf).join("\n"), "names") }],
  );
}


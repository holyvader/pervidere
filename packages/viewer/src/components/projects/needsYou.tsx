import type { MenuEntry } from "@pervidere/design-system";
import { IconProjects } from "@pervidere/design-system/icons";
import { useMemo } from "react";
import { useClaudeTabStates, workspaceLabels } from "../../lib/openProjects.ts";
import { labelOf } from "../../lib/projectLabels.ts";
import { useProjectsPanel } from "../../lib/projectsPanel.ts";
import { pickSideView } from "../../lib/sideViews.ts";
import { useExplorer } from "../../store.ts";
import { I, copyText, groups } from "../menus/elementMenu.tsx";

/* The top bar's "N needs you" outside its component: who waits, where a click goes, its menu. */

/** The open folders whose Claude waits for an answer (a thread's copy counts as its own folder). */
export function useNeedsYou(): string[] {
  const states = useClaudeTabStates((s) => s);
  return useMemo(() => Object.keys(states).filter((k) => states[k] === "needs-input").sort(), [states]);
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


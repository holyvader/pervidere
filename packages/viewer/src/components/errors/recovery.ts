import { read } from "../../lib/projects.ts";
import { useExplorer } from "../../store.ts";
import type { Recovery } from "./ErrorScreen.tsx";

/*
 * The ways out each view and panel's error boundary offers (App.tsx): a rescan of the open project,
 * and a reset of the saved state that belongs to it (its `pervidere.*` keys; the window reloads after).
 */

const rescan = async () => {
  const root = useExplorer.getState().snapshot?.rootDir;
  if (root) await read(root, {});
};

export const starts = (...prefixes: string[]) => (key: string) => prefixes.some((p) => key === p || key.startsWith(p.endsWith(":") || p.endsWith(".") ? p : `${p}:`));

export const RECOVERY: Record<"diagram" | "tree" | "calls" | "code" | "preview" | "files" | "details" | "agent" | "panel" | "gitlog" | "loops" | "tests" | "contracts" | "projects" | "overview" | "intro", Recovery> = {
  diagram: { rescan, reset: { label: "Reset the diagram", keys: starts("pervidere.diagram:", "pervidere.layoutMode", "pervidere.relationGroups"), what: "each project's diagram (what's on it, where) and its layout" } },
  tree: { rescan, reset: { label: "Reset the trees", keys: starts("pervidere.treePins", "pervidere.routes"), what: "the Render and Call trees' pinned starts and route tabs" } },
  calls: { rescan, reset: { label: "Reset the trees", keys: starts("pervidere.treePins", "pervidere.routes"), what: "the Render and Call trees' pinned starts and route tabs" } },
  code: { rescan, reset: { label: "Reset the Code view", keys: starts("pervidere.codeTabs:", "pervidere.codeTreeOpen", "pervidere.codeTreeHideNoCode", "pervidere.codeDiffMode"), what: "the Code view's open tabs and split for every project" } },
  preview: { reset: { label: "Reset the live preview", keys: starts("pervidere.previewTarget:", "pervidere.previewPath:", "pervidere.previewLabels"), what: "the live preview's dev server address and page for every project" } },
  files: { rescan, reset: { label: "Reset the Project tree", keys: starts("pervidere.treeOpen", "pervidere.treeWidth", "pervidere.treeChangedOnly", "pervidere.folders", "pervidere.section:"), what: "the Project tree's open folders, width and sections" } },
  details: { rescan, reset: { label: "Reset the details panel", keys: starts("pervidere.detailsOpen", "pervidere.sidebarWidth", "pervidere.section:"), what: "the details panel's width and open sections" } },
  panel: { reset: { label: "Reset the panel", keys: starts("pervidere.panelHeight"), what: "the bottom panel's height" } },
  gitlog: { reset: { label: "Reset the Git panel", keys: starts("pervidere.gitLog."), what: "the Git panel's pane sizes, columns, branch filters and favourites" } },
  // the loop editor keeps nothing of its own: Try again, or close and reopen it
  loops: {},
  // the Contracts view keeps nothing of its own either
  contracts: {},
  tests: { reset: { label: "Reset Tests", keys: starts("pervidere.testsFilter", "pervidere.testsOpen:", "pervidere.testsPicked:", "pervidere.testsTab", "pervidere.testsSpace:", "pervidere.coverageMode", "pervidere.coverageLast", "pervidere.coverageSort"), what: "the Tests workspace's filter, open rows, pick and tab, whether it's open, and the coverage lens and table sort, for every project" } },
  projects: { reset: { label: "Reset the Projects panel", keys: starts("pervidere.projectsCollapsed"), what: "which repositories are folded in the Projects panel" } },
  overview: { reset: { label: "Reset the Overview", keys: starts("pervidere.overview."), what: "where the Overview's cards were moved, its folded tickets and its panel's width" } },
  intro: { reset: { label: "Reset the tour", keys: starts("pervidere.intro"), what: "how far you are in the Tour of Pervidere" } },
  agent: { reset: { label: "Reset the assistant panel", keys: starts("pervidere.agentOpen", "pervidere.agentWidth"), what: "the assistant panel's width and whether it's open" } },
};

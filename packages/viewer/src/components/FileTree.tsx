import { usePlugins } from "../lib/pluginsStore.ts";
import { TestsSidePanel } from "./tests/TestsSidePanel.tsx";
import { ContractsSidePanel } from "./contracts/ContractsSidePanel.tsx";
import { FlowsSidePanel } from "./flows/FlowsSidePanel.tsx";
import { ErrorBoundary } from "./errors/ErrorBoundary.tsx";
import { RECOVERY } from "./errors/recovery.ts";
import { Panel } from "@pervidere/design-system";
import { isPluginTreeView, TREE_WIDTH, useExplorer } from "../store.ts";
import { sideViewItem } from "../lib/pluginBridge.ts";
import { PluginSidePanel } from "./plugins/PluginView.tsx";
import { ProjectsPanel } from "./projects/ProjectsPanel.tsx";
import { openFolderDialog } from "../lib/openFolder.ts";
import { lowShownOf, topViewsOf, useViewLayout } from "../lib/viewContainers.ts";
import { SplitPlaces } from "./containers/SplitPlaces.tsx";
import type { ReactNode } from "react";
import { HostedView } from "./containers/HostedView.tsx";
import { ViewHostContext } from "./containers/viewHostContext.ts";
import { viewDropProps } from "./containers/viewDrop.ts";

/** The Projects panel's width when it was never resized (two-line rows want more than the tree). */
const PROJECTS_WIDTH = 340;

/**
 * The left sidebar (a view container, R1): the activity bar's pick (`treeView`) — Projects, Tests'
 * side list, a plugin workspace's list, or one of the movable views that live here now (Explorer,
 * Search, Changes, plugin views, and Details or Claude when moved here; components/explorer/SideViewBody
 * draws the first three), and under it, while a view lives in the bottom place, that view with a sash
 * between them (contract IDE-110). Collapsible (folded away entirely, both views together) and resizable,
 * both kept.
 */
export function FileTree() {
  const snapshot = useExplorer((s) => s.snapshot);
  // the Git workspace (GT1) takes the side panel's room too: the side view it came from stays mounted, folded (its tree keeps its state)
  const inGit = useExplorer((s) => s.treeView === "git");
  const open = useExplorer((s) => s.treeOpen) && !inGit;
  const width = useExplorer((s) => s.treeWidth);
  const view = useExplorer((s) => (s.treeView === "git" ? (s.pluginSpace?.back.treeView ?? "project") : s.treeView));
  useViewLayout((s) => s.layout);
  usePlugins((s) => s.runtime);
  usePlugins((s) => s.list);
  usePlugins((s) => s.consents);
  const { setTreeWidth } = useExplorer.getState();
  const resize = { width, onWidthChange: setTreeWidth, min: 200, max: 560, defaultWidth: TREE_WIDTH, side: "left" as const };
  const collapse = { collapsed: !open, strip: null, width: 0 };

  // the views living in the top place now; the one picked, else the first (the picked one may have moved away)
  const here = snapshot ? topViewsOf("left") : [];
  const workspaceItem = isPluginTreeView(view) ? sideViewItem(view.slice("plugin:".length)) : undefined;
  const shown = here.some((v) => v.id === view) ? view : here[0]?.id;
  // the view of the bottom place, under whatever is on top, while something lives there (contract IDE-110)
  const low = snapshot ? lowShownOf("left") : undefined;
  const wide = { width: Math.max(width, 300), onWidthChange: setTreeWidth, min: 300, max: 560, defaultWidth: PROJECTS_WIDTH, side: "left" as const };

  let top: ReactNode;
  let size = resize;
  let folded = collapse;
  let drop = false;
  // the Projects panel (activity bar: Projects): also the side bar with no project open, never folded then
  if (!snapshot || view === "projects" || (view !== "tests" && view !== "contracts" && view !== "flows" && !workspaceItem?.decl.tabs && !shown)) {
    size = wide;
    folded = { collapsed: !!snapshot && !open, strip: null, width: 0 };
    top = (
      <ErrorBoundary area="Projects" kind="panel" recovery={RECOVERY.projects}>
        <ProjectsPanel onOpenFolder={() => openFolderDialog.open()} />
      </ErrorBoundary>
    );
  } else if (view === "tests")
    top = (
      <ErrorBoundary area="Tests" kind="panel" recovery={RECOVERY.tests}>
        <TestsSidePanel />
      </ErrorBoundary>
    );
  else if (view === "contracts")
    top = (
      <ErrorBoundary area="Contracts" kind="panel" recovery={RECOVERY.contracts}>
        <ContractsSidePanel />
      </ErrorBoundary>
    );
  else if (view === "flows") {
    size = wide;
    top = (
      <ErrorBoundary area="Flows" kind="panel" recovery={RECOVERY.loops}>
        <FlowsSidePanel />
      </ErrorBoundary>
    );
  }
  // a plugin workspace's list (design §18): stays with its activity item
  else if (workspaceItem?.decl.tabs)
    top = (
      <ViewHostContext.Provider value={{ container: "left", view, ...(low ? { half: 0 as const } : {}) }}>
        <PluginSidePanel key={workspaceItem.key} item={workspaceItem} />
      </ViewHostContext.Provider>
    );
  else {
    drop = true;
    top = <HostedView id={shown!} container="left" half={low ? 0 : undefined} />;
  }
  return (
    <Panel resize={size} collapse={folded} display="flex" flexDirection="column" overflowY="hidden" data-container="left" {...(drop && !low ? viewDropProps("left") : {})}>
      {low ? <SplitPlaces side="left" top={<div className="pv-split__top">{top}</div>} bottom={<HostedView key={low} id={low} container="left" half={1} />} /> : top}
    </Panel>
  );
}

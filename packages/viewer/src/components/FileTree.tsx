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
import { useViewLayout, viewsInContainer } from "../lib/viewContainers.ts";
import { HostedView } from "./containers/HostedView.tsx";
import { ViewHostContext } from "./containers/viewHostContext.ts";
import { viewDropProps } from "./containers/viewDrop.ts";

/** The Projects panel's width when it was never resized (two-line rows want more than the tree). */
const PROJECTS_WIDTH = 340;

/**
 * The left sidebar (a view container, R1): the activity bar's pick (`treeView`) — Projects, Tests'
 * side list, a plugin workspace's list, or one of the movable views that live here now (Explorer,
 * Search, Changes, plugin views, and Details or Claude when moved here; components/explorer/SideViewBody
 * draws the first three). Collapsible (folded away entirely) and resizable, both kept.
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

  // the views living here now; the one picked, else the first (the picked one may have moved away)
  const here = snapshot ? viewsInContainer("left") : [];
  const workspaceItem = isPluginTreeView(view) ? sideViewItem(view.slice("plugin:".length)) : undefined;
  const shown = here.some((v) => v.id === view) ? view : here[0]?.id;

  // the Projects panel (activity bar: Projects): also the side bar with no project open, never folded then
  if (!snapshot || view === "projects" || (view !== "tests" && view !== "contracts" && view !== "flows" && !workspaceItem?.decl.tabs && !shown))
    return (
      <Panel resize={{ width: Math.max(width, 300), onWidthChange: setTreeWidth, min: 300, max: 560, defaultWidth: PROJECTS_WIDTH, side: "left" }} collapse={{ collapsed: !!snapshot && !open, strip: null, width: 0 }} display="flex" flexDirection="column" overflowY="hidden">
        <ErrorBoundary area="Projects" kind="panel" recovery={RECOVERY.projects}>
          <ProjectsPanel onOpenFolder={() => openFolderDialog.open()} />
        </ErrorBoundary>
      </Panel>
    );
  if (view === "tests")
    return (
      <Panel resize={resize} collapse={collapse} display="flex" flexDirection="column" overflowY="hidden">
        <ErrorBoundary area="Tests" kind="panel" recovery={RECOVERY.tests}>
          <TestsSidePanel />
        </ErrorBoundary>
      </Panel>
    );
  if (view === "contracts")
    return (
      <Panel resize={resize} collapse={collapse} display="flex" flexDirection="column" overflowY="hidden">
        <ErrorBoundary area="Contracts" kind="panel" recovery={RECOVERY.contracts}>
          <ContractsSidePanel />
        </ErrorBoundary>
      </Panel>
    );
  if (view === "flows")
    return (
      <Panel resize={{ width: Math.max(width, 300), onWidthChange: setTreeWidth, min: 300, max: 560, defaultWidth: PROJECTS_WIDTH, side: "left" }} collapse={collapse} display="flex" flexDirection="column" overflowY="hidden">
        <ErrorBoundary area="Flows" kind="panel" recovery={RECOVERY.loops}>
          <FlowsSidePanel />
        </ErrorBoundary>
      </Panel>
    );
  // a plugin workspace's list (design §18): stays with its activity item
  if (workspaceItem?.decl.tabs)
    return (
      <Panel resize={resize} collapse={collapse} display="flex" flexDirection="column" overflowY="hidden">
        <ViewHostContext.Provider value={{ container: "left", view }}>
          <PluginSidePanel key={workspaceItem.key} item={workspaceItem} />
        </ViewHostContext.Provider>
      </Panel>
    );
  return (
    <Panel resize={resize} collapse={collapse} display="flex" flexDirection="column" overflowY="hidden" {...viewDropProps("left")}>
      <HostedView id={shown!} container="left" />
    </Panel>
  );
}

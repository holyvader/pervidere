import { usePlugins } from "../../lib/pluginsStore.ts";
import { AgentPanel } from "../agent/AgentPanel.tsx";
import { DetailsPanel } from "../DetailsPanel.tsx";
import { ErrorBoundary } from "../errors/ErrorBoundary.tsx";
import { RECOVERY } from "../errors/recovery.ts";
import { SideViewBody } from "../explorer/SideViewBody.tsx";
import { PanelView } from "../panels/PanelView.tsx";
import { ContractsSidePanel } from "../contracts/ContractsSidePanel.tsx";
import { FlowsSidePanel } from "../flows/FlowsSidePanel.tsx";
import { ProjectsPanel } from "../projects/ProjectsPanel.tsx";
import { TestsSidePanel } from "../tests/TestsSidePanel.tsx";
import { openFolderDialog } from "../../lib/openFolder.ts";
import { PluginSidePanel } from "../plugins/PluginView.tsx";
import { isPanelView, keyOfView, usePanels } from "../../lib/panels.ts";
import { sideViewItem } from "../../lib/pluginBridge.ts";
import type { ContainerId, ViewId } from "../../lib/viewLayout.ts";
import { useExplorer } from "../../store.ts";
import { ViewBody } from "./viewHost.tsx";
import { ViewHostContext } from "./viewHostContext.ts";

/**
 * One view's body, in whichever container holds it (R1 / R5): Details, Claude, the side views
 * (Projects, Explorer, Search, Changes), the plugins' views, the custom panels and the full views' lists. Each keeps its own error boundary.
 */
export function HostedView({ id, container, half }: { id: ViewId; container: ContainerId; half?: 0 | 1 }) {
  const snapshot = useExplorer((s) => s.snapshot);
  usePlugins((s) => s.list);
  usePlugins((s) => s.runtime);
  usePlugins((s) => s.consents);
  usePanels((s) => s.list);
  let body = null;
  if (id === "details")
    body = (
      <ErrorBoundary area="Details" kind="panel" resetKeys={[snapshot]} recovery={RECOVERY.details}>
        <DetailsPanel />
      </ErrorBoundary>
    );
  else if (id === "claude")
    body = (
      <ErrorBoundary area="Assistant panel" kind="panel" recovery={RECOVERY.agent}>
        <AgentPanel />
      </ErrorBoundary>
    );
  else if (id === "project" || id === "search" || id === "diff") body = <SideViewBody view={id} />;
  else if (id === "projects")
    body = (
      <ErrorBoundary area="Projects" kind="panel" recovery={RECOVERY.projects}>
        <ProjectsPanel onOpenFolder={() => openFolderDialog.open()} />
      </ErrorBoundary>
    );
  // a full view's list (contract IDE-200): in the place its icon lives in, while the view is on
  else if (id === "tests")
    body = (
      <ErrorBoundary area="Tests" kind="panel" recovery={RECOVERY.tests}>
        <TestsSidePanel />
      </ErrorBoundary>
    );
  else if (id === "contracts")
    body = (
      <ErrorBoundary area="Contracts" kind="panel" recovery={RECOVERY.contracts}>
        <ContractsSidePanel />
      </ErrorBoundary>
    );
  else if (id === "flows")
    body = (
      <ErrorBoundary area="Flows" kind="panel" recovery={RECOVERY.loops}>
        <FlowsSidePanel />
      </ErrorBoundary>
    );
  else if (id.startsWith("plugin:")) {
    const item = sideViewItem(id.slice("plugin:".length));
    if (item?.decl.tabs) body = <PluginSidePanel key={item.key} item={item} />;
    else if (item)
      body = (
        <ViewBody display="flex" flexDirection="column" overflowY="hidden">
          <PluginSidePanel key={item.key} item={item} />
        </ViewBody>
      );
  }
  if (isPanelView(id))
    body = (
      <ErrorBoundary area="Panel" kind="panel" resetKeys={[id]} recovery={RECOVERY.details}>
        <ViewBody display="flex" flexDirection="column" overflowY="hidden">
          <PanelView key={id} viewKey={keyOfView(id)} />
        </ViewBody>
      </ErrorBoundary>
    );
  return <ViewHostContext.Provider value={{ container, view: id, half }}>{body}</ViewHostContext.Provider>;
}

import { usePlugins } from "../../lib/pluginsStore.ts";
import { AgentPanel } from "../agent/AgentPanel.tsx";
import { DetailsPanel } from "../DetailsPanel.tsx";
import { ErrorBoundary } from "../errors/ErrorBoundary.tsx";
import { RECOVERY } from "../errors/recovery.ts";
import { SideViewBody } from "../explorer/SideViewBody.tsx";
import { PanelView } from "../panels/PanelView.tsx";
import { PluginSidePanel } from "../plugins/PluginView.tsx";
import { isPanelView, keyOfView, usePanels } from "../../lib/panels.ts";
import { sideViewItem } from "../../lib/pluginBridge.ts";
import type { ContainerId, ViewId } from "../../lib/viewLayout.ts";
import { useExplorer } from "../../store.ts";
import { ViewBody } from "./viewHost.tsx";
import { ViewHostContext } from "./viewHostContext.ts";

/**
 * One view's body, in whichever container holds it (R1 / R5): Details, Claude, the side views
 * (Explorer, Search, Changes), the plugins' views and the custom panels. Each keeps its own error boundary.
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
  else if (id.startsWith("plugin:")) {
    const item = sideViewItem(id.slice("plugin:".length));
    if (item)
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

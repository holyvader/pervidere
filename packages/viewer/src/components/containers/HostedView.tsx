import { usePlugins } from "../../lib/pluginsStore.ts";
import { AgentPanel } from "../agent/AgentPanel.tsx";
import { DetailsPanel } from "../DetailsPanel.tsx";
import { ErrorBoundary } from "../errors/ErrorBoundary.tsx";
import { RECOVERY } from "../errors/recovery.ts";
import { SideViewBody } from "../explorer/SideViewBody.tsx";
import { PluginSidePanel } from "../plugins/PluginView.tsx";
import { sideViewItem } from "../../lib/pluginBridge.ts";
import type { ContainerId, ViewId } from "../../lib/viewLayout.ts";
import { useExplorer } from "../../store.ts";
import { ViewBody } from "./viewHost.tsx";
import { ViewHostContext } from "./viewHostContext.ts";

/**
 * One view's body, in whichever container holds it (R1 / R5): Details, Claude, the side views
 * (Explorer, Search, Changes) and the plugins' views. Each keeps its own error boundary.
 */
export function HostedView({ id, container, half }: { id: ViewId; container: ContainerId; half?: 0 | 1 }) {
  const snapshot = useExplorer((s) => s.snapshot);
  usePlugins((s) => s.list);
  usePlugins((s) => s.runtime);
  usePlugins((s) => s.consents);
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
  return <ViewHostContext.Provider value={{ container, view: id, half }}>{body}</ViewHostContext.Provider>;
}

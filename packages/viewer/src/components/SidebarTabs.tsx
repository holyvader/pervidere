import { IconSplitStack } from "@rae/design-system/icons";
import { useAgent } from "../lib/agent.ts";
import { keyHint } from "../lib/keymap.ts";
import { usePlugins } from "../lib/plugins.ts";
import { canSplit, endDrag, isSplit, revealView, rightContent, setSplit, startDrag, useViewLayout, VIEW_DRAG_TYPE, viewInfo, viewsInContainer } from "../lib/viewContainers.ts";
import type { ViewId } from "../lib/viewLayout.ts";
import { useExplorer } from "../store.ts";
import { useViewHost } from "./containers/viewHostContext.ts";
import { tabMenuState, viewTabMenu } from "./containers/viewMenus.tsx";
import { openMenu } from "./menus/menuHost.ts";
import "./sidebarTabs.css";

/**
 * A view's bar label (R1, VS Code's view titles): in the right sidebar the tabs of its views (Details ·
 * Claude · plugin views; a dot on Claude while it works) and the Split button; in a split half, or in
 * the left sidebar / bottom panel (whose own bars switch views), the view's title alone. Every tab
 * drags to another container (the drop zones) and has the view menu (Move to ▸, Split…).
 */
export function SidebarTabs({ title }: { title?: string } = {}) {
  const host = useViewHost();
  const running = useAgent((s) => s.running);
  // re-render on what changes the tabs: the layout, Claude open, the plugins, a workspace
  useViewLayout((s) => s.layout);
  useAgent((s) => s.open);
  usePlugins((s) => s.list);
  usePlugins((s) => s.consents);
  useExplorer((s) => !!s.pluginSpace);
  const content = host.container === "right" ? rightContent() : undefined;
  const shown: ViewId[] = content ? ("split" in content ? content.split : [content.view]) : [host.view];
  const split = host.container === "right" && isSplit();
  const tabs = host.container === "right" && !split ? viewsInContainer("right").filter((v) => v.id !== "details" || !useExplorer.getState().pluginSpace) : [viewInfo(host.view) ?? { id: host.view, title: title ?? host.view, home: host.container, movable: false }];
  const menu = (e: React.MouseEvent, id: ViewId) => {
    e.stopPropagation();
    openMenu(e, () => {
      const st = tabMenuState(host.container, id, shown, split ? host.half : undefined);
      return st ? viewTabMenu(st) : [];
    }, viewInfo(id)?.title);
  };
  return (
    <span role="tablist" aria-label={host.container === "right" ? "Sidebar" : `${title ?? viewInfo(host.view)?.title ?? "View"} view`} className="rae-sidetabs" onContextMenu={(e) => menu(e, host.view)}>
      {tabs.map((v) => (
        <button
          key={v.id}
          type="button"
          role="tab"
          aria-selected={shown.includes(v.id)}
          className="rae-sidetabs__tab"
          data-menu=""
          data-view={v.id}
          draggable={v.movable}
          title={v.id === "claude" ? `Claude (${keyHint("claude")})` : v.movable ? `${v.title} (drag to move)` : v.title}
          onClick={() => !split && host.container === "right" && revealView(v.id)}
          onContextMenu={(e) => menu(e, v.id)}
          onDragStart={(e) => {
            e.dataTransfer.setData(VIEW_DRAG_TYPE, v.id);
            e.dataTransfer.effectAllowed = "move";
            startDrag(v.id);
          }}
          onDragEnd={endDrag}
        >
          {title && v.id === host.view && !viewInfo(v.id) ? title : v.title}
          {v.id === "claude" && running && <span className="rae-sidetabs__dot" aria-label="working" />}
        </button>
      ))}
      {host.container === "right" && (host.half ?? 0) === 0 && (canSplit() || split) && (
        <button
          type="button"
          className="rae-sidetabs__split"
          aria-pressed={split}
          aria-label={split ? "Unsplit the sidebar" : "Split the sidebar: two views stacked"}
          title={split ? "Unsplit the sidebar" : "Split the sidebar: two views stacked"}
          data-menu=""
          onClick={(e) => {
            e.stopPropagation();
            setSplit(!split);
          }}
          onContextMenu={(e) => menu(e, host.view)}
        >
          <IconSplitStack size={13} />
        </button>
      )}
    </span>
  );
}

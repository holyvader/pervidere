import { isWorking, useAgent } from "../lib/agent.ts";
import { keyHint } from "../lib/keymap.ts";
import { usePlugins } from "../lib/pluginsStore.ts";
import { endDrag, isLowView, lowViewsOf, revealView, rightContent, startDrag, topViewsOf, useViewLayout, VIEW_DRAG_TYPE, viewInfo } from "../lib/viewContainers.ts";
import type { ViewId } from "../lib/viewLayout.ts";
import { useExplorer } from "../store.ts";
import { useViewHost } from "./containers/viewHostContext.ts";
import { tabMenuState, viewTabMenu } from "./containers/viewMenus.tsx";
import { openMenu } from "../lib/menuHost.ts";
import "./sidebarTabs.css";

/**
 * A view's bar label (R1, VS Code's view titles): in the right sidebar the tabs of the views that live in
 * the same place as this one (Details · Claude · plugin views; a dot on Claude while it works), so the
 * top and the bottom view each have their own; in the left sidebar / bottom panel (whose own bars switch
 * views), the view's title alone. Every tab drags to another place (the drop zones) and has the view
 * menu (Move to ▸).
 */
export function SidebarTabs({ title }: { title?: string } = {}) {
  const host = useViewHost();
  const running = useAgent(isWorking);
  // re-render on what changes the tabs: the layout, Claude open, the plugins, a workspace
  useViewLayout((s) => s.layout);
  useAgent((s) => s.open);
  usePlugins((s) => s.list);
  usePlugins((s) => s.consents);
  useExplorer((s) => !!s.pluginSpace);
  const content = host.container === "right" ? rightContent() : undefined;
  const shown: ViewId[] = content ? ("split" in content ? content.split : [content.view]) : [host.view];
  // the right sidebar's tabs are the views of the place this one is in: the top place's over the top view, the bottom place's over the bottom one
  const tabs = host.container === "right" ? (isLowView(host.view) ? lowViewsOf("right") : topViewsOf("right")) : [viewInfo(host.view) ?? { id: host.view, title: title ?? host.view, home: host.container, movable: false }];
  const menu = (e: React.MouseEvent, id: ViewId) => {
    e.stopPropagation();
    openMenu(e, () => {
      const st = tabMenuState(host.container, id, shown);
      return st ? viewTabMenu(st) : [];
    }, viewInfo(id)?.title);
  };
  const dragProps = (id: ViewId, movable: boolean) => ({
    draggable: movable,
    onDragStart: (e: React.DragEvent) => {
      e.dataTransfer.setData(VIEW_DRAG_TYPE, id);
      e.dataTransfer.effectAllowed = "move";
      startDrag(id);
    },
    onDragEnd: endDrag,
  });
  // one view's title (the left sidebar, the bottom panel): a label, not a tab (their bars switch views)
  if (host.container !== "right") {
    const v = tabs[0]!;
    return (
      <span className="pv-sidetabs" data-view-title={v.id} onContextMenu={(e) => menu(e, v.id)}>
        <span className="pv-sidetabs__tab pv-sidetabs__title" title={v.movable ? `${v.title} (drag to move; right-click: Move to)` : v.title} {...dragProps(v.id, v.movable)}>
          {/* (the bottom panel's tab already names it) */}
          {host.container === "bottom" ? null : viewInfo(v.id) ? v.title : (title ?? v.title)}
          {v.id === "claude" && running && <span className="pv-sidetabs__dot" aria-label="working" />}
        </span>
      </span>
    );
  }
  return (
    <span role="tablist" aria-label="Sidebar" className="pv-sidetabs" onContextMenu={(e) => menu(e, host.view)}>
      {tabs.map((v) => (
        <button
          key={v.id}
          type="button"
          role="tab"
          aria-selected={shown.includes(v.id)}
          className="pv-sidetabs__tab"
          data-menu=""
          data-view={v.id}
          title={v.id === "claude" ? `${v.title} (${keyHint("claude")})` : v.movable ? `${v.title} (drag to move)` : v.title}
          onClick={() => revealView(v.id)}
          onContextMenu={(e) => menu(e, v.id)}
          {...dragProps(v.id, v.movable)}
        >
          {v.title}
          {v.id === "claude" && running && <span className="pv-sidetabs__dot" aria-label="working" />}
        </button>
      ))}
    </span>
  );
}

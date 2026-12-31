import { isWorking, useAgent } from "../lib/agent.ts";
import { usePlugins } from "../lib/pluginsStore.ts";
import { endDrag, rightContent, startDrag, useViewLayout, VIEW_DRAG_TYPE, viewInfo } from "../lib/viewContainers.ts";
import type { ViewId } from "../lib/viewLayout.ts";
import { useExplorer } from "../store.ts";
import { useViewHost } from "./containers/viewHostContext.ts";
import { tabMenuState, viewTabMenu } from "./containers/viewMenus.tsx";
import { openMenu } from "../lib/menuHost.ts";
import "./sidebarTabs.css";

/**
 * A view's bar label: its title, in every container (Bart 2026-12-30: no tabs in the right sidebar, it
 * works as the left one does; contract IDE-113). Views are switched from the rails (the activity bar on
 * the left, the right sidebar's icon rail) and the bottom panel's own tabs. The title drags to another
 * place (the drop zones) and has the view menu (the place's views · Move to ▸); a dot on an assistant's
 * while it works.
 */
export function SidebarTabs({ title }: { title?: string } = {}) {
  const host = useViewHost();
  const running = useAgent(isWorking);
  // re-render on what changes the title and its menu: the layout, Claude open, the plugins, a workspace
  useViewLayout((s) => s.layout);
  useAgent((s) => s.open);
  usePlugins((s) => s.list);
  usePlugins((s) => s.consents);
  useExplorer((s) => !!s.pluginSpace);
  const content = host.container === "right" ? rightContent() : undefined;
  const shown: ViewId[] = content ? ("split" in content ? content.split : [content.view]) : [host.view];
  const v = viewInfo(host.view) ?? { id: host.view, title: title ?? host.view, home: host.container, movable: false };
  // a full view's list and Projects have a bar menu of their own (run, refresh, clone…): their Move to is on the icon
  const ownMenu = v.kind === "space" || v.id === "projects";
  const menu = (e: React.MouseEvent, id: ViewId) => {
    if (ownMenu) return;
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
  return (
    <span className="pv-sidetabs" data-view-title={v.id} data-menu="" tabIndex={-1} onContextMenu={(e) => menu(e, v.id)}>
      <span className="pv-sidetabs__tab pv-sidetabs__title" title={v.movable ? `${v.title} (drag to move${ownMenu ? "" : "; right-click: Move to"})` : v.title} {...dragProps(v.id, v.movable)}>
        {/* (the bottom panel's tab already names it) */}
        {host.container === "bottom" ? null : viewInfo(v.id) ? v.title : (title ?? v.title)}
        {v.id === "claude" && running && <span className="pv-sidetabs__dot" aria-label="working" />}
      </span>
    </span>
  );
}

import { IconSplitStack } from "@pervidere/design-system/icons";
import { isWorking, useAgent } from "../lib/agent.ts";
import { keyHint } from "../lib/keymap.ts";
import { usePlugins } from "../lib/pluginsStore.ts";
import { canSplit, endDrag, isSplit, revealView, rightContent, setSplit, startDrag, useViewLayout, VIEW_DRAG_TYPE, viewInfo, viewsInContainer } from "../lib/viewContainers.ts";
import type { ViewId } from "../lib/viewLayout.ts";
import { useExplorer } from "../store.ts";
import { useViewHost } from "./containers/viewHostContext.ts";
import { ViewIcon } from "./containers/viewIcon.tsx";
import { tabMenuState, viewTabMenu } from "./containers/viewMenus.tsx";
import { openMenu } from "../lib/menuHost.ts";
import "./sidebarTabs.css";

/**
 * A view's bar label (R1, VS Code's view titles): in the right sidebar the tabs of its views (Details ·
 * Claude · plugin views; a dot on Claude while it works) and the Split button; in a split half, or in
 * the left sidebar / bottom panel (whose own bars switch views), the view's title alone. Every tab
 * drags to another container (the drop zones) and has the view menu (Move to ▸, Split…).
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
  const split = host.container === "right" && isSplit();
  const tabs = host.container === "right" && !split ? viewsInContainer("right").filter((v) => v.id !== "details" || !useExplorer.getState().pluginSpace) : [viewInfo(host.view) ?? { id: host.view, title: title ?? host.view, home: host.container, movable: false }];
  const menu = (e: React.MouseEvent, id: ViewId) => {
    e.stopPropagation();
    openMenu(e, () => {
      const st = tabMenuState(host.container, id, shown, split ? host.half : undefined);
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
  // one view's title (a split half, the left sidebar, the bottom panel): a label, not a tab (their bars switch views)
  if (host.container !== "right" || split) {
    const v = tabs[0]!;
    return (
      <span className="pv-sidetabs" data-view-title={v.id} onContextMenu={(e) => menu(e, v.id)}>
        <span className={host.container === "right" ? "pv-line pv-sidetabs__title" : "pv-sidetabs__title"} aria-current={host.container === "right" ? "true" : undefined} title={v.movable ? `${v.title} (drag to move; right-click: Move to)` : v.title} {...dragProps(v.id, v.movable)}>
          {host.container === "right" && <ViewIcon id={v.id} size={14} />}
          {/* (the bottom panel's tab already names it) */}
          {host.container === "bottom" ? null : viewInfo(v.id) ? v.title : (title ?? v.title)}
          {v.id === "claude" && running && <span className="pv-sidetabs__dot" aria-label="working" />}
        </span>
        {host.container === "right" && host.half === 0 && <SplitButton split menu={(e) => menu(e, v.id)} />}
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
          className="pv-line"
          data-menu=""
          data-view={v.id}
          title={v.id === "claude" ? `${v.title} (${keyHint("claude")})` : v.movable ? `${v.title} (drag to move)` : v.title}
          onClick={() => revealView(v.id)}
          onContextMenu={(e) => menu(e, v.id)}
          {...dragProps(v.id, v.movable)}
        >
          <ViewIcon id={v.id} size={14} />
          <span>{v.title}</span>
          {v.id === "claude" && running && <i className="pv-sidetabs__dot" aria-label="working" />}
        </button>
      ))}
      {canSplit() && <SplitButton split={false} menu={(e) => menu(e, host.view)} />}
    </span>
  );
}

/** Split / Unsplit the right sidebar (two views stacked). */
function SplitButton({ split, menu }: { split: boolean; menu: (e: React.MouseEvent) => void }) {
  const label = split ? "Unsplit the sidebar" : "Split the sidebar: two views stacked";
  return (
    <button
      type="button"
      className="pv-sidetabs__split"
      aria-pressed={split}
      aria-label={label}
      title={label}
      data-menu=""
      onClick={(e) => {
        e.stopPropagation();
        setSplit(!split);
      }}
      onContextMenu={menu}
    >
      <IconSplitStack size={13} />
    </button>
  );
}

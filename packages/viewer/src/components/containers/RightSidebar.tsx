import { Panel, PANEL_STRIP } from "@pervidere/design-system";
import { memo } from "react";
import { isWorking, useAgent } from "../../lib/agent.ts";
import { usePlugins } from "../../lib/pluginsStore.ts";
import { endDrag, revealView, rightContent, rightViews, startDrag, useViewLayout, VIEW_DRAG_TYPE } from "../../lib/viewContainers.ts";
import { markOf } from "../../lib/viewLayout.ts";
import { SIDEBAR_WIDTH, detailsShown, saveSidebarWidth, useExplorer } from "../../store.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { viewDropProps } from "./viewDrop.ts";
import { HostedView } from "./HostedView.tsx";
import { ViewIcon } from "./viewIcon.tsx";
import { SplitPlaces } from "./SplitPlaces.tsx";
import { railMenu } from "./viewMenus.tsx";
import "./containers.css";

/**
 * The right sidebar, a view container (R1): the views of its top place as tabs (Details, Claude, plugin
 * views, views moved here), and under them, while something lives in its bottom place, that place's
 * view with its own tabs (contract IDE-95). Folded (⌥⌘B, a view's Minimize) it becomes the icon rail
 * (R6), unless the rail is hidden.
 */
export function RightSidebar() {
  const width = useExplorer((s) => s.sidebarWidth);
  const unfolded = useExplorer(detailsShown);
  useExplorer((s) => !!s.pluginSpace);
  const layout = useViewLayout((s) => s.layout);
  useAgent((s) => s.open);
  usePlugins((s) => s.list);
  usePlugins((s) => s.consents);
  const content = rightContent();
  if (!content) return null;
  return (
    <Panel
      resize={{ width, onWidthChange: useExplorer.getState().setSidebarWidth, onWidthCommit: saveSidebarWidth, defaultWidth: SIDEBAR_WIDTH }}
      collapse={{ collapsed: !unfolded, strip: <RightRail />, width: layout.railHidden ? 0 : PANEL_STRIP }}
      display="flex"
      flexDirection="column"
      overflowY="hidden"
      data-container="right"
      {...viewDropProps("right")}
    >
      {"split" in content ? (
        <SplitPlaces side="right" top={<View key={content.split[0]} id={content.split[0]} container="right" half={0} />} bottom={<View key={content.split[1]} id={content.split[1]} container="right" half={1} />} />
      ) : (
        <View key={content.view} id={content.view} container="right" />
      )}
    </Panel>
  );
}

/** The views don't follow the width in React: dragging the edge only lays them out again (a long conversation took 0.5 s a frame to render). */
const View = memo(HostedView);

/**
 * The folded right sidebar (R6): one icon per view, every one of them whatever is shown (Claude's working
 * dot), a click opens it in the place it lives in. The views that come back keep their marks as outlines:
 * a whole hexagon, or its upper and lower half for the top and the bottom view (contract IDE-97).
 */
function RightRail() {
  const running = useAgent(isWorking);
  useAgent((s) => s.open);
  useViewLayout((s) => s.layout);
  const views = rightViews();
  const content = rightContent();
  const pair = content && "split" in content ? content.split : undefined;
  const mark = (id: string) => markOf(id, pair ? pair[0] : content && "view" in content ? content.view : undefined, pair?.[1]);
  return (
    <div
      className="pv-rail"
      role="tablist"
      aria-orientation="vertical"
      aria-label="Right sidebar"
      data-rail=""
      onContextMenu={(e) => views[0] && openMenu(e, railMenu(views[0], views), "Right sidebar")}
      {...viewDropProps("right")}
    >
      {views.map((v) => (
        <div key={v.id} className="pv-rail__item" data-mark={mark(v.id)} data-folded="">
          <button
            type="button"
            role="tab"
            aria-selected={!!mark(v.id)}
            className="pv-rail__btn"
            aria-label={`Show ${v.title}`}
            title={v.id === "claude" && running ? `${v.title} · working` : v.title}
            data-menu=""
            data-view={v.id}
            draggable={v.movable}
            onClick={() => revealView(v.id)}
            onContextMenu={(e) => openMenu(e, railMenu(v, views), v.title)}
            onDragStart={(e) => {
              e.dataTransfer.setData(VIEW_DRAG_TYPE, v.id);
              e.dataTransfer.effectAllowed = "move";
              startDrag(v.id);
            }}
            onDragEnd={endDrag}
          >
            <ViewIcon id={v.id} />
          </button>
          {v.id === "claude" && running && <span className="pv-rail__dot" aria-label="working" />}
        </div>
      ))}
      {/* the rest of the rail: a click unfolds the sidebar as it was */}
      <div className="pv-rail__fill" onClick={() => useExplorer.getState().setDetailsOpen(true)} />
    </div>
  );
}

import { Panel } from "@pervidere/design-system";
import { memo } from "react";
import { isWorking, useAgent } from "../../lib/agent.ts";
import { usePlugins } from "../../lib/pluginsStore.ts";
import { endDrag, revealView, rightContent, rightViews, startDrag, useViewLayout, VIEW_DRAG_TYPE } from "../../lib/viewContainers.ts";
import { markOf, railGroups } from "../../lib/viewLayout.ts";
import { SIDEBAR_WIDTH, detailsShown, saveSidebarWidth, useExplorer } from "../../store.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { viewDropProps } from "./viewDrop.ts";
import { HostedView } from "./HostedView.tsx";
import { ViewIcon } from "./viewIcon.tsx";
import { SplitPlaces } from "./SplitPlaces.tsx";
import { railMenu } from "./viewMenus.tsx";
import "./containers.css";

/**
 * The right sidebar, a view container (R1), built as the left one (Bart 2026-12-30, contract IDE-113):
 * a title over its view, and beside it, at the window's edge, its icon rail, which stays whether the
 * sidebar is open or folded (⌥⌘B, the bar's Minimize) and switches its views. While something lives in
 * its bottom place it shows that place's view under the top one (contract IDE-110). The rail can be
 * hidden (its menu); the views' menus and ⌥⌘B still reach them.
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
    <>
      <Panel
        resize={{ width, onWidthChange: useExplorer.getState().setSidebarWidth, onWidthCommit: saveSidebarWidth, defaultWidth: SIDEBAR_WIDTH }}
        collapse={{ collapsed: !unfolded, strip: null, width: 0 }}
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
      {!layout.railHidden && <RightRail folded={!unfolded} />}
    </>
  );
}

/** The views don't follow the width in React: dragging the edge only lays them out again (a long conversation took 0.5 s a frame to render). */
const View = memo(HostedView);

/**
 * The right sidebar's icon rail (R6), the activity bar's twin at the window's right edge: one icon per
 * view, every one of them whether the sidebar is open or folded (Claude's working dot). A click opens the
 * view in the place it lives in; on the view already shown it folds the sidebar, as the activity bar does.
 * The marks (contract IDE-112): the one view shown has the whole hexagon, of two the top one its upper
 * half and the bottom one its lower half; outlines while the sidebar is folded.
 */
function RightRail({ folded }: { folded: boolean }) {
  const running = useAgent(isWorking);
  useAgent((s) => s.open);
  const layout = useViewLayout((s) => s.layout);
  const views = rightViews();
  const groups = railGroups(views, layout.low);
  const content = rightContent();
  const pair = content && "split" in content ? content.split : undefined;
  const mark = (id: string) => markOf(id, pair ? pair[0] : content && "view" in content ? content.view : undefined, pair?.[1]);
  const icon = (v: (typeof views)[number]) => (
        <div key={v.id} className="pv-rail__item" data-mark={mark(v.id)} data-folded={folded ? "" : undefined}>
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
            onClick={() => (!folded && mark(v.id) ? useExplorer.getState().setDetailsOpen(false) : revealView(v.id))}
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
  );
  return (
    <div
      className="pv-rail pv-rail--edge"
      role="tablist"
      aria-orientation="vertical"
      aria-label="Right sidebar"
      data-rail=""
      onContextMenu={(e) => views[0] && openMenu(e, railMenu(views[0], views), "Right sidebar")}
      {...viewDropProps("right")}
    >
      {groups.top.map(icon)}
      {/* the views that live in the bottom place, under a line: where an icon sits says where it opens (contract IDE-114) */}
      {groups.low.length > 0 && <div className="pv-rail__divider" role="separator" aria-label="Views of the bottom place" data-rail-divider="" />}
      {groups.low.map(icon)}
      {/* the rest of the rail: a click unfolds a folded sidebar as it was */}
      <div className="pv-rail__fill" onClick={() => folded && useExplorer.getState().setDetailsOpen(true)} />
    </div>
  );
}

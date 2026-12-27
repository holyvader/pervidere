import { Panel, PANEL_STRIP } from "@pervidere/design-system";
import { memo, useRef } from "react";
import { isWorking, useAgent } from "../../lib/agent.ts";
import { usePlugins } from "../../lib/pluginsStore.ts";
import { endDrag, revealView, rightContent, rightViews, setSplitRatio, startDrag, useViewLayout, VIEW_DRAG_TYPE } from "../../lib/viewContainers.ts";
import { DEFAULT_RATIO, ratioAt, type ViewId } from "../../lib/viewLayout.ts";
import { SIDEBAR_WIDTH, detailsShown, saveSidebarWidth, useExplorer } from "../../store.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { viewDropProps } from "./viewDrop.ts";
import { HostedView } from "./HostedView.tsx";
import { ViewIcon } from "./viewIcon.tsx";
import { railMenu, sashMenu } from "./viewMenus.tsx";
import "./containers.css";

/**
 * The right sidebar, a view container (R1): its views as tabs (Details, Claude, plugin views, views
 * moved here), or two of them stacked with a sash (split, remembered with its heights). Folded
 * (⌥⌘B, a view's Minimize) it becomes the icon rail (R6), unless the rail is hidden.
 */
export function RightSidebar() {
  const width = useExplorer((s) => s.sidebarWidth);
  const unfolded = useExplorer(detailsShown);
  const space = useExplorer((s) => !!s.pluginSpace);
  const layout = useViewLayout((s) => s.layout);
  const claudeOpen = useAgent((s) => s.open);
  usePlugins((s) => s.list);
  usePlugins((s) => s.consents);
  const content = rightContent();
  // a plugin workspace has its own details: only Claude, when open, stays beside it (as before)
  if (!content || (space && "view" in content && content.view === "claude" && !claudeOpen)) return null;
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
      {"split" in content ? <Split top={content.split[0]} bottom={content.split[1]} ratio={layout.ratio} /> : <View key={content.view} id={content.view} container="right" />}
    </Panel>
  );
}

/** The views don't follow the width in React: dragging the edge only lays them out again (a long conversation took 0.5 s a frame to render). */
const View = memo(HostedView);

const Split = memo(function Split({ top, bottom, ratio }: { top: ViewId; bottom: ViewId; ratio: number }) {
  const box = useRef<HTMLDivElement>(null);
  return (
    <div className="pv-split" ref={box} data-split="">
      <div className="pv-split__half" style={{ flex: `${ratio} 1 0` }} data-half="top">
        <View key={top} id={top} container="right" half={0} />
      </div>
      <div
        role="separator"
        aria-orientation="horizontal"
        aria-label="Resize the split views (double-click to reset)"
        aria-valuenow={Math.round(ratio * 100)}
        aria-valuemin={15}
        aria-valuemax={85}
        tabIndex={0}
        data-menu=""
        className="pv-split__sash"
        onPointerDown={(e) => {
          e.preventDefault();
          const el = e.currentTarget;
          el.setPointerCapture(e.pointerId);
          el.dataset.dragging = "";
          const move = (ev: PointerEvent) => {
            const r = box.current?.getBoundingClientRect();
            if (r) setSplitRatio(ratioAt(ev.clientY, r.top, r.height), false);
          };
          const up = () => {
            delete el.dataset.dragging;
            setSplitRatio(useViewLayout.getState().layout.ratio);
            el.removeEventListener("pointermove", move);
            el.removeEventListener("pointerup", up);
            el.removeEventListener("pointercancel", up);
          };
          el.addEventListener("pointermove", move);
          el.addEventListener("pointerup", up);
          el.addEventListener("pointercancel", up);
        }}
        onDoubleClick={() => setSplitRatio(DEFAULT_RATIO)}
        onKeyDown={(e) => {
          if (e.key === "ArrowUp") setSplitRatio(ratio - 0.05);
          else if (e.key === "ArrowDown") setSplitRatio(ratio + 0.05);
          else return;
          e.preventDefault();
        }}
        onContextMenu={(e) => openMenu(e, sashMenu(), "Split views")}
      />
      <div className="pv-split__half" style={{ flex: `${1 - ratio} 1 0` }} data-half="bottom">
        <View key={bottom} id={bottom} container="right" half={1} />
      </div>
    </div>
  );
});

/** The folded right sidebar (R6): one icon per view (Claude's working dot), a click opens it there. */
function RightRail() {
  const running = useAgent(isWorking);
  useAgent((s) => s.open);
  useViewLayout((s) => s.layout);
  const views = rightViews();
  const content = rightContent();
  const shown = content ? ("split" in content ? content.split : [content.view]) : [];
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
        <div key={v.id} className="pv-rail__item" data-active={shown.includes(v.id) || undefined}>
          <button
            type="button"
            role="tab"
            aria-selected={shown.includes(v.id)}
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

import { Panel, PANEL_STRIP } from "@rae/design-system";
import { useRef } from "react";
import { useAgent } from "../../lib/agent.ts";
import { usePlugins } from "../../lib/plugins.ts";
import { endDrag, revealView, rightContent, rightViews, setSplitRatio, startDrag, useViewLayout, VIEW_DRAG_TYPE } from "../../lib/viewContainers.ts";
import { DEFAULT_RATIO, ratioAt, type ViewId } from "../../lib/viewLayout.ts";
import { SIDEBAR_WIDTH, detailsShown, useExplorer } from "../../store.ts";
import { openMenu } from "../menus/menuHost.ts";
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
      resize={{ width, onWidthChange: useExplorer.getState().setSidebarWidth, defaultWidth: SIDEBAR_WIDTH }}
      collapse={{ collapsed: !unfolded, strip: <RightRail />, width: layout.railHidden ? 0 : PANEL_STRIP }}
      display="flex"
      flexDirection="column"
      overflowY="hidden"
      data-container="right"
      {...viewDropProps("right")}
    >
      {"split" in content ? <Split pair={content.split} ratio={layout.ratio} /> : <HostedView key={content.view} id={content.view} container="right" />}
    </Panel>
  );
}

function Split({ pair, ratio }: { pair: [ViewId, ViewId]; ratio: number }) {
  const box = useRef<HTMLDivElement>(null);
  return (
    <div className="rae-split" ref={box} data-split="">
      <div className="rae-split__half" style={{ flex: `${ratio} 1 0` }} data-half="top">
        <HostedView key={pair[0]} id={pair[0]} container="right" half={0} />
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
        className="rae-split__sash"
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
      <div className="rae-split__half" style={{ flex: `${1 - ratio} 1 0` }} data-half="bottom">
        <HostedView key={pair[1]} id={pair[1]} container="right" half={1} />
      </div>
    </div>
  );
}

/** The folded right sidebar (R6): one icon per view (Claude's working dot), a click opens it there. */
function RightRail() {
  const running = useAgent((s) => s.running);
  useAgent((s) => s.open);
  useViewLayout((s) => s.layout);
  const views = rightViews();
  const content = rightContent();
  const shown = content ? ("split" in content ? content.split : [content.view]) : [];
  return (
    <div
      className="rae-rail"
      role="tablist"
      aria-orientation="vertical"
      aria-label="Right sidebar"
      data-rail=""
      onContextMenu={(e) => views[0] && openMenu(e, railMenu(views[0], views), "Right sidebar")}
      {...viewDropProps("right")}
    >
      {views.map((v) => (
        <div key={v.id} className="rae-rail__item" data-active={shown.includes(v.id) || undefined}>
          <button
            type="button"
            role="tab"
            aria-selected={shown.includes(v.id)}
            className="rae-rail__btn"
            aria-label={`Show ${v.title}`}
            title={v.id === "claude" && running ? "Claude · working" : v.title}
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
          {v.id === "claude" && running && <span className="rae-rail__dot" aria-label="working" />}
        </div>
      ))}
      {/* the rest of the rail: a click unfolds the sidebar as it was */}
      <div className="rae-rail__fill" onClick={() => useExplorer.getState().setDetailsOpen(true)} />
    </div>
  );
}

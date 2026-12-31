import { Panel } from "@pervidere/design-system";
import { memo } from "react";
import { useAgent } from "../../lib/agent.ts";
import { usePlugins } from "../../lib/pluginsStore.ts";
import { railGroupsOf, railOf, rightContent, useViewLayout } from "../../lib/viewContainers.ts";
import type { ViewInfo } from "../../lib/viewLayout.ts";
import { SIDEBAR_WIDTH, detailsShown, saveSidebarWidth, useExplorer } from "../../store.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { viewDropProps } from "./viewDrop.ts";
import { HostedView } from "./HostedView.tsx";
import { useRailIcons } from "./railIcons.tsx";
import { iconDragProps, railDropProps } from "./railDrop.ts";
import { RailBadge, RailDropLine } from "./RailParts.tsx";
import { SplitPlaces } from "./SplitPlaces.tsx";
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
  useViewLayout((s) => s.covered);
  useAgent((s) => s.open);
  usePlugins((s) => s.list);
  usePlugins((s) => s.consents);
  const content = rightContent();
  // nothing to show beside a full view: it takes the rail's room too, unless the rail holds an icon that is nowhere else
  if (!content && !railOf("right").some((v) => v.kind)) return null;
  return (
    <>
      <Panel
        resize={{ width, onWidthChange: useExplorer.getState().setSidebarWidth, onWidthCommit: saveSidebarWidth, defaultWidth: SIDEBAR_WIDTH }}
        collapse={{ collapsed: !unfolded || !content, strip: null, width: 0 }}
        display="flex"
        flexDirection="column"
        overflowY="hidden"
        data-container="right"
        {...viewDropProps("right")}
      >
        {!content ? null : "split" in content ? (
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
 * The right sidebar's icon rail (R6), the activity bar's twin at the window's right edge: every icon that
 * lives on the right, whether the sidebar is open or folded (its own views, and any icon moved here;
 * containers/railIcons.tsx). A click opens the view in the place it lives in; on the view already shown it
 * folds the sidebar, as the activity bar does. The marks (contract IDE-112): the one view shown has the whole
 * hexagon, of two the top one its upper half and the bottom one its lower half; outlines while folded.
 */
function RightRail({ folded }: { folded: boolean }) {
  const { icons, shown } = useRailIcons("right");
  const groups = railGroupsOf("right", shown);
  const icon = ({ id }: ViewInfo) => {
    const i = icons.get(id)!;
    return (
      <div key={id} className="pv-rail__item" data-mark={i.mark} data-folded={i.view.kind ? undefined : folded ? "" : undefined} data-icon={id} data-rail-spot={i.group}>
        <button type="button" role="tab" aria-selected={!!i.mark} className="pv-rail__btn" aria-label={i.view.kind ? i.label : `Show ${i.view.title}`} title={id === "claude" && i.badge ? `${i.label} · working` : i.label} data-menu="" data-view={id} onClick={i.run} onContextMenu={(e) => openMenu(e, i.menu, i.view.title)} {...iconDragProps(i.view)}>
          {i.icon}
        </button>
        {id === "claude" && i.badge ? <span className="pv-rail__dot" aria-label="working" /> : <RailBadge badge={i.badge} tone={i.badgeTone} />}
      </div>
    );
  };
  return (
    <div className="pv-rail pv-rail--edge" role="tablist" aria-orientation="vertical" aria-label="Right sidebar" data-rail="" onContextMenu={(e) => shown[0] && openMenu(e, icons.get(shown[0].id)!.menu, "Right sidebar")} {...railDropProps("right")}>
      {groups.top.map(icon)}
      {/* the icons that live in the bottom place, under a line: where an icon sits says where it opens (contract IDE-114) */}
      {groups.low.length > 0 && <div className="pv-rail__divider" role="separator" aria-label="Views of the bottom place" data-rail-divider="" />}
      {groups.low.map(icon)}
      {/* the rest of the rail: a click unfolds a folded sidebar as it was */}
      <div className="pv-rail__fill" onClick={() => folded && useExplorer.getState().setDetailsOpen(true)} />
      <RailDropLine side="right" />
    </div>
  );
}

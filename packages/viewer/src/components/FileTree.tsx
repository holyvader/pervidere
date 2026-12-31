import { usePlugins } from "../lib/pluginsStore.ts";
import { Panel } from "@pervidere/design-system";
import { TREE_WIDTH, useExplorer } from "../store.ts";
import { leftOpen, leftTop, lowShownOf, useViewLayout } from "../lib/viewContainers.ts";
import { SplitPlaces } from "./containers/SplitPlaces.tsx";
import { HostedView } from "./containers/HostedView.tsx";
import { viewDropProps } from "./containers/viewDrop.ts";

/** The Projects panel's width when it was never resized (two-line rows want more than the tree). */
const PROJECTS_WIDTH = 340;

/** Lists with two-line rows want more room than the tree. */
const WIDE = ["projects", "flows"];

/**
 * The left sidebar (a view container, R1): the view of its top place (`leftTop`: the activity bar's pick, or
 * the list of the full view on screen while its icon lives there) and under it, while something lives in the
 * bottom place, that view with a sash between them (contract IDE-110). With no project open it is the Projects
 * list, never folded. Collapsible (folded away entirely, both views together) and resizable, both kept.
 */
export function FileTree() {
  const snapshot = useExplorer((s) => s.snapshot);
  // (the Git workspace takes the side panel's room too: the side view it came from stays mounted, folded; its tree keeps its state)
  const open = useExplorer(leftOpen);
  const width = useExplorer((s) => s.treeWidth);
  useExplorer((s) => s.treeView);
  useExplorer((s) => s.pluginSpace);
  useViewLayout((s) => s.layout);
  useViewLayout((s) => s.covered);
  usePlugins((s) => s.runtime);
  usePlugins((s) => s.list);
  usePlugins((s) => s.consents);
  const { setTreeWidth } = useExplorer.getState();
  const top = snapshot ? leftTop() : "projects";
  const low = snapshot ? lowShownOf("left") : undefined;
  // everything moved away: no panel, only the rail
  if (!top && !low) return null;
  const wide = WIDE.includes(top ?? "") || WIDE.includes(low ?? "");
  const resize = wide
    ? { width: Math.max(width, 300), onWidthChange: setTreeWidth, min: 300, max: 560, defaultWidth: PROJECTS_WIDTH, side: "left" as const }
    : { width, onWidthChange: setTreeWidth, min: 200, max: 560, defaultWidth: TREE_WIDTH, side: "left" as const };
  return (
    <Panel resize={resize} collapse={{ collapsed: !!snapshot && !open, strip: null, width: 0 }} display="flex" flexDirection="column" overflowY="hidden" data-container="left" {...(snapshot && !low ? viewDropProps("left") : {})}>
      {top && low ? (
        <SplitPlaces side="left" top={<div className="pv-split__top"><HostedView id={top} container="left" half={0} /></div>} bottom={<HostedView key={low} id={low} container="left" half={1} />} />
      ) : (
        <HostedView id={(top ?? low)!} container="left" />
      )}
    </Panel>
  );
}

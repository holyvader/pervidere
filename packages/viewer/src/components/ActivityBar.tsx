import { ActionIconButton, Box, Flex } from "@pervidere/design-system";
import { useExplorer } from "../store.ts";
import { openMenu } from "../lib/menuHost.ts";
import { usePlugins } from "../lib/pluginsStore.ts";
import { usePanels } from "../lib/panels.ts";
import { railGroupsOf, useViewLayout } from "../lib/viewContainers.ts";
import type { ViewInfo } from "../lib/viewLayout.ts";
import { openRailMenu, type RailIcon, useRailIcons } from "./containers/railIcons.tsx";
import { RailBadge, RailDropLine } from "./containers/RailParts.tsx";
import { iconDragProps, railDropProps } from "./containers/railDrop.ts";

/**
 * The left edge, as in VS Code's activity bar: Projects, Explorer, Search, Changes, the full views (Git, Tests,
 * Contracts, Agents & flows, a plugin's workspace), the plugins' views and the custom panels, and at the foot
 * Scripts (the bottom panel's tab) and Settings. The active one's icon again folds the side panel away, and
 * back. Every icon can be dragged to another place or another spot, on this rail or the right one (contracts
 * IDE-200, IDE-201); what each one says and does is in containers/railIcons.tsx, for both rails.
 * With no project open: Projects and Settings, wherever they were moved.
 */
export function ActivityBar() {
  const project = useExplorer((s) => !!s.snapshot);
  const layout = useViewLayout((s) => s.layout);
  usePlugins((s) => s.list);
  usePlugins((s) => s.consents);
  usePlugins((s) => s.runtime);
  usePanels((s) => s.list);
  const { icons, shown } = useRailIcons("left");
  const g = railGroupsOf("left", shown);
  // the rail's groups (contract IDE-114): the icons of the top place, under a line those of the bottom place, and the foot
  const item = (v: ViewInfo) => <Item key={v.id} icon={icons.get(v.id)!} />;
  // the plugins' icons start behind a hairline while the order is the usual one
  const firstPlugin = layout.order.left ? undefined : g.top.find((v) => v.id.startsWith("plugin:"))?.id;
  return (
    <Flex {...railDropProps("left")} onContextMenu={(e) => openRailMenu(e, "left")} data-activity-bar="" role="tablist" aria-label="Side views" aria-orientation="vertical" direction="column" align="center" gap="1" py="1.5" w="40px" flexShrink={0} bg="panel.bg" borderRightWidth="1px" borderColor="border" position="relative">
      {project ? (
        <>
          {g.top.flatMap((v) => (v.id === firstPlugin ? [<Box key="plugins" w="16px" h="1px" bg="border" my="2" />, item(v)] : [item(v)]))}
          {g.low.length > 0 && <Box w="22px" h="1px" bg="fg.subtle" my="2" flexShrink={0} role="separator" aria-label="Views of the bottom place" data-rail-divider="" />}
          {g.low.map(item)}
          <Box flex="1" />
          {g.foot.map(item)}
        </>
      ) : (
        <>
          <Item icon={icons.get("projects")!} />
          <Box flex="1" />
          <Item icon={icons.get("settings")!} />
        </>
      )}
      <RailDropLine side="left" />
    </Flex>
  );
}

function Item({ icon: i }: { icon: RailIcon }) {
  const { mark, folded } = i;
  const filled = mark === "full" && !folded;
  return (
    <Box position="relative" w="full" display="flex" justifyContent="center" data-mark={mark} data-folded={mark && folded ? "" : undefined} data-view={i.view.id} data-icon={i.view.id} data-rail-spot={i.group} {...iconDragProps(i.view)} onContextMenu={(e) => openMenu(e, i.menu, i.label)}>
      <ActionIconButton role="tab" aria-selected={i.active} label={i.label} icon={i.icon} size="sm" className={filled ? "pv-hexview" : mark ? "pv-hexmark" : undefined} data-menu="" data-mark={mark} data-folded={mark && folded ? "" : undefined} color={mark ? undefined : "fg.subtle"} onClick={i.run} />
      <RailBadge badge={i.badge} tone={i.badgeTone} />
    </Box>
  );
}

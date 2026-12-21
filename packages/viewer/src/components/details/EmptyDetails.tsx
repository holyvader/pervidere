import { ActionIconButton, Box, Flex, KindTile, Panel, PanelBar, Text, textPx } from "@rae/design-system";
import { IconDetailsClose, IconSelect } from "@rae/design-system/icons";
import { KIND_META } from "../../lib/kinds.tsx";
import { displayName } from "../../lib/displayName.ts";
import { SIDEBAR_WIDTH, useExplorer } from "../../store.ts";
import { DetailsStrip } from "../DetailsStrip.tsx";
import { SidebarTabs } from "../SidebarTabs.tsx";
import { usePreviewDebug } from "../../lib/previewDebug.ts";
import { isMac, keyHint } from "../../lib/keymap.ts";
import { openElementMenu } from "../menus/elementMenuHost.ts";
import { openMenu } from "../menus/menuHost.ts";
import { isEditable, selectedTextAt, selectionGroup } from "../menus/textMenu.tsx";
import { groups } from "../menus/elementMenu.tsx";

/**
 * The details panel with no one element to show: nothing selected, or several on the diagram. It
 * stays where it is, as an IDE's sidebar does (only Minimize hides it), so the view beside it
 * never jumps. Several selected: their list, a click shows one's details (an inspection: the
 * diagram's selection stays).
 */
export function EmptyDetails({ ids }: { ids: string[] }) {
  const sidebarWidth = useExplorer((s) => s.sidebarWidth);
  const detailsOpen = useExplorer((s) => s.detailsOpen);
  const snapshot = useExplorer((s) => s.snapshot);
  const { setSidebarWidth, setDetailsOpen, inspect } = useExplorer.getState();
  const nodes = ids.map((id) => snapshot?.nodes[id]).filter((n) => !!n);
  // Debug on in a live preview: how to get a component's live values
  const debugging = usePreviewDebug((s) => s.on && !!s.bridge);
  return (
    <Panel
      onContextMenu={(e) =>
        !isEditable(e.target) &&
        openMenu(e, () => groups(selectionGroup(selectedTextAt(e.target)), [{ type: "item", value: "min", label: "Minimize details", onSelect: () => setDetailsOpen(false) }]))
      }
      resize={{ width: sidebarWidth, onWidthChange: setSidebarWidth, defaultWidth: SIDEBAR_WIDTH }}
      collapse={{ collapsed: !detailsOpen, strip: <DetailsStrip name={nodes.length ? `${nodes.length} selected` : "Details"} tile={null} /> }}
    >
      <PanelBar label={<SidebarTabs />} sticky>
        <ActionIconButton label={`Minimize the details (${keyHint("detailsToggle")})`} icon={<IconDetailsClose />} size="2xs" color="fg.subtle" onClick={() => setDetailsOpen(false)} />
      </PanelBar>
      {nodes.length ? (
        <Box px="3.5" py="3">
          <Text textStyle="sectionLabel" color="fg.muted" mb="2">
            {nodes.length} selected
          </Text>
          {nodes.map((n) => {
            const Icon = KIND_META[n.kind].icon;
            return (
              <Flex
                key={n.id}
                as="button"
                w="full"
                align="center"
                gap="2"
                px="1.5"
                h={textPx(26)}
                rounded="l1"
                cursor="pointer"
                textAlign="left"
                _hover={{ bg: "bg.subtle" }}
                onClick={() => inspect(n.id)}
                onContextMenu={(e) => openElementMenu(e, n.id)}
                title={`Show the details of ${displayName(n)}`}
              >
                <KindTile kind={n.kind} size={18}>
                  <Icon size={13} />
                </KindTile>
                <Text truncate fontSize={textPx(12.5)}>
                  {displayName(n)}
                </Text>
                <Text truncate ml="auto" fontSize="2xs" color="fg.subtle" fontFamily="mono">
                  {n.filePath}
                </Text>
              </Flex>
            );
          })}
        </Box>
      ) : (
        <Flex direction="column" align="center" textAlign="center" gap="2" px="6" pt="16" color="fg.subtle">
          <IconSelect size={22} aria-hidden />
          <Text fontWeight="semibold" color="fg.muted">
            Nothing selected
          </Text>
          <Text fontSize={textPx(12)} maxW="260px">
            {debugging
              ? `Debug is on: ${isMac ? "⌥" : "Alt+"}click a component in the live preview (or use Inspect, ${isMac ? "⌘⇧C" : "Ctrl+Shift+C"}) to see its live props, hooks and how often it rendered. ×N in the Render tree counts renders.`
              : "Select an element in any view or in the Explorer to see its props, what it renders and what uses it."}
          </Text>
        </Flex>
      )}
    </Panel>
  );
}

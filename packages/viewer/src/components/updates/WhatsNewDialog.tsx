import { Box, Button, chakra, Checkbox, Flex, Modal, SegmentedControl, Text, textPx } from "@pervidere/design-system";
import { IconChevronRight } from "@pervidere/design-system/icons";
import { useMemo, type MouseEvent as ReactMouseEvent } from "react";
import { APP_VERSION, RELEASE_COMMITS, RELEASES } from "../../lib/releaseNotes.ts";
import { setUpdatesSetting, useUpdatesSettings } from "../../lib/updatesSettings.ts";
import { closeWhatsNew, setAllExpanded, setWhatsNewSource, showAllItems, toggleItem, useWhatsNew, whatsNewItems, type WhatsNewItem, type WhatsNewSource } from "../../lib/whatsNew.ts";
import { useExplorer } from "../../store.ts";
import { openMenu } from "../menus/menuHost.ts";
import { whatsNewAreaEntries, whatsNewRowEntries } from "./updatesMenus.tsx";

/*
 * What's new (lib/whatsNew.ts): the app's changes since the version last seen, from the bundled
 * CHANGELOG.md (commits for versions it doesn't cover, or all commits with the Commits switch).
 * Each row folds its details; the first `limit` rows show, "Show all" the rest.
 */

const SOURCES = [
  { value: "changelog", label: "Changelog" },
  { value: "commits", label: "Commits" },
];

const openSettings = () => {
  closeWhatsNew();
  useExplorer.getState().setSettingsOpen(true, "Updates");
};

export function WhatsNewDialog() {
  const open = useWhatsNew((s) => s.open);
  const since = useWhatsNew((s) => s.since);
  const source = useWhatsNew((s) => s.source);
  const all = useWhatsNew((s) => s.all);
  const expanded = useWhatsNew((s) => s.expanded);
  const enabled = useUpdatesSettings((s) => s.whatsNew);
  const setEnabled = (on: boolean) => setUpdatesSetting("whatsNew", on);
  const current = APP_VERSION;
  const items = useMemo(() => (current ? whatsNewItems(RELEASES, RELEASE_COMMITS, since, current, source) : []), [current, since, source]);
  const raw = useUpdatesSettings((s) => s.limit);
  const limit = Number.isInteger(raw) && raw > 0 ? raw : 5;
  const shown = all ? items : items.slice(0, limit);
  const allExpanded = shown.length > 0 && shown.every((x) => !x.body || expanded[x.key]);

  const areaMenu = (e: ReactMouseEvent | MouseEvent) =>
    openMenu(
      e,
      () =>
        whatsNewAreaEntries(items, {
          allExpanded,
          setExpanded: (on) => setAllExpanded(shown.filter((x) => x.body).map((x) => x.key), on),
          showAll: !all && items.length > limit ? () => showAllItems() : undefined,
          source,
          setSource: setWhatsNewSource,
          settings: openSettings,
          turnOff: () => setEnabled(false),
        }),
      "What's new",
    );

  return (
    <Modal
      open={open}
      onOpenChange={(o) => !o && closeWhatsNew()}
      size="md"
      title="What's new in Pervidere"
      description={
        <span data-testid="whats-new-versions">
          {since ? `${since} → ${current}` : `Version ${current}`} · {items.length} {items.length === 1 ? "change" : "changes"}
        </span>
      }
      onContextMenu={areaMenu}
      footer={
        <Flex align="center" gap="3" w="full">
          <Text fontSize={textPx(12)} color="fg.muted">
            {items.length > shown.length ? `Showing ${shown.length} of ${items.length}` : null}
          </Text>
          {items.length > shown.length && (
            <Button size="2xs" variant="ghost" onClick={() => showAllItems()}>
              Show all
            </Button>
          )}
          <Box ms="auto">
            <Checkbox size="xs" checked={enabled} onCheckedChange={setEnabled}>
              <Text fontSize={textPx(12)}>Show after updates</Text>
            </Checkbox>
          </Box>
          <Button size="sm" colorPalette="accent" onClick={closeWhatsNew}>
            Got it
          </Button>
        </Flex>
      }
    >
      <Box fontSize={textPx(13)} data-testid="whats-new" onContextMenu={(e) => e.target === e.currentTarget && areaMenu(e)}>
        <Flex align="center" justify="space-between" mb="2" onContextMenu={areaMenu}>
          <SegmentedControl label="Source" value={source} onValueChange={(v) => setWhatsNewSource(v as WhatsNewSource)} options={SOURCES} />
          <Button size="2xs" variant="ghost" disabled={!shown.some((x) => x.body)} onClick={() => setAllExpanded(shown.filter((x) => x.body).map((x) => x.key), !allExpanded)}>
            {allExpanded ? "Collapse all" : "Expand all"}
          </Button>
        </Flex>
        {!items.length ? (
          <Text color="fg.muted" py="3" onContextMenu={areaMenu}>
            Nothing listed for this version.
          </Text>
        ) : (
          <Box as="ul" listStyleType="none" m="0" p="0" aria-label="Changes">
            {shown.map((x) => (
              <ChangeRow key={x.key} item={x} expanded={!!expanded[x.key]} onToggle={() => toggleItem(x.key)} onSettings={openSettings} />
            ))}
          </Box>
        )}
        {source === "commits" && (
          <Text mt="2" fontSize={textPx(11.5)} color="fg.subtle" onContextMenu={areaMenu}>
            Commit titles are the fallback for versions the changelog doesn't cover.
          </Text>
        )}
      </Box>
    </Modal>
  );
}

/** One change, its details folded (also the update dialog's). */
export function ChangeRow({ item, expanded, onToggle, onSettings }: { item: WhatsNewItem; expanded: boolean; onToggle: () => void; onSettings: () => void }) {
  const toggle = () => item.body && onToggle();
  return (
    <Box as="li" data-whats-new-row={item.key}>
      <chakra.button
        type="button"
        data-menu=""
        display="flex"
        w="full"
        alignItems="flex-start"
        gap="2.5"
        px="2"
        py="1.5"
        rounded="l2"
        textAlign="left"
        cursor={item.body ? "pointer" : "default"}
        _hover={{ bg: "bg.muted" }}
        aria-expanded={item.body ? expanded : undefined}
        onClick={toggle}
        onContextMenu={(e: ReactMouseEvent) => openMenu(e, () => whatsNewRowEntries(item, expanded, { toggle, settings: onSettings }), item.title)}
      >
        <Box as="span" pt="0.5" color="fg.subtle" visibility={item.body ? "visible" : "hidden"} transform={expanded ? "rotate(90deg)" : undefined} flexShrink={0}>
          <IconChevronRight size={12} aria-hidden />
        </Box>
        <Text as="span" fontFamily="mono" fontSize={textPx(11)} color="fg.muted" w="44px" flexShrink={0} pt="0.5">
          {item.version}
        </Text>
        {item.tag && (
          <Text as="span" fontSize={textPx(10)} fontWeight="semibold" textTransform="uppercase" letterSpacing="0.04em" color="fg.muted" bg="bg.muted" rounded="l1" px="1.5" py="0.5" flexShrink={0}>
            {item.tag}
          </Text>
        )}
        <Text as="span" flex="1" minW="0" fontWeight="medium">
          {item.title}
          {item.pr && (
            <Text as="span" color="fg.subtle" fontWeight="normal">
              {" "}
              {item.pr}
            </Text>
          )}
        </Text>
      </chakra.button>
      {expanded && item.body && (
        <Text
          pl="74px"
          pr="2"
          pb="2"
          color="fg.muted"
          fontSize={textPx(12.5)}
          whiteSpace="pre-line"
          fontFamily={item.sha ? "mono" : undefined}
          onContextMenu={(e: ReactMouseEvent) => openMenu(e, () => whatsNewRowEntries(item, expanded, { toggle, settings: onSettings }), item.title)}
        >
          {item.body}
        </Text>
      )}
    </Box>
  );
}

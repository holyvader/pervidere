import { Box, chakra, Text, textPx } from "@pervidere/design-system";
import { IconChevronRight } from "@pervidere/design-system/icons";
import type { MouseEvent as ReactMouseEvent } from "react";
import type { WhatsNewItem } from "../../lib/whatsNew.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { whatsNewRowEntries } from "./updatesMenus.tsx";

/** One change of the app, its details folded: What's new on the Welcome tab (`flush`: a row of a card; `short`: without its version) and the update dialog. */
export function ChangeRow({ item, expanded, onToggle, flush, short }: { item: WhatsNewItem; expanded: boolean; onToggle: () => void; flush?: boolean; short?: boolean }) {
  const toggle = () => item.body && onToggle();
  const menu = (e: ReactMouseEvent) => openMenu(e, () => whatsNewRowEntries(item, expanded, { toggle }), item.title);
  return (
    <Box as="li" data-whats-new-row={item.key}>
      <chakra.button
        type="button"
        data-menu=""
        display="flex"
        w="full"
        alignItems="flex-start"
        gap="2.5"
        px={flush ? "3.5" : "2"}
        py={flush ? "2.5" : "1.5"}
        rounded={flush ? undefined : "l2"}
        textAlign="left"
        cursor={item.body ? "pointer" : "default"}
        _hover={{ bg: "bg.muted" }}
        aria-expanded={item.body ? expanded : undefined}
        onClick={toggle}
        onContextMenu={menu}
      >
        <Box as="span" pt="0.5" color="fg.subtle" visibility={item.body ? "visible" : "hidden"} transform={expanded ? "rotate(90deg)" : undefined} flexShrink={0}>
          <IconChevronRight size={12} aria-hidden />
        </Box>
        {!short && (
          <Text as="span" fontFamily="mono" fontSize={textPx(11)} color="fg.muted" w="44px" flexShrink={0} pt="0.5">
            {item.version}
          </Text>
        )}
        {item.tag && (
          <Text as="span" fontSize={textPx(10)} fontWeight="semibold" textTransform="uppercase" letterSpacing="0.04em" color={item.tag === "New" ? "accent.contrast" : "fg.muted"} bg={item.tag === "New" ? "accent.solid" : "bg.emphasized"} rounded="l1" w="52px" textAlign="center" py="0.5" flexShrink={0}>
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
          pl={`${(flush ? 14 : 8) + 22 + (short ? 0 : 54) + (item.tag ? 62 : 0)}px`}
          pr={flush ? "3.5" : "2"}
          pb={flush ? "3" : "2"}
          color="fg.muted"
          fontSize={textPx(12.5)}
          whiteSpace="pre-line"
          fontFamily={item.sha ? "mono" : undefined}
          onContextMenu={menu}
        >
          {item.body}
        </Text>
      )}
    </Box>
  );
}

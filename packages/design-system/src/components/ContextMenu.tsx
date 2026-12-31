import { Box, Menu, Portal, Text } from "@chakra-ui/react";
import { ChevronRight } from "lucide-react";
import { type ReactNode, type RefObject, useEffect, useRef } from "react";
import { useOwnWindow } from "../mirrorLook.ts";
import { filterMenuEntries } from "./menuEntriesFilter.ts";

export type MenuEntry =
  | {
      type: "item";
      value: string;
      label: ReactNode;
      onSelect: () => void;
      icon?: ReactNode;
      /** Right-aligned hint: a shortcut, a count, "on canvas"… */
      hint?: ReactNode;
      disabled?: boolean;
      /** A second, smaller line under the label (and its tooltip): e.g. why the item is disabled. */
      note?: string;
    }
  | { type: "separator" }
  | { type: "label"; label: ReactNode }
  | { type: "submenu"; value: string; label: ReactNode; icon?: ReactNode; hint?: ReactNode; entries: MenuEntry[]; disabled?: boolean };

export interface ContextMenuProps {
  /** Where it opens (client coordinates); null = closed. */
  at: { x: number; y: number } | null;
  onClose: () => void;
  entries: MenuEntry[];
  /** Optional header above the entries. */
  title?: ReactNode;
  /** Where it's rendered: inside a modal dialog, the dialog (outside it, the dialog's layer would take the pointer away). */
  container?: RefObject<HTMLElement | null>;
}

/*
 * Where focus was when a menu was asked for (a right-click focuses its row first; ⇧F10 dispatches a
 * contextmenu on the focused element): it goes back there when the menu closes and leaves focus on
 * nothing (Escape, an entry that opens nothing), so the keyboard carries on from the same row (design
 * §5). Recorded in the capture phase, before any handler opens a menu.
 */
let focusBefore: { el: HTMLElement | null; at: number } = { el: null, at: 0 };
/** Menus open now: focus never goes back while another menu has opened meanwhile. */
let openNow = 0;
if (typeof window !== "undefined")
  window.addEventListener(
    "contextmenu",
    () => {
      const a = document.activeElement;
      focusBefore = { el: a instanceof HTMLElement && a !== document.body ? a : null, at: Date.now() };
    },
    true,
  );

/** Over everything on screen: also the tooltip or card the right-click was in (the library's menus are under its tooltips). */
const OVER_ALL = { "--menu-z-index": "calc(var(--chakra-z-index-tooltip) + 1)" };

/** A right-click menu at a point, with nested submenus. One instance serves the whole canvas. */
export function ContextMenu({ at, onClose, entries, title, container }: ContextMenuProps) {
  // a click into a frame (Live preview's page) never reaches this document as an outside click; the
  // window losing focus to it, or to another app, closes the menu too
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });
  const open = !!at;
  const own = useOwnWindow();
  useEffect(() => {
    if (!open) return;
    const onBlur = () => close.current();
    own.addEventListener("blur", onBlur);
    // (a menu opened some other way than a right-click / ⇧F10 has nothing to go back to)
    const back = Date.now() - focusBefore.at < 1000 ? focusBefore.el : null;
    openNow++;
    return () => {
      openNow--;
      own.removeEventListener("blur", onBlur);
      // once the menu has gone (it fades out holding focus, then focus falls to nothing), and only
      // then: a dialog an entry opened, or another menu, keeps the focus it took
      if (!back) return;
      const t0 = Date.now();
      const tick = () => {
        if (openNow || !back.isConnected || Date.now() - t0 > 1500) return;
        const a = document.activeElement;
        if (!a || a === document.body) return back.focus({ preventScroll: true });
        if (a.closest("[role=menu]")) setTimeout(tick, 30);
      };
      setTimeout(tick, 30);
    };
  }, [open, own]);
  return (
    <Menu.Root
      open={!!at}
      anchorPoint={at ?? undefined}
      // No trigger element: the menu is anchored to the pointer's point.
      positioning={{ placement: "bottom-start", gutter: 2, getAnchorRect: () => (at ? { x: at.x, y: at.y, width: 0, height: 0 } : null) }}
      onOpenChange={(e) => !e.open && onClose()}
      onSelect={() => onClose()}
      size="sm"
      lazyMount
      unmountOnExit
    >
      <Portal container={container}>
        <Menu.Positioner>
          <Menu.Content css={OVER_ALL} minW="64" maxW="sm" rounded="l3" shadow="popover">
            {title && (
              <Box px="2" py="1.5" borderBottomWidth="1px" borderColor="border" mb="1">
                {title}
              </Box>
            )}
            <Entries entries={at ? filterMenuEntries(entries) : entries} />
          </Menu.Content>
        </Menu.Positioner>
      </Portal>
    </Menu.Root>
  );
}

function Entries({ entries }: { entries: MenuEntry[] }) {
  return (
    <>
      {entries.map((e, i) => {
        switch (e.type) {
          case "separator":
            return <Menu.Separator key={i} />;
          case "label":
            return (
              <Text key={i} px="2" pt="1.5" pb="0.5" fontSize="2xs" fontWeight="semibold" color="fg.subtle">
                {e.label}
              </Text>
            );
          case "item":
            return (
              <Menu.Item key={e.value} value={e.value} onClick={e.onSelect} disabled={e.disabled} title={e.note}>
                {e.icon}
                {e.note ? (
                  <Box flex="1" minW="0">
                    <Box truncate>{e.label}</Box>
                    <Text data-menu-note="" fontSize="2xs" color="fg.subtle" whiteSpace="normal" lineHeight="short">
                      {e.note}
                    </Text>
                  </Box>
                ) : (
                  <Box flex="1" minW="0" truncate>
                    {e.label}
                  </Box>
                )}
                {e.hint && <Menu.ItemCommand>{e.hint}</Menu.ItemCommand>}
              </Menu.Item>
            );
          case "submenu":
            return (
              <Menu.Root key={e.value} size="sm" positioning={{ placement: "right-start", gutter: 2 }} lazyMount unmountOnExit>
                <Menu.TriggerItem aria-disabled={e.disabled || undefined}>
                  {e.icon}
                  <Box flex="1" minW="0" truncate>
                    {e.label}
                  </Box>
                  {e.hint && <Menu.ItemCommand>{e.hint}</Menu.ItemCommand>}
                  <ChevronRight size={14} />
                </Menu.TriggerItem>
                <Portal>
                  <Menu.Positioner>
                    <Menu.Content css={OVER_ALL} minW="64" maxW="md" maxH="70vh" overflowY="auto" rounded="l3" shadow="popover">
                      <Entries entries={e.entries} />
                    </Menu.Content>
                  </Menu.Positioner>
                </Portal>
              </Menu.Root>
            );
        }
      })}
    </>
  );
}

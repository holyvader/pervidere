import { Modal, ShortcutList, Text } from "@pervidere/design-system";
import { useEffect } from "react";
import { keysFor, useViewKeys, type ViewKeysPart } from "../lib/statusItems.ts";
import { menuHooks } from "../lib/menuHooks.ts";
import { useExplorer } from "../store.ts";

/**
 * A view on screen says its keys and gestures here; Help: Keys for This View (the menu bar, ⇧⌘P and
 * the status bar's right-click) shows those of the part worked in. It draws nothing.
 */
export function ViewKeys({ area, title, shortcuts, note }: ViewKeysPart) {
  useEffect(() => {
    const part = { area, title, shortcuts, note };
    useViewKeys.setState((s) => ({ parts: [...s.parts, part] }));
    menuHooks.changed();
    return () => {
      useViewKeys.setState((s) => ({ parts: s.parts.filter((p) => p !== part) }));
      menuHooks.changed();
    };
    // the shortcuts are written anew at each render: their names say when they changed
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [area, title, note, JSON.stringify(shortcuts)]);
  return null;
}

/** The dialog, mounted once in App. */
export function ViewKeysDialog() {
  const { open, parts } = useViewKeys();
  const area = useExplorer((s) => s.area);
  const part = keysFor(parts, area);
  if (!open || !part) return null;
  return (
    <Modal open onOpenChange={(o) => !o && useViewKeys.setState({ open: false })} title={part.title} size="md" resizeId="view-keys">
      <ShortcutList shortcuts={part.shortcuts} />
      {part.note && (
        <Text mt="3" fontSize="note" color="fg.subtle">
          {part.note}
        </Text>
      )}
    </Modal>
  );
}

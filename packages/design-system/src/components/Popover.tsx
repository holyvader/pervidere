import { Popover as ChakraPopover, Portal } from "@chakra-ui/react";
import type { ReactElement, ReactNode, RefObject } from "react";

export interface PopoverProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** It is gone and has given the focus back: open a dialog from here, or its closing closes the dialog too. */
  onClosed?: () => void;
  /** Element that opens it (the popover is placed against it)… */
  trigger?: ReactElement;
  /** …or a point in client coordinates (e.g. where the canvas was right-clicked). */
  at?: { x: number; y: number } | null;
  placement?: "top" | "bottom" | "bottom-start" | "bottom-end" | "top-start" | "top-end" | "right-start";
  /** Space between it and the trigger, in px. */
  gutter?: number;
  /** Accessible name of the panel. */
  label: string;
  initialFocusEl?: RefObject<HTMLElement | null>;
  width?: string;
  height?: string;
  children: ReactNode;
  /** Rendered inside this element instead of the page's end (a popover inside a dialog, so it stays in the dialog's focus scope). */
  container?: RefObject<HTMLElement | null>;
}

/** A floating panel (picker, quick add): focus trapped inside, closes on outside click / Esc. */
export function Popover({ open, onOpenChange, onClosed, trigger, at, placement = "bottom", gutter = 12, label, initialFocusEl, width = "480px", height, children, container }: PopoverProps) {
  return (
    <ChakraPopover.Root
      open={open}
      onOpenChange={(e) => onOpenChange(e.open)}
      onExitComplete={onClosed && (() => requestAnimationFrame(() => requestAnimationFrame(onClosed)))}
      positioning={{
        placement,
        gutter,
        ...(at ? { getAnchorRect: () => ({ x: at.x, y: at.y, width: 0, height: 0 }) } : {}),
      }}
      initialFocusEl={initialFocusEl ? () => initialFocusEl.current : undefined}
      lazyMount
      unmountOnExit
    >
      {trigger && <ChakraPopover.Trigger asChild>{trigger}</ChakraPopover.Trigger>}
      <Portal container={container}>
        <ChakraPopover.Positioner>
          <ChakraPopover.Content aria-label={label} width={width} maxW="calc(100vw - 32px)" height={height} rounded="l3" shadow="popover" overflow="hidden" display="flex" flexDirection="column">
            {children}
          </ChakraPopover.Content>
        </ChakraPopover.Positioner>
      </Portal>
    </ChakraPopover.Root>
  );
}

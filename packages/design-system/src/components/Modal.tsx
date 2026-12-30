import { CloseButton, Dialog, Flex, Portal } from "@chakra-ui/react";
import type { ReactNode, RefObject } from "react";
import { runContextMenuFallback } from "./contextMenuFallback.ts";

export interface ModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title?: ReactNode;
  /** Beside the title, dim (a path, what it's about); one too long for the line goes under it, and is cut only in a `cover` dialog. */
  description?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  /** `cover`: nearly the whole window (code, diffs). */
  size?: "sm" | "md" | "lg" | "xl" | "cover";
  initialFocusEl?: RefObject<HTMLElement | null>;
  /** Where the focus goes when it closes (default: what had it before it opened; null falls back to that). */
  finalFocusEl?: () => HTMLElement | null;
  /** The body without padding or scrolling of its own: the content lays itself out (a side menu and a pane). */
  flush?: boolean;
  /** The dialog's height (`flush` content fills it), e.g. `min(600px, 80vh)`. */
  height?: string;
  /** Buttons at the header's end, before the close button. */
  headerActions?: ReactNode;
  /**
   * The dialog's own right-click menu, for a right-click nothing inside took (its header, title,
   * padding): called after the text / link fallback, when that opened nothing. The event still
   * stops at the dialog's edge.
   */
  onContextMenu?: (e: MouseEvent) => void;
  /** A question that waits for its answer: a click or the focus going elsewhere doesn't close it (Esc and the buttons do). */
  stays?: boolean;
}

/** The one dialog frame: title, what it is about beside it, its tools and Close at the end, a line under them (LOOK-R36). */
export function Modal({ open, onOpenChange, title, description, children, footer, size = "lg", initialFocusEl, finalFocusEl, flush, height, headerActions, onContextMenu, stays }: ModalProps) {
  const cover = size === "cover";
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(e) => onOpenChange(e.open)}
      size={size}
      placement="top"
      closeOnInteractOutside={!stays}
      initialFocusEl={initialFocusEl ? () => initialFocusEl.current : undefined}
      finalFocusEl={finalFocusEl}
      // Closed dialogs leave nothing mounted (no stray focused inputs swallowing shortcuts).
      lazyMount
      unmountOnExit
    >
      <Portal>
        <Dialog.Backdrop />
        <Dialog.Positioner>
          <Dialog.Content
            className="pv-cut pv-cut--xl"
            shadow="popover"
            h={height}
            overflow={flush ? "hidden" : undefined}
            // a right-click ends here: never the menu of the panel that opened the dialog
            onContextMenu={(e) => {
              runContextMenuFallback(e.nativeEvent);
              if (onContextMenu && !e.nativeEvent.defaultPrevented) onContextMenu(e.nativeEvent);
              e.stopPropagation();
            }}
          >
            {title && (
              <Dialog.Header data-dialog-head="" flexDirection="row" flexWrap={cover ? "nowrap" : "wrap"} alignItems="center" columnGap="3" rowGap="0.5" minH="52px" px="6" py="2.5" pe="14" borderBottomWidth="1px" borderColor="border.muted" flexShrink={0}>
                <Dialog.Title fontSize="title" lineHeight="1.3" {...(cover ? { flexShrink: 1, minW: "0", maxW: "60%", truncate: true } : { overflowWrap: "anywhere" })}>{title}</Dialog.Title>
                {description && (
                  <Dialog.Description color="fg.muted" fontSize="body" minW="0" title={typeof description === "string" ? description : undefined} {...(cover ? { truncate: true } : { overflowWrap: "anywhere" })}>
                    {description}
                  </Dialog.Description>
                )}
                {headerActions && (
                  <Flex ms="auto" gap="1.5" align="center" flexShrink={0}>
                    {headerActions}
                  </Flex>
                )}
              </Dialog.Header>
            )}
            <Dialog.Body {...(flush ? { p: 0, display: "flex", minH: 0, overflow: "hidden" } : { pt: "4" })}>{children}</Dialog.Body>
            {footer && <Dialog.Footer>{footer}</Dialog.Footer>}
            <Dialog.CloseTrigger asChild top="2" insetEnd="3">
              <CloseButton size="sm" />
            </Dialog.CloseTrigger>
          </Dialog.Content>
        </Dialog.Positioner>
      </Portal>
    </Dialog.Root>
  );
}

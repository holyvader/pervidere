import { CloseButton, Dialog, Flex, Portal } from "@chakra-ui/react";
import { type CSSProperties, type ReactNode, type RefObject, useRef } from "react";
import { runContextMenuFallback } from "./contextMenuFallback.ts";
import { DialogEdges, useDialogSize } from "./modalSize.tsx";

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
  /**
   * Its edges can be dragged, and its width and height are kept under this name. Every dialog has one
   * but a small question (LOOK-R46).
   */
  resizeId?: string;
}

/** The one dialog frame: title, what it is about beside it, its tools and Close at the end, a line under them (LOOK-R36). What it shows scrolls between them and the buttons, always in view (LOOK-R45). */
export function Modal({ open, onOpenChange, title, description, children, footer, size = "lg", initialFocusEl, finalFocusEl, flush, height, headerActions, onContextMenu, stays, resizeId }: ModalProps) {
  const content = useRef<HTMLDivElement>(null);
  const [own, setOwn] = useDialogSize(resizeId);
  const cover = size === "cover";
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(e) => onOpenChange(e.open)}
      size={size}
      placement="top"
      scrollBehavior="inside"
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
            ref={content}
            className="pv-cut pv-cut--xl"
            shadow="popover"
            h={height}
            // the window less the space above it (64px, 40px for `cover`) and some under it
            maxH="calc(100dvh - 80px)"
            style={{ ...(own.w ? { width: `min(${own.w}px, 100dvw - 32px)`, maxWidth: "none" } : {}), ...(own.h ? { height: own.h } : {}) }}
            // a right-click ends here: never the menu of the panel that opened the dialog
            onContextMenu={(e) => {
              runContextMenuFallback(e.nativeEvent);
              if (onContextMenu && !e.nativeEvent.defaultPrevented) onContextMenu(e.nativeEvent);
              e.stopPropagation();
            }}
          >
            <div className="pv-dialog-clip" data-tall={own.h ? "" : undefined} style={own.h ? ({ "--pv-dialog-h": `min(${own.h}px, 100dvh - 80px)` } as CSSProperties) : undefined}>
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
              {footer && (
                <Dialog.Footer flexShrink={0} flexWrap="wrap" py="3" borderTopWidth="1px" borderColor="border.muted">
                  {footer}
                </Dialog.Footer>
              )}
            </div>
            <Dialog.CloseTrigger asChild top="2" insetEnd="3">
              <CloseButton size="sm" />
            </Dialog.CloseTrigger>
            {resizeId && <DialogEdges content={content} size={own} onSize={setOwn} />}
          </Dialog.Content>
        </Dialog.Positioner>
      </Portal>
    </Dialog.Root>
  );
}

/**
 * The buttons of a form inside a dialog's body (one that comes and goes, so it can't be the dialog's
 * `footer`): the body's last thing, held at its bottom edge while the rest scrolls (LOOK-R45).
 */
export function ModalActions({ children }: { children: ReactNode }) {
  return (
    <Flex data-dialog-actions="" position="sticky" bottom="-6" zIndex="1" mx="-6" mb="-6" mt="4" px="6" py="3" gap="2" align="center" justify="flex-end" flexShrink={0} bg="bg.panel" borderTopWidth="1px" borderColor="border.muted">
      {children}
    </Flex>
  );
}

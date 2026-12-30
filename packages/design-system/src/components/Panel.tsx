import { Box, Collapsible, Flex, Text, type BoxProps } from "@chakra-ui/react";
import { ChevronDown } from "lucide-react";
import { useState, type ReactNode } from "react";
import { textPx } from "../textSize.ts";
import { dur, EASE } from "../motion.ts";

export interface PanelResize {
  width: number;
  onWidthChange: (width: number) => void;
  /** The width settled (the drag ended, a key, a double-click): the time to store it, not on every move. */
  onWidthCommit?: (width: number) => void;
  min?: number;
  max?: number;
  /** Double-clicking the handle goes back to this width. */
  defaultWidth?: number;
  /**
   * The panel's side of the window: "right" (default) has the handle on its left edge, "left"
   * (e.g. a file tree) on its right edge.
   */
  side?: "left" | "right";
}

export interface PanelCollapse {
  /** Collapsed to a thin strip (`strip`), the width animating there and back. */
  collapsed: boolean;
  /** What the strip shows: e.g. a button to open the panel again. */
  strip: ReactNode;
  /** The collapsed width (default PANEL_STRIP); 0 folds the panel away entirely, its edge too (a sheet opened from elsewhere). */
  width?: number;
}

/** A collapsed panel's width. */
export const PANEL_STRIP = 40;
const SIDE_BORDER = (side: "left" | "right") => (side === "left" ? { borderRightWidth: "1px" } : { borderLeftWidth: "1px" });

/**
 * Side panel (file tree, details), docked flush against the canvas: the panel background with a
 * hairline on its inner edge. With `resize`, that edge is a drag handle (plain pointer events:
 * the width is reported once per frame while it changes, and `onWidthCommit` says when it settled).
 * Every report re-renders the panel, so heavy `children` should be memoized by the caller. With `collapse`, it folds to a thin strip
 * and back: the width animates (motion `panel`) while the content, kept at its full width so nothing
 * reflows, fades out.
 */
export function Panel({ children, resize, collapse, ...rest }: BoxProps & { resize?: PanelResize; collapse?: PanelCollapse }) {
  const [dragging, setDragging] = useState(false);
  if (!resize) {
    return (
      <Box bg="panel.bg" borderColor="border" {...SIDE_BORDER("right")} h="full" overflowY="auto" {...rest}>
        {children}
      </Box>
    );
  }
  const { width, onWidthChange, onWidthCommit, min = 320, max = 900, defaultWidth, side = "right" } = resize;
  const collapsed = !!collapse?.collapsed;
  const collapsedWidth = collapse?.width ?? PANEL_STRIP;
  // dragging towards the window's middle widens the panel
  const dir = side === "right" ? -1 : 1;
  const clamp = (w: number) => Math.round(Math.min(Math.max(w, min), Math.min(max, window.innerWidth - 360)));
  const settle = (w: number) => {
    onWidthChange(w);
    onWidthCommit?.(w);
  };
  return (
    <Box
      position="relative"
      h="full"
      flexShrink={0}
      style={{ width: collapsed ? collapsedWidth : width, transition: dragging ? "none" : `width ${dur("panel")} ${EASE}` }}
      data-collapsed={collapsed || undefined}
    >
      {!collapsed && (
        <Box
          role="separator"
          aria-orientation="vertical"
          aria-label={`Resize the ${side === "right" ? "sidebar" : "left panel"} (double-click to reset)`}
          aria-valuenow={width}
          tabIndex={0}
          position="absolute"
          {...(side === "right" ? { left: "-3px" } : { right: "-3px" })}
          top="0"
          bottom="0"
          w="6px"
          zIndex="2"
          cursor="col-resize"
          css={{
            "&::after": { content: '""', position: "absolute", top: 0, bottom: 0, left: "2px", width: "2px", background: "transparent", transition: `background ${dur("hover")} ease` },
            "&:hover::after, &[data-dragging]::after, &:focus-visible::after": { background: "var(--chakra-colors-selection-solid)" },
            outline: "none",
          }}
          onPointerDown={(e) => {
            e.preventDefault();
            const el = e.currentTarget;
            el.setPointerCapture(e.pointerId);
            el.dataset.dragging = "";
            setDragging(true);
            const startX = e.clientX;
            const startW = width;
            // a mouse reports several moves per frame: only the last one is laid out
            let next = startW;
            let frame = 0;
            const move = (ev: PointerEvent) => {
              next = clamp(startW + dir * (ev.clientX - startX));
              frame ||= requestAnimationFrame(() => {
                frame = 0;
                onWidthChange(next);
              });
            };
            const up = () => {
              cancelAnimationFrame(frame);
              if (next !== startW) settle(next);
              delete el.dataset.dragging;
              setDragging(false);
              window.removeEventListener("pointermove", move);
              window.removeEventListener("pointerup", up);
              window.removeEventListener("pointercancel", up);
            };
            // on the window: the handle goes away when the panel folds for lack of room mid-drag
            window.addEventListener("pointermove", move);
            window.addEventListener("pointerup", up);
            window.addEventListener("pointercancel", up);
          }}
          onDoubleClick={() => defaultWidth && settle(clamp(defaultWidth))}
          onKeyDown={(e) => {
            if (e.key === "ArrowLeft") settle(clamp(width - dir * 24));
            else if (e.key === "ArrowRight") settle(clamp(width + dir * 24));
          }}
        />
      )}
      <Box bg="panel.bg" borderColor="border" {...(collapsed && collapsedWidth === 0 ? {} : SIDE_BORDER(side))} h="full" overflow="hidden" position="relative">
        {/* the content keeps its full width while the panel folds, so nothing reflows mid-animation */}
        <Box
          h="full"
          overflowY="auto"
          {...rest}
          style={{ width, opacity: collapsed ? 0 : 1, transition: collapsed ? `opacity ${dur("hover")} ease` : `opacity ${dur("panel")} ease ${dur("hover")}` }}
          pointerEvents={collapsed ? "none" : undefined}
          aria-hidden={collapsed || undefined}
          inert={collapsed || undefined}
        >
          {children}
        </Box>
        {collapse && (
          <Box
            position="absolute"
            inset="0"
            style={{ opacity: collapsed ? 1 : 0, transition: collapsed ? `opacity ${dur("panel")} ease ${dur("hover")}` : `opacity ${dur("hover")} ease` }}
            pointerEvents={collapsed ? undefined : "none"}
            aria-hidden={!collapsed || undefined}
            inert={!collapsed || undefined}
          >
            {collapse.strip}
          </Box>
        )}
      </Box>
    </Box>
  );
}

/** A panel's top bar (34px at 1× text): its uppercase label (FILES, DETAILS) and actions on the right. */
/**
 * `tabs`: a panel that holds several lists has the switch between them (SegmentedControl, `look="line"`)
 * where its title would be; `label` then only names the bar.
 */
export function PanelBar({ label, tabs, children, sticky }: { label: ReactNode; tabs?: ReactNode; children?: ReactNode; sticky?: boolean }) {
  return (
    <Flex
      align="center"
      gap="1"
      boxSizing="border-box"
      minH="var(--pv-bar-h)"
      pl="3.5"
      pr="1.5"
      flexShrink={0}
      borderBottomWidth="1px"
      borderColor="border.muted"
      bg="panel.bg"
      {...(sticky ? { position: "sticky", top: "0", zIndex: "2" } : {})}
    >
      {tabs ? (
        <Flex align="stretch" alignSelf="stretch" flex="1" minW="0" ml="-9px" overflow="hidden">
          {tabs}
        </Flex>
      ) : (
        <Text textStyle="panelLabel" color="fg.subtle" flex={typeof label === "string" ? "1 0 auto" : "1"} truncate>
          {label}
        </Text>
      )}
      {children}
    </Flex>
  );
}

/** The panel's title block (icon, name, chips, path…): free-form content under the bar. */
export function PanelHeader({ children }: { children: ReactNode }) {
  return (
    <Box px="4" pt="4" pb="3.5" bg="panel.bg" borderBottomWidth="1px" borderColor="border.muted">
      {children}
    </Box>
  );
}

export interface PanelSectionProps {
  title: ReactNode;
  count?: number;
  defaultOpen?: boolean;
  /** Said beside the title while it's closed, on one line: what is inside. */
  summary?: ReactNode;
  /** Right-aligned extra in the section header. */
  aside?: ReactNode;
  /**
   * Remember open / closed under this localStorage key: every section with the same key follows the
   * user's last choice (`defaultOpen` until there is one).
   */
  storageKey?: string;
  children: ReactNode;
}

const readOpen = (key: string | undefined, fallback: boolean) => {
  if (!key) return fallback;
  try {
    const v = localStorage.getItem(key);
    return v === null ? fallback : v === "open";
  } catch {
    return fallback;
  }
};

/** Collapsible section inside a Panel: chevron, title (closed: a line of what's inside), then an aside or a count on the right; all of it follows the text size. */
export function PanelSection({ title, count, defaultOpen = true, summary, aside, storageKey, children }: PanelSectionProps) {
  const [open, setOpen] = useState(() => readOpen(storageKey, defaultOpen));
  // another key (the same slot showing another section): its own remembered state ("adjust state during render")
  const [keyed, setKeyed] = useState(storageKey);
  if (keyed !== storageKey) {
    setKeyed(storageKey);
    setOpen(readOpen(storageKey, defaultOpen));
  }
  const toggle = (next: boolean) => {
    setOpen(next);
    if (storageKey)
      try {
        localStorage.setItem(storageKey, next ? "open" : "closed");
      } catch {
        /* storage full or off: this session only */
      }
  };
  return (
    // Collapsed content isn't mounted: long sections (relation lists, render trees) cost nothing until opened.
    <Collapsible.Root open={open} onOpenChange={(e) => toggle(e.open)} lazyMount unmountOnExit>
      <Box borderBottomWidth="1px" borderColor="border.muted">
        <Collapsible.Trigger asChild>
          <Flex as="button" w="full" minH={textPx(32)} py="1" px="3.5" align="center" gap="1.5" cursor="pointer" _hover={{ bg: "bg.subtle" }}>
            <Box color="fg.subtle" display="inline-flex" css={{ "& svg": { width: textPx(12), height: textPx(12) } }} transform={open ? "rotate(0deg)" : "rotate(-90deg)"} transition={`transform ${dur("hover")} ease`}>
              <ChevronDown size={12} />
            </Box>
            <Text textStyle="sectionLabel" color="kind.module.fg" flexShrink={0}>
              {title}
            </Text>
            {summary && !open ? (
              <Text as="span" data-section-summary="" flex="1" minW="0" ml="1.5" textAlign="left" truncate fontSize={textPx(12)} color="fg.subtle">
                {summary}
              </Text>
            ) : (
              <Box flex="1" />
            )}
            {aside}
            {count !== undefined && (
              <Text as="span" fontFamily="mono" fontSize={textPx(11)} color="fg.subtle">
                {count}
              </Text>
            )}
          </Flex>
        </Collapsible.Trigger>
        <Collapsible.Content>
          <Box px="3.5" pb="3">
            {children}
          </Box>
        </Collapsible.Content>
      </Box>
    </Collapsible.Root>
  );
}

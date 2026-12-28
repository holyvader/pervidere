import { countNodes } from "../../graph/packages.ts";
import { keyHint } from "../../lib/keymap.ts";
import { Box, Flex, motionMs, Popover, SegmentedToggles, type Shortcut, Text, textPx, tokenVar, type ToggleItem } from "@pervidere/design-system";
import { IconBack, IconChevronDown, IconFilter, IconFit, IconForward, IconLayout, IconMinimap, IconMinus, IconPlus, IconRedo, IconUndo } from "@pervidere/design-system/icons";
import { type FitViewOptions, useReactFlow, useStore } from "@xyflow/react";
import { useEffect, useState } from "react";
import { menuHooks } from "../../lib/menuHooks.ts";
import { EDGE_GROUPS, type EdgeGroup } from "../../graph/relations.ts";
import { goBack, goForward, useSelectionHistory } from "../../lib/selectionHistory.ts";
import { useExplorer } from "../../store.ts";
import { StatusKeys, StatusSlot, StatusText, ToolIcon, ToolsSlot } from "../StatusBar.tsx";
import { StatusIcon } from "../StatusIcon.tsx";

/* The diagram's own controls, in the window's status bar (StatusBar.tsx) while it's the view: what's drawn, undo / redo, Back / Forward, zoom, minimap, keys, relation filters. */

/** Each relation filter's swatch: the same colour as its edges, a shape as the second cue. */
const GROUP_LOOK: Record<EdgeGroup, Pick<ToggleItem, "color" | "shape">> = {
  imports: { color: "relation.imports" },
  declares: { color: "relation.declares" },
  renders: { color: "relation.renders" },
  hooks: { color: "relation.usesHook", shape: "circle" },
  invokes: { color: "relation.invokes" },
  types: { color: "relation.usesType" },
  navigation: { color: "relation.navigates" },
  cache: { color: "relation.invalidates", shape: "diamond" },
};


export interface StatusBarProps {
  shortcuts: Shortcut[];
  minimap: boolean;
  onMinimap: (on: boolean) => void;
  /** Padding the canvas fits with (FIT_PADDING). */
  fitPadding: FitViewOptions["padding"];
}

/**
 * The zoom in %, a button back to 100%. Its own component, subscribed to the rounded %: zooming
 * re-renders this alone, not the whole bar, and only when the number changes.
 */
function ZoomPercent() {
  const flow = useReactFlow();
  const zoom = useStore((s) => Math.round(s.transform[2] * 100));
  return (
    <Flex
      as="button"
      align="center"
      justify="center"
      minW="42px"
      h="24px"
      rounded="l2"
      fontFamily="mono"
      fontSize={textPx(11.5)}
      color="fg.muted"
      cursor="pointer"
      _hover={{ color: "fg", bg: "bg.muted" }}
      title="Zoom to 100%"
      aria-label={`Zoom ${zoom}%: zoom to 100%`}
      onClick={() => void flow.zoomTo(1, { duration: motionMs("relayout") })}
    >
      {zoom}%
    </Flex>
  );
}

/**
 * The diagram's tools, in its editor tab strip (App.tsx `DiagramHeader`, through `ToolsSlot`), and
 * its part of the status bar: what's drawn, Back / Forward, its keys (rendered only while the
 * diagram is the view). Only the minimap floats over the diagram.
 */
export function CanvasStatusBar({ shortcuts, minimap, onMinimap, fitPadding }: StatusBarProps) {
  const { canBack, canForward } = useSelectionHistory();
  const drawn = useExplorer((s) => s.visible.length);
  const total = useExplorer((s) => countNodes(s.snapshot?.nodes));
  const canUndo = useExplorer((s) => s.past.length > 0);
  const canRedo = useExplorer((s) => s.future.length > 0);
  const { undo, redo } = useExplorer.getState();
  const flow = useReactFlow();
  const glide = () => motionMs("relayout");
  // the menu bar's View → Zoom In / Zoom Out / Fit Everything: these buttons' calls, while drawn
  useEffect(() => {
    menuHooks.zoom = {
      zoomIn: () => void flow.zoomIn({ duration: motionMs("relayout") }),
      zoomOut: () => void flow.zoomOut({ duration: motionMs("relayout") }),
      fit: () => void flow.fitView({ padding: fitPadding, maxZoom: 1, duration: motionMs("relayout") }),
    };
    menuHooks.changed();
    return () => {
      menuHooks.zoom = undefined;
      menuHooks.changed();
    };
  }, [flow, fitPadding]);
  // the diagram's parts of the window's status bar: what's drawn on the left; undo / redo (they
  // undo the diagram's changes only), Back / Forward, zoom, fit, re-layout, the minimap, the keys
  // (how to add is there too), then the relation filters on the right
  return (
    <>
      <StatusSlot side="left">
        <StatusText>
          {drawn} of {total} elements drawn
        </StatusText>
      </StatusSlot>
      <ToolsSlot>
        <ToolIcon label="Add elements (Space)" icon={<IconPlus />} onClick={() => useExplorer.getState().setSearchOpen(true)} />
        <Divider />
        <ToolIcon label={`Undo a diagram change (${keyHint("undo")})`} icon={<IconUndo />} onClick={undo} disabled={!canUndo} />
        <ToolIcon label={`Redo a diagram change (${keyHint("redo")})`} icon={<IconRedo />} onClick={redo} disabled={!canRedo} />
        <Divider />
        <ToolIcon label="Zoom out" icon={<IconMinus />} onClick={() => void flow.zoomOut({ duration: glide() })} />
        <ZoomPercent />
        <ToolIcon label="Zoom in" icon={<IconPlus />} onClick={() => void flow.zoomIn({ duration: glide() })} />
        <ToolIcon label="Fit everything" icon={<IconFit />} onClick={() => void flow.fitView({ padding: fitPadding, maxZoom: 1, duration: glide() })} />
        {/* the diagram's own: laying it out anew */}
        <ToolIcon label="Re-layout everything" icon={<IconLayout />} onClick={() => useExplorer.getState().relayout()} disabled={!drawn} />
        <ToolIcon label={minimap ? "Hide the minimap" : "Show the minimap"} icon={<IconMinimap />} onClick={() => onMinimap(!minimap)} pressed={minimap} />
        <Divider />
        <RelationFilters />
      </ToolsSlot>
      <StatusSlot side="right">
        <StatusIcon label={`Back to the previous element (${keyHint("back")})`} icon={<IconBack />} onClick={goBack} disabled={!canBack} />
        <StatusIcon label={`Forward to the next element (${keyHint("forward")})`} icon={<IconForward />} onClick={goForward} disabled={!canForward} />
        <StatusKeys
          area="diagram"
          title="Diagram keys"
          shortcuts={shortcuts}
          note="To add: Space, drag from the Project tree (a file or folder comes with everything inside), or right-click an element anywhere and pick Add to diagram."
        />
      </StatusSlot>
    </>
  );
}

/**
 * Which relations the diagram draws, at its tab strip's right end: one compact button (the swatches of
 * the shown ones, "5 of 8") that opens the list of toggles under it.
 */
export function RelationFilters() {
  const enabled = useExplorer((s) => s.enabled);
  const [open, setOpen] = useState(false);
  const shown = EDGE_GROUPS.filter(({ group }) => enabled[group]);
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      label="Relations"
      placement="bottom-end"
      width="190px"
      trigger={
        <Flex
          as="button"
          align="center"
          gap="2"
          h="24px"
          px="2"
          rounded="l2"
          flexShrink={0}
          color="fg.muted"
          fontSize={textPx(12)}
          cursor="pointer"
          bg={open ? "bg.muted" : undefined}
          _hover={{ color: "fg", bg: "bg.muted" }}
          aria-haspopup="dialog"
          aria-label={`Relations: ${shown.length} of ${EDGE_GROUPS.length} shown`}
        >
          <IconFilter size={14} />
          <Flex as="span" gap="3px" align="center" className="pv-narrow-hide">
            {shown.map(({ group }) => (
              <Dot key={group} {...GROUP_LOOK[group]} />
            ))}
          </Flex>
          <Text as="span" fontFamily="mono" fontSize={textPx(11)} color="fg.subtle" className="pv-narrow-hide">
            {shown.length === EDGE_GROUPS.length ? "all" : `${shown.length} of ${EDGE_GROUPS.length}`}
          </Text>
          <IconChevronDown size={13} />
        </Flex>
      }
    >
      <SegmentedToggles
        vertical
        label="Relations"
        items={EDGE_GROUPS.map(({ group, label }) => ({ value: group, label: label.toLowerCase(), ...GROUP_LOOK[group], on: enabled[group] }))}
        onToggle={(g) => useExplorer.getState().toggleGroup(g as EdgeGroup)}
      />
    </Popover>
  );
}

/** A shown relation's swatch on the closed button. */
function Dot({ color, shape }: Pick<ToggleItem, "color" | "shape">) {
  return (
    <Box
      as="span"
      w="7px"
      h="7px"
      flexShrink={0}
      rounded={shape === "circle" ? "full" : "2px"}
      transform={shape === "diamond" ? "rotate(45deg) scale(0.85)" : undefined}
      style={{ background: tokenVar(color!) }}
    />
  );
}

const Divider = () => <Box w="1px" h="16px" bg="card.border" mx="1" flexShrink={0} />;

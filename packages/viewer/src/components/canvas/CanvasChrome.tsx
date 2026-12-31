import { countNodes } from "../../graph/packages.ts";
import { keyHint } from "../../lib/keymap.ts";
import { Flex, motionMs, Popover, SegmentedToggles, type Shortcut, type ToggleItem } from "@pervidere/design-system";
import { IconBack, IconChevronDown, IconFilter, IconFit, IconForward, IconLayout, IconMinimap, IconMinus, IconPlus, IconRedo, IconUndo } from "@pervidere/design-system/icons";
import { type FitViewOptions, useReactFlow, useStore } from "@xyflow/react";
import { type ReactNode, useEffect, useState } from "react";
import { menuOn } from "../../lib/menuHost.ts";
import { zoomMenu } from "../menus/panelMenus.tsx";
import { menuHooks } from "../../lib/menuHooks.ts";
import { EDGE_GROUPS, type EdgeGroup } from "../../graph/relations.ts";
import { goBack, goForward, useSelectionHistory } from "../../lib/selectionHistory.ts";
import { useExplorer } from "../../store.ts";
import { StatusSlot, StatusText, ToolButton, ToolDivider, ToolIcon, ToolsSlot } from "../StatusBar.tsx";
import { ViewKeys } from "../ViewKeys.tsx";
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
      fontSize="note"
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

/** Zoom and the minimap's switch, over the diagram's bottom left corner: what's about the view, not the drawing. The Overview's map has no minimap, and tools of its own (`children`). */
export function ZoomBox({ minimap, onMinimap, fitPadding, children }: { minimap?: boolean; onMinimap?: (on: boolean) => void; fitPadding: StatusBarProps["fitPadding"]; children?: ReactNode }) {
  const flow = useReactFlow();
  const duration = motionMs("relayout");
  const zoom = (by: 1 | -1) => void (by > 0 ? flow.zoomIn({ duration }) : flow.zoomOut({ duration }));
  const menu = () => zoomMenu({ zoom, reset: () => void flow.zoomTo(1, { duration }), fit: () => void flow.fitView({ padding: fitPadding, maxZoom: 1, duration }), ...(onMinimap ? { minimap, setMinimap: onMinimap } : {}) });
  return (
    <div className="pv-zoombox nodrag nopan nowheel" role="toolbar" aria-label="Zoom" onContextMenu={menuOn(menu, "Zoom")} data-menu="">
      <ToolIcon label="Zoom out" icon={<IconMinus />} onClick={() => zoom(-1)} />
      <ZoomPercent />
      <ToolIcon label="Zoom in" icon={<IconPlus />} onClick={() => zoom(1)} />
      <ToolDivider />
      {onMinimap && <ToolIcon label={minimap ? "Hide the minimap" : "Show the minimap"} icon={<IconMinimap />} onClick={() => onMinimap(!minimap)} pressed={minimap} />}
      {children}
    </div>
  );
}

/**
 * The diagram's tools, in its editor tab strip (App.tsx `DiagramHeader`, through `ToolsSlot`), and
 * its part of the status bar: what's drawn, Back / Forward, its keys (rendered only while the
 * diagram is the view). Zoom and the minimap float over the diagram (`ZoomBox`).
 */
export function CanvasStatusBar({ shortcuts, fitPadding }: StatusBarProps) {
  const { canBack, canForward } = useSelectionHistory();
  const drawn = useExplorer((s) => s.visible.length);
  const total = useExplorer((s) => countNodes(s.snapshot?.nodes));
  const canUndo = useExplorer((s) => s.past.length > 0);
  const canRedo = useExplorer((s) => s.future.length > 0);
  const { undo, redo } = useExplorer.getState();
  const flow = useReactFlow();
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
  // the diagram's parts of the window's status bar: what's drawn on the left; Back / Forward and the keys
  // on the right (how to add is there too); its tools go to the panel's strip
  return (
    <>
      <StatusSlot side="left">
        <StatusText>
          {drawn} of {total} elements drawn
        </StatusText>
      </StatusSlot>
      <ToolsSlot>
        <ToolButton name="Add" label="Add elements (Space)" icon={<IconPlus />} onClick={() => useExplorer.getState().setSearchOpen(true)} />
        <span className="pv-rtree__tools-gap" />
        <ToolIcon label={`Undo a diagram change (${keyHint("undo")})`} icon={<IconUndo />} onClick={undo} disabled={!canUndo} />
        <ToolIcon label={`Redo a diagram change (${keyHint("redo")})`} icon={<IconRedo />} onClick={redo} disabled={!canRedo} />
        <ToolDivider />
        <ToolIcon label="Fit everything" icon={<IconFit />} onClick={() => void flow.fitView({ padding: fitPadding, maxZoom: 1, duration: motionMs("relayout") })} />
        {/* the diagram's own: laying it out anew */}
        <ToolIcon label="Re-layout everything" icon={<IconLayout />} onClick={() => useExplorer.getState().relayout()} disabled={!drawn} />
        <RelationFilters />
      </ToolsSlot>
      <StatusSlot side="right">
        <StatusIcon label={`Back to the previous element (${keyHint("back")})`} icon={<IconBack />} onClick={goBack} disabled={!canBack} />
        <StatusIcon label={`Forward to the next element (${keyHint("forward")})`} icon={<IconForward />} onClick={goForward} disabled={!canForward} />
        <ViewKeys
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
 * Which relations the diagram draws, at its tab strip's right end: one button (with "5/8" while some
 * are off) that opens the list of toggles under it.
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
        <ToolButton
          name="Relations"
          label={`Relations: ${shown.length} of ${EDGE_GROUPS.length} shown`}
          icon={<IconFilter />}
          aria-haspopup="dialog"
          aria-expanded={open}
          end={
            <>
              {shown.length < EDGE_GROUPS.length && <span className="pv-tool__n">{shown.length}/{EDGE_GROUPS.length}</span>}
              <IconChevronDown />
            </>
          }
        />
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

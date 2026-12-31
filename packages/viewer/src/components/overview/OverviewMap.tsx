import { EmptyState, motionMs, Spinner, tokenVar, useColorMode } from "@pervidere/design-system";
import { IconFit, IconLayout } from "@pervidere/design-system/icons";
import { Background, BackgroundVariant, type NodeChange, Panel, ReactFlow, useReactFlow } from "@xyflow/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { openMenu } from "../../lib/menuHost.ts";
import { arrangeAgain, layoutUnits, moveUnit, type OverviewUnit, type Point, unpick, useOverview } from "../../lib/overview.ts";
import { ZoomBox } from "../canvas/CanvasChrome.tsx";
import { ToolIcon } from "../StatusBar.tsx";
import { type MapActions, mapMenu } from "./overviewMenus.tsx";
import { Unit, type UnitNode } from "./OverviewCards.tsx";

/*
 * The Overview's map: a React Flow of its own that only places the cards (no relations, no selection of
 * its own). lib/overview.ts says where each goes from how tall it was drawn; one that was dragged stays
 * where it was put until Arrange again.
 */

const nodeTypes = { unit: Unit };
const PADDING = 0.06;
/** What stays free round the picked card. */
const EDGE = 16;
type Size = { width: number; height: number };

export function OverviewMap({ units, all, loading, empty, actions }: { units: readonly OverviewUnit[]; /** Without the filter. */ all: readonly OverviewUnit[]; loading: boolean; empty: string; actions: Omit<MapActions, "fit"> }) {
  const colorMode = useColorMode();
  const flow = useReactFlow();
  const folded = useOverview((s) => s.folded);
  const moved = useOverview((s) => s.moved);
  const [sizes, setSizes] = useState<Record<string, Size>>({});
  const [drag, setDrag] = useState<{ key: string; at: Point }>();
  const [start] = useState(() => useOverview.getState().view);

  const laid = useMemo(() => layoutUnits(units, folded, Object.fromEntries(Object.entries(sizes).map(([k, s]) => [k, s.height]))), [units, folded, sizes]);
  const nodes = useMemo<UnitNode[]>(() => units.map((unit) => ({ id: unit.key, type: "unit", position: drag?.key === unit.key ? drag.at : (moved[unit.key] ?? laid[unit.key]!), data: { unit }, ...(sizes[unit.key] ? { measured: sizes[unit.key] } : {}) })), [units, laid, moved, sizes, drag]);
  const onNodesChange = useCallback((changes: NodeChange<UnitNode>[]) => {
    const drawn = changes.flatMap((c) => (c.type === "dimensions" && c.dimensions ? [[c.id, c.dimensions] as const] : []));
    if (drawn.length) setSizes((s) => ({ ...s, ...Object.fromEntries(drawn) }));
    for (const c of changes) if (c.type === "position" && c.position && c.dragging) setDrag({ key: c.id, at: c.position });
  }, []);

  const fit = useCallback((ms = motionMs("relayout")) => void flow.fitView({ padding: PADDING, maxZoom: 1, minZoom: 0.35, duration: ms }), [flow]);
  // everything in view the first time, and what a search or a filter left; later the map stays where you put it
  const drawn = units.length > 0 && units.every((u) => sizes[u.key]);
  const fitted = useRef<string | undefined>(start ? "all" : undefined);
  const asked = units.length === all.length ? "all" : units.map((u) => u.key).join("\n");
  useEffect(() => {
    if (!drawn || fitted.current === asked) return;
    const first = fitted.current === undefined;
    fitted.current = asked;
    // (after the frame that places them)
    const t = setTimeout(() => fit(first ? 0 : undefined), 30);
    return () => clearTimeout(t);
  }, [drawn, asked, fit]);

  // the side panel takes its place from the map: what it is about stays in sight
  const picked = useOverview((s) => s.picked);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!picked) return;
    const t = setTimeout(() => {
      const el = box.current?.querySelector(`[data-card="${CSS.escape(picked)}"], [data-unit="${CSS.escape(picked)}"]`);
      if (!el) return;
      const [a, b] = [el.getBoundingClientRect(), box.current!.getBoundingClientRect()];
      // (the start wins where it can't all fit)
      const by = (from: number, to: number, min: number, max: number) => (from < min || to - from > max - min ? min - from : to > max ? max - to : 0);
      const [x, y] = [by(a.left, a.right, b.left + EDGE, b.right - EDGE), by(a.top, a.bottom, b.top + EDGE, b.bottom - EDGE)];
      const v = flow.getViewport();
      if (Math.abs(x) >= 1 || Math.abs(y) >= 1) void flow.setViewport({ x: v.x + x, y: v.y + y, zoom: v.zoom }, { duration: motionMs("relayout") });
    }, 60);
    return () => clearTimeout(t);
  }, [picked, flow]);

  const arrange = () => {
    arrangeAgain();
    setTimeout(() => fit(), 30);
  };
  return (
    <div ref={box} className="pv-ov__map" role="region" aria-label="Projects by ticket" onContextMenu={(e) => openMenu(e, () => mapMenu(all, { ...actions, fit }), "Overview")} data-menu="">
      <ReactFlow<UnitNode>
        className="pv-ov-flow"
        colorMode={colorMode}
        proOptions={{ hideAttribution: true }}
        nodes={nodes}
        nodeTypes={nodeTypes}
        onNodesChange={onNodesChange}
        onNodeDragStop={(_, n) => {
          moveUnit(n.id, n.position);
          setDrag(undefined);
        }}
        onPaneClick={unpick}
        onMoveEnd={(_, view) => useOverview.setState({ view })}
        {...(start ? { defaultViewport: start } : {})}
        nodesConnectable={false}
        nodesFocusable={false}
        elementsSelectable={false}
        deleteKeyCode={null}
        selectionKeyCode={null}
        panActivationKeyCode={null}
        multiSelectionKeyCode={null}
        zoomOnDoubleClick={false}
        nodeDragThreshold={4}
        minZoom={0.2}
        maxZoom={1.5}
      >
        <Background variant={BackgroundVariant.Dots} gap={16} size={1.4} color={tokenVar("canvas.dot")} />
        <Panel position="bottom-left">
          <ZoomBox fitPadding={PADDING}>
            <ToolIcon label="Fit everything" icon={<IconFit />} onClick={() => fit()} />
            <ToolIcon label="Arrange again" icon={<IconLayout />} disabled={!Object.keys(moved).length} onClick={arrange} />
          </ZoomBox>
        </Panel>
      </ReactFlow>
      {!units.length && <div className="pv-ov__state">{loading ? <Spinner size="sm" /> : <EmptyState title={empty} />}</div>}
    </div>
  );
}

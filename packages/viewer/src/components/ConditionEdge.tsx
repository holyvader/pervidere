import { BaseEdge, type Edge, type EdgeProps, getBezierPath, Position, useInternalNode } from "@xyflow/react";
import type { Edge as GraphEdge } from "@pervidere/schema";
import { type CSSProperties, memo } from "react";
import { type EdgeEnd, floatingEdgeParams } from "../graph/floating.ts";
import { pairLabel, type PairRelation } from "../lib/pairLabel.ts";
import { useLod } from "./lod.ts";
import { useEdgeHover } from "./canvas/edgeHover.ts";
import { EdgeLabel } from "./canvas/edgeLabels.tsx";

/** `lane` (px): relations between the same two nodes, side by side. */
export type ConditionEdgeData = {
  edge: GraphEdge;
  related?: boolean;
  lane?: number;
  change?: "added" | "removed";
  /** The two nodes it joins (one key whichever way it points); the pair's middle edge carries the label of them all. */
  pair?: { key: string; label?: PairRelation[] };
  /** Zoomed out: the relations this edge stands for, between collapsed frames (graph/collapse.ts). */
  bundle?: string[];
};

/** Half a port's size (px): it sits just outside the border, since lines run under the cards. */
const PORT = 4;

/**
 * Where an edge meets a file, a mark beside the border says what it's attached to: a dot for a row (a
 * declaration inside the file), a square at the header for the file itself.
 */
function Port({ x, y, end }: { x: number; y: number; end: EdgeEnd }) {
  if (end === "row") return <circle className="pv-edge-port" cx={x} cy={y} r={PORT} />;
  if (end === "file") return <rect className="pv-edge-port" x={x - PORT} y={y - PORT} width={2 * PORT} height={2 * PORT} rx={1} />;
  return null;
}
/** Which way is out of a file's side: -1 left, 1 right (a row and a header are only met on their sides). */
const outOf = (side: Position) => (side === Position.Left ? -1 : side === Position.Right ? 1 : 0);

/**
 * Longest edge whose dashes keep their size (px). A dashed line is painted dash by dash, its whole
 * length each time any of it shows: an edge across a big diagram had thousands, and panning at 1×
 * went from 60 fps to 1 (e2e/bench.ts). Longer edges stretch their pattern (`--ds`, canvas.css)
 * instead. (`pathLength` does the same in Chromium, but WebKit still paints every dash.)
 */
const DASH_LIMIT = 2000;
export type ConditionFlowEdge = Edge<ConditionEdgeData, "condition">;

/**
 * A relation edge, floating (attached where the line between the nodes crosses their borders),
 * labelled with the relation and its render conditions. Colour and dash come from canvas.css.
 */
/** Long edges stretch their dashes; a merged edge is thicker the more it stands for (1px → 6px). */
function strokeStyle(length: number, merged = 0): CSSProperties | undefined {
  if (length <= DASH_LIMIT && merged < 2) return undefined;
  return {
    ...(length > DASH_LIMIT ? { "--ds": length / DASH_LIMIT } : {}),
    ...(merged > 1 ? { "--ew": `${Math.min(6, 1 + Math.log2(merged))}px` } : {}),
  } as CSSProperties;
}

function ConditionEdgeImpl({ source, target, markerEnd, data }: EdgeProps<ConditionFlowEdge>) {
  const sourceNode = useInternalNode(source);
  const targetNode = useInternalNode(target);
  // zoomed out, ports, arrows and labels are unreadable: none at all
  const full = useLod() === "full";
  const key = data?.pair?.key;
  const hovered = useEdgeHover((s) => !!key && s.pair === key);
  if (!sourceNode || !targetNode || !data) return null;
  const { sx, sy, tx, ty, sourcePos, targetPos, sourceEnd, targetEnd } = floatingEdgeParams(sourceNode, targetNode, data.lane);
  const sourceOut = outOf(sourcePos);
  const targetOut = outOf(targetPos);
  // at a file, the line stops at its port, outside the border: the arrowhead isn't lost under the card
  const endX = full && targetEnd ? tx + targetOut * 2 * PORT : tx;
  const [path, midX, midY] = getBezierPath({ sourceX: sx, sourceY: sy, targetX: endX, targetY: ty, sourcePosition: sourcePos, targetPosition: targetPos });
  const length = Math.hypot(tx - sx, ty - sy);
  return (
    <>
      <BaseEdge path={path} markerEnd={full ? markerEnd : undefined} style={strokeStyle(length, data.bundle?.length)} />
      {full && <Port x={sx + sourceOut * PORT} y={sy} end={sourceEnd} />}
      {full && <Port x={tx + targetOut * PORT} y={ty} end={targetEnd} />}
      {full && data.pair?.label && (hovered || data.related) && <Label relations={data.pair.label} hovered={hovered} related={data.related} x={midX} y={midY} />}
    </>
  );
}

/** The pair's label: shown for the relation under the pointer and for the selection's (bar plain imports). */
function Label({ relations, hovered, related, x, y }: { relations: PairRelation[]; hovered: boolean; related?: boolean; x: number; y: number }) {
  const label = pairLabel(relations);
  if (label.quiet && !hovered) return null;
  return (
    <EdgeLabel>
      <div className="pv-edge-label nodrag nopan" data-related={related || undefined} data-hovered={hovered || undefined} style={{ transform: `translate(-50%, -50%) translate(${x}px, ${y}px)` }} title={label.title}>
        {label.words.map((w, i) => (
          <span key={w.text}>
            {i > 0 && <span className="pv-edge-label__when"> · </span>}
            <b data-kind={w.kind} data-change={w.change}>{w.text}</b>
          </span>
        ))}
        {label.when && <span className="pv-edge-label__when"> when {label.when}</span>}
      </div>
    </EdgeLabel>
  );
}

export const ConditionEdge = memo(ConditionEdgeImpl);

import type { LoopWhen } from "@pervidere/schema";
import { BaseEdge, type Edge, EdgeLabelRenderer, type EdgeProps, getBezierPath, Position } from "@xyflow/react";
import { memo } from "react";

/** A connection: an arrow in its condition's stroke and dash, a chip with its words (and limit). Back connections arc outside the row (D7). */
export type LoopFlowEdge = Edge<{ when: LoopWhen; words: string; max?: number; back?: number }, "loop">;

function LoopEdgeView({ id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, markerEnd, selected, data }: EdgeProps<LoopFlowEdge>) {
  const when = data?.when ?? "always";
  let path: string;
  let lx: number;
  let ly: number;
  if (data?.back !== undefined) {
    const off = 56 + 24 * data.back;
    if (sourcePosition === Position.Right) {
      const y = Math.max(sourceY, targetY) + off;
      path = `M ${sourceX} ${sourceY} C ${sourceX + 60} ${sourceY}, ${sourceX + 60} ${y}, ${sourceX} ${y} L ${targetX} ${y} C ${targetX - 60} ${y}, ${targetX - 60} ${targetY}, ${targetX} ${targetY}`;
      [lx, ly] = [(sourceX + targetX) / 2, y];
    } else {
      const x = Math.max(sourceX, targetX) + 100 + off;
      path = `M ${sourceX} ${sourceY} C ${sourceX} ${sourceY + 60}, ${x} ${sourceY + 60}, ${x} ${sourceY} L ${x} ${targetY} C ${x} ${targetY - 60}, ${targetX} ${targetY - 60}, ${targetX} ${targetY}`;
      [lx, ly] = [x, (sourceY + targetY) / 2];
    }
  } else [path, lx, ly] = getBezierPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition });
  return (
    <>
      <BaseEdge id={id} path={path} markerEnd={markerEnd} className={`pv-loop-edge pv-loop-edge--${when}`} />
      <EdgeLabelRenderer>
        <div className="pv-loop-chip nodrag nopan" data-when={when} {...(selected ? { "data-selected": "" } : {})} style={{ transform: `translate(-50%, -50%) translate(${lx}px, ${ly}px)` }}>
          {data?.words}
          {data?.max ? (
            <>
              {" "}
              <b>· max {data.max}</b>
            </>
          ) : null}
        </div>
      </EdgeLabelRenderer>
    </>
  );
}

export const LoopEdge = memo(LoopEdgeView);

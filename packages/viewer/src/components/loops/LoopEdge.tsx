import type { LoopWhen } from "@pervidere/schema";
import { BaseEdge, type Edge, EdgeLabelRenderer, type EdgeProps } from "@xyflow/react";
import { memo } from "react";
import { type Route, routePath } from "../../lib/loopRoute.ts";
import { useLoopEditor } from "../../lib/loopEditor.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { edgeEntries } from "./loopMenu.tsx";

/**
 * A connection: a line with right angles along its route (lib/loopRoute.ts), in its condition's colour
 * and dash, with words only for a condition or a limit. `dim`: it isn't of what is selected.
 */
export type LoopFlowEdge = Edge<{ when: LoopWhen; words: string; route?: Route; dim?: boolean }, "loop">;

function LoopEdgeView({ id, selected, data }: EdgeProps<LoopFlowEdge>) {
  if (!data?.route) return null;
  const { line, head } = routePath(data.route.points);
  const [x, y] = data.route.at;
  const mark = { ...(data.dim ? { "data-dim": "" } : {}), ...(selected ? { "data-selected": "" } : {}) };
  return (
    <>
      <g {...mark}>
        <BaseEdge id={id} path={line} interactionWidth={16} className={`pv-loop-edge pv-loop-edge--${data.when}`} />
        <path d={head} className={`pv-loop-head pv-loop-head--${data.when}`} />
      </g>
      {data.words && (
        <EdgeLabelRenderer>
          <button type="button" tabIndex={-1} className="pv-loop-chip nodrag nopan" data-when={data.when} {...mark} style={{ transform: `translate(-50%, -50%) translate(${x}px, ${y}px)` }} onClick={() => useLoopEditor.getState().openEdge(id)} onContextMenu={(e) => openMenu(e, () => edgeEntries(id))}>
            {data.words}
          </button>
        </EdgeLabelRenderer>
      )}
    </>
  );
}

export const LoopEdge = memo(LoopEdgeView);

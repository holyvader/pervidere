import type { Edge } from "@xyflow/react";
import { create } from "zustand";
import type { ConditionEdgeData } from "../ConditionEdge.tsx";

/** The relations under the pointer, by their pair's key (edges.ts): their label shows while it's there. */
export const useEdgeHover = create<{ pair?: string }>(() => ({}));

const pairOf = (edge: Edge) => (edge.data as ConditionEdgeData | undefined)?.pair?.key;

/** React Flow's edge pointer events, for a diagram that draws relations (Canvas, All changes). */
export const edgeHoverProps = {
  onEdgeMouseEnter: (_: unknown, edge: Edge) => useEdgeHover.setState({ pair: pairOf(edge) }),
  onEdgeMouseLeave: (_: unknown, edge: Edge) => {
    if (useEdgeHover.getState().pair === pairOf(edge)) useEdgeHover.setState({ pair: undefined });
  },
};

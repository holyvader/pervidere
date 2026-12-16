import { memo } from "react";
import { GRAPH_COLORS, type GraphRow, laneX, linePath } from "../../lib/gitGraph.ts";
import { laneColor } from "./gitLogView.ts";

/*
 * One row's slice of the commit graph (design D6): lines in the top half join the dot at mid-height,
 * lines in the bottom half leave it; the dot is filled (r 3.5), hollow for a merge, bigger with a
 * ring for HEAD's commit. Lane colours are the graph.1…8 tokens. `hl`: a hovered lane's colour (the
 * others dim). aria-hidden: the row's name says what the drawing shows.
 */

export const GraphCell = memo(function GraphCell({ row, h, width, fade, head, hl }: { row: GraphRow; h: number; width: number; fade?: boolean; head?: boolean; hl?: number }) {
  const dim = (c: number) => (hl !== undefined && c % GRAPH_COLORS !== hl % GRAPH_COLORS ? 0.35 : undefined);
  const x = laneX(row.col);
  const y = h / 2;
  return (
    <svg className="rae-gitlog__graph" width={width} height={h} viewBox={`0 0 ${width} ${h}`} aria-hidden="true" data-fade={fade || undefined}>
      {row.top.map((l, i) => (
        <path key={`t${i}`} d={linePath(l, "top", h)} stroke={laneColor(l.color)} opacity={dim(l.color)} />
      ))}
      {row.bottom.map((l, i) => (
        <path key={`b${i}`} d={linePath(l, "bottom", h)} stroke={laneColor(l.color)} opacity={dim(l.color)} />
      ))}
      {head ? (
        <circle cx={x} cy={y} r={4.5} fill={row.merge ? "var(--chakra-colors-panel-bg)" : laneColor(row.color)} stroke="var(--chakra-colors-fg)" opacity={dim(row.color)} />
      ) : row.merge ? (
        <circle cx={x} cy={y} r={3.5} fill="var(--chakra-colors-panel-bg)" stroke={laneColor(row.color)} opacity={dim(row.color)} />
      ) : (
        <circle cx={x} cy={y} r={3.5} fill={laneColor(row.color)} stroke="var(--chakra-colors-panel-bg)" opacity={dim(row.color)} />
      )}
    </svg>
  );
});

/** The "Uncommitted changes" row's drawing: a hollow dot above HEAD's lane, a dashed line down to it. */
export function UncommittedCell({ col, h, width }: { col: number; h: number; width: number }) {
  const x = laneX(col);
  return (
    <svg className="rae-gitlog__graph" width={width} height={h} aria-hidden="true">
      <path className="rae-gitlog__dash" d={`M${x} ${h / 2}V${h}`} stroke="var(--chakra-colors-fg-subtle)" />
      <circle cx={x} cy={h / 2} r={3.5} fill="var(--chakra-colors-panel-bg)" stroke="var(--chakra-colors-fg-subtle)" />
    </svg>
  );
}

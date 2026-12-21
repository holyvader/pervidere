import type { Edge as GraphEdge } from "@rae/schema";
import { tokenVar } from "@rae/design-system";
import { MarkerType } from "@xyflow/react";
import { useMemo } from "react";
import { bundleRelations, type Collapse } from "../../graph/collapse.ts";
import type { DrawnGraph } from "../../graph/drawn.ts";
import type { PlacedElement } from "../../graph/layout.ts";
import { edgeChange } from "../../lib/diff.ts";
import type { ConditionEdgeData, ConditionFlowEdge } from "../ConditionEdge.tsx";
import type { Lod } from "../lod.ts";
import type { Related } from "./nodes.ts";

/*
 * The canvas's edges, in three memoized steps so each change re-creates only what it must: the drawn
 * relations (colour, dash, lanes, diff marks) → bundled per block pair under a collapse → the
 * selection's edges marked (or, far out on a big diagram, the only ones drawn).
 */

/** CSS class (colour, dash shape, speed: canvas.css) and arrow colour of each relation. */
function edgeLook(e: GraphEdge): { className: string; color: string } {
  switch (e.kind) {
    case "imports":
      if (e.importType === "type-only") return { className: "rae-edge rae-edge--imports-type", color: tokenVar("relation.importsMuted") };
      if (e.importType === "lazy" || e.importType === "dynamic" || e.importType === "next-dynamic")
        return { className: "rae-edge rae-edge--imports-lazy", color: tokenVar("relation.imports") };
      return { className: "rae-edge rae-edge--imports", color: tokenVar("relation.imports") };
    case "renders":
      return { className: "rae-edge rae-edge--renders", color: tokenVar("relation.renders") };
    case "usesHook":
      return { className: "rae-edge rae-edge--usesHook", color: tokenVar("relation.usesHook") };
    case "invokes":
      return { className: "rae-edge rae-edge--invokes", color: tokenVar("relation.invokes") };
    case "invokesAction":
      return { className: "rae-edge rae-edge--invokesAction", color: tokenVar("relation.invokesAction") };
    case "declares":
      return { className: "rae-edge rae-edge--declares", color: tokenVar("relation.declares") };
    case "usesType":
      return { className: "rae-edge rae-edge--usesType", color: tokenVar("relation.usesType") };
    case "routeFile":
    case "routeChild":
      return { className: "rae-edge rae-edge--routeFile", color: tokenVar("relation.routeFile") };
    case "navigates":
      return { className: "rae-edge rae-edge--navigates", color: tokenVar("relation.navigates") };
    case "fetches":
      return { className: "rae-edge rae-edge--fetches", color: tokenVar("relation.fetches") };
    case "revalidates":
      return { className: "rae-edge rae-edge--revalidates", color: tokenVar("relation.revalidates") };
    case "runsBefore":
      return { className: "rae-edge rae-edge--runsBefore", color: tokenVar("relation.runsBefore") };
    case "invalidates":
      return { className: "rae-edge rae-edge--invalidates", color: tokenVar("relation.invalidates") };
  }
}

/** Room (px) between relations drawn side by side between the same two nodes. */
const EDGE_LANE = 6;

/*
 * Layers (React Flow's `zIndexMode="manual"`: exactly these): folder frames, by depth, at the bottom;
 * the lines over them; cards and files over the lines, so a line passes under what it doesn't reach.
 */
const EDGE_Z = 100;
export const CARD_Z = 200;

export function useCanvasEdges({ graph, placed, showDiff, collapse, related, lod, appearing }: { graph: DrawnGraph; placed: PlacedElement[]; showDiff: boolean; collapse: Collapse; related: Related; lod: Lod; appearing: ReadonlySet<string> }): ConditionFlowEdge[] {
  const baseEdges = useMemo<ConditionFlowEdge[]>(() => {
    const drawn = new Set(placed.map((p) => p.element.id));
    // Relations between two rows of one file aren't drawn: inside a file they're noise (the details
    // panel and the tooltip still list them).
    const at = new Map(placed.map((p) => [p.element.id, p]));
    const fileOf = (id: string) => {
      const p = at.get(id);
      const parent = p?.element.parent ? at.get(p.element.parent) : undefined;
      return p && !p.holds && parent?.element.kind === "module" ? parent.element.id : undefined;
    };
    const insideOneFile = (a: string, b: string) => {
      const f = fileOf(a);
      return f !== undefined && f === fileOf(b);
    };
    const shown = graph.relations.filter((r) => drawn.has(r.source) && drawn.has(r.target) && !insideOneFile(r.source, r.target));
    // several relations between the same two nodes (either way) run side by side, in lanes
    const pairs = new Map<string, DrawnGraph["relations"]>();
    for (const r of shown) {
      const key = r.source < r.target ? `${r.source}\n${r.target}` : `${r.target}\n${r.source}`;
      const pair = pairs.get(key);
      if (pair) pair.push(r);
      else pairs.set(key, [r]);
    }
    // … with one label for them all, on the middle one
    const laneOf = new Map<string, Pick<ConditionEdgeData, "lane" | "pair">>();
    for (const [key, rs] of pairs)
      rs.forEach((r, i) =>
        laneOf.set(r.id, {
          lane: (i - (rs.length - 1) / 2) * EDGE_LANE,
          pair: { key, label: i === Math.floor((rs.length - 1) / 2) ? rs.map((x) => ({ edge: x.edge, change: showDiff ? edgeChange(x.edge) : undefined })) : undefined },
        }),
      );
    return shown
      .map(({ id, source, target, edge: e }) => {
        const look = edgeLook(e);
        const change = showDiff ? edgeChange(e) : undefined;
        return {
          id,
          source,
          target,
          type: "condition",
          className: change ? `${look.className} rae-edge--${change}` : look.className,
          data: { edge: e, change, ...laneOf.get(id) },
          zIndex: EDGE_Z,
          markerEnd: { type: MarkerType.ArrowClosed, color: change ? tokenVar(`diff.${change}.solid`) : look.color, width: 12, height: 12 },
        };
      });
  }, [graph, placed, showDiff]);

  // Under a collapse, relations into a block connect the block, one edge per block pair (thicker
  // for more), in the relation's colour when they're all one kind.
  const shownEdges = useMemo<ConditionFlowEdge[]>(() => {
    const { kept, bundles } = bundleRelations(baseEdges, collapse);
    if (!bundles.length) return kept;
    return [
      ...kept,
      ...bundles.map(({ source, target, members }) => {
        const look = members.every((m) => m.className === members[0].className) ? members[0].className : "rae-edge rae-edge--imports";
        return {
          id: `bundle:${source}>${target}`,
          source,
          target,
          type: "condition" as const,
          className: `${look} rae-edge--bundle`,
          data: { edge: members[0].data!.edge, bundle: members.map((m) => m.id) },
          zIndex: EDGE_Z,
        };
      }),
    ];
  }, [baseEdges, collapse]);

  // Far out (a big diagram's whole map), only the selection's edges: thousands of lines across the
  // map read as nothing, and cost the most to draw.
  const mapOnly = lod === "far" && collapse.frames.size > 0;
  const edges = useMemo<ConditionFlowEdge[]>(() => {
    const isRelated = (e: ConditionFlowEdge) => related.edges.has(e.id) || !!e.data?.bundle?.some((id) => related.edges.has(id));
    const mark = (e: ConditionFlowEdge) => ({ ...e, className: `${e.className} rae-edge--related`, zIndex: EDGE_Z + 1, data: { ...e.data!, related: true } });
    if (mapOnly) return shownEdges.filter(isRelated).map(mark);
    return related.edges.size ? shownEdges.map((e) => (isRelated(e) ? mark(e) : e)) : shownEdges;
  }, [shownEdges, related, mapOnly]);

  // relations to or from what a Claude edit just added fade in with it
  return useMemo(
    () => (appearing.size ? edges.map((e) => (appearing.has(e.source) || appearing.has(e.target) ? { ...e, className: `${e.className ?? ""} rae-appear` } : e)) : edges),
    [edges, appearing],
  );
}

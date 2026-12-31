import { EmptyState, useColorMode } from "@pervidere/design-system";
import type { LoopGraph } from "@pervidere/schema";
import { applyNodeChanges, Background, BackgroundVariant, type Connection, type NodeChange, ReactFlow, ReactFlowProvider, SelectionMode, useReactFlow } from "@xyflow/react";
import { useEffect, useMemo, useState } from "react";
import type { FlowChange } from "../../lib/flowDraft.ts";
import { rectsOf } from "../../lib/loopEdits.ts";
import { pickedIds, useLoopEditor } from "../../lib/loopEditor.ts";
import { routeFlow } from "../../lib/loopRoute.ts";
import { branchesOf, groupOf, groupSize, joinChip, edgeAria, lineWords, nodeAria, startIds } from "../../lib/loopGraph.ts";
import { GroupNode, type GroupFlowNode } from "./GroupNode.tsx";
import { LoopEdge, type LoopFlowEdge } from "./LoopEdge.tsx";
import { StepNode, type StepFlowNode } from "./StepNode.tsx";
import { openMenu } from "../../lib/menuHost.ts";
import { changeEntries } from "./flowDrawMenu.tsx";
import { edgeEntries, paneEntries, stepEntries } from "./loopMenu.tsx";

/*
 * The loop editor's canvas: its own React Flow instance (own provider, root class pv-loop-flow).
 * Selection belongs to the editor store (A13): select changes become store actions and nodes are
 * rebuilt with `selected` from it; local node state only keeps drag positions and measurements.
 */

// a group is type "parallel", never React Flow's built-in "group" (A13)
const nodeTypes = { step: StepNode, parallel: GroupNode };
type FlowNode = StepFlowNode | GroupFlowNode;
const edgeTypes = { loop: LoopEdge };
/** A key held to select one more, or with a drag on the empty canvas everything in a box. */
const MORE = ["Shift", "Meta", "Control"];
/** How wide a letter on a line is (11px, the app's font). */
const CHAR = 5.8;
const FIT = { padding: 0.15, minZoom: 0.6, maxZoom: 1 };

export interface CanvasInfo {
  problems: Map<string, string>;
  missing: Set<string>;
  models: Record<string, string>;
  /** What each role is called, by its name. */
  roles: Record<string, string>;
}

interface CanvasProps {
  graph: LoopGraph;
  info: CanvasInfo;
  /** Changes waiting for Keep or Undo: the flow from before them (its removed steps still show), and which they are. */
  before?: LoopGraph;
  changes?: readonly FlowChange[];
}

function Canvas({ graph, info, before, changes }: CanvasProps) {
  const colorMode = useColorMode();
  const selected = useLoopEditor((s) => s.selected);
  const several = useLoopEditor((s) => s.several);
  const openEdge = useLoopEditor((s) => s.edge);
  const picked = useMemo(() => pickedIds({ selected, several }), [selected, several]);
  const { fitView } = useReactFlow();
  const built = useMemo<FlowNode[]>(() => {
    const mark = new Map(changes?.flatMap((c) => (c.step ? [[c.step, c.kind] as const] : [])));
    const said = (id: string) => (mark.has(id) ? { change: mark.get(id)! } : {});
    // steps that go: where they were, not to be picked or moved; a group with its steps
    const gone = (before?.nodes ?? []).filter((n) => mark.get(n.id) === "removed" && (!groupOf(before!, n.id) || mark.get(groupOf(before!, n.id)!.id) === "removed"));
    const ghosts = [...gone.filter((n) => !groupOf(before!, n.id)), ...gone.filter((n) => groupOf(before!, n.id))].map((n): FlowNode => {
      const grp = groupOf(before!, n.id);
      const common = { id: n.id, position: { x: n.x, y: n.y }, style: { pointerEvents: "all" as const }, selectable: false, draggable: false, connectable: false, focusable: false, ariaLabel: `${n.label}, removed` };
      if (n.kind === "parallel") return { ...common, type: "parallel", data: { step: n, chip: joinChip(before!, n), layout: graph.layout, change: "removed", ...groupSize(branchesOf(before!, n.id).length, graph.layout) } };
      return { ...common, type: "step", ...(grp ? { parentId: grp.id, extent: "parent" as const } : {}), data: { step: n, layout: graph.layout, start: false, change: "removed", ...(grp ? { branch: true } : {}) } };
    });
    return [
      ...ghosts,
      // a parent comes before its children (A13); branches are placed by their frame (D4)
      ...[...graph.nodes.filter((n) => !groupOf(graph, n.id)), ...graph.nodes.filter((n) => groupOf(graph, n.id))].map((n): FlowNode => {
        const common = { id: n.id, position: { x: n.x, y: n.y }, selected: picked.includes(n.id), ariaLabel: `${nodeAria(graph, n)}${mark.has(n.id) ? `, ${mark.get(n.id) === "added" ? "new" : "changed"}` : ""}` };
        const problem = info.problems.has(n.id) ? { problem: info.problems.get(n.id) } : {};
        if (n.kind === "parallel") return { ...common, type: "parallel", data: { step: n, chip: joinChip(graph, n), layout: graph.layout, ...groupSize(branchesOf(graph, n.id).length, graph.layout), ...problem, ...said(n.id) } };
        const grp = groupOf(graph, n.id);
        return {
          ...common,
          type: "step",
          ...(grp ? { parentId: grp.id, extent: "parent" as const, draggable: false } : {}),
          data: { step: n, layout: graph.layout, start: startIds(graph).has(n.id), ...(grp ? { branch: true } : {}), ...(n.kind === "agent" && info.models[n.agent] ? { model: info.models[n.agent] } : {}), ...(n.kind === "agent" && info.roles[n.agent] ? { role: info.roles[n.agent] } : {}), ...(info.missing.has(n.id) ? { missing: true } : {}), ...problem, ...said(n.id) },
        };
      }),
    ];
  }, [graph, picked, info, before, changes]);
  // local nodes keep React Flow's measurements and the drag in progress; re-synced during render. Nothing
  // else of the old node: one that left its group would keep its parent, and couldn't be moved
  const [nodes, setNodes] = useState(built);
  const [from, setFrom] = useState(built);
  if (from !== built) {
    setFrom(built);
    setNodes(
      built.map((b) => {
        const old = nodes.find((n) => n.id === b.id);
        return { ...(old?.measured ? { measured: old.measured } : {}), ...(old?.dragging ? { dragging: true } : {}), ...b };
      }),
    );
  }
  // the lines follow the cards while they are dragged: their places are the local nodes'
  const edges = useMemo<LoopFlowEdge[]>(() => {
    const kind = (id: string) => graph.nodes.find((n) => n.id === id)?.kind;
    const now = new Map(nodes.map((n) => [n.id, n.position]));
    const rects = rectsOf({ ...graph, nodes: graph.nodes.map((n) => (groupOf(graph, n.id) ? n : { ...n, ...now.get(n.id) })) });
    const words = new Map(graph.edges.map((e) => [e.id, lineWords(kind(e.from), e)]));
    const routes = routeFlow(graph.edges.map((e) => ({ id: e.id, from: e.from, to: e.to, when: e.when, words: words.get(e.id) ? words.get(e.id)!.length * CHAR + 18 : 0 })), rects, graph.layout);
    const near = new Set(picked.map((id) => groupOf(graph, id)?.id ?? id));
    return graph.edges.map((e) => {
      const dim = near.size > 0 && !near.has(e.from) && !near.has(e.to);
      return { id: e.id, source: e.from, target: e.to, type: "loop", selected: e.id === openEdge, ariaLabel: edgeAria(graph, e), data: { when: e.when, words: words.get(e.id)!, ...(routes.has(e.id) ? { route: routes.get(e.id)! } : {}), ...(dim ? { dim: true } : {}) } };
    });
  }, [graph, nodes, picked, openEdge]);
  const onNodesChange = (changes: NodeChange<FlowNode>[]) => {
    const ed = useLoopEditor.getState();
    const picks = changes.filter((c) => c.type === "select");
    if (picks.length) {
      const now = new Set(pickedIds(ed));
      for (const c of picks) if (c.selected) now.add(c.id); else now.delete(c.id);
      // a box takes a group whole, not its steps one by one
      ed.pick([...now].filter((id) => picks.length === 1 || !groupOf(graph, id) || !now.has(groupOf(graph, id)!.id)));
    }
    // a drag's end, or an arrow key: the places go to the store
    const moved = changes.flatMap((c) => (c.type === "position" && c.position && !c.dragging ? [{ id: c.id, ...c.position }] : []));
    if (moved.length) ed.moveAll(moved);
    setNodes((ns) => applyNodeChanges(changes.filter((c) => c.type !== "select"), ns));
  };
  // a group is connected, never a step inside it (P5)
  const valid = (c: Connection | LoopFlowEdge) => c.source !== c.target && !groupOf(graph, c.source) && !groupOf(graph, c.target) && !graph.edges.some((e) => e.from === c.source && e.to === c.target) && graph.nodes.find((n) => n.id === c.source)?.kind !== "end";
  // the layout direction changed or the steps were arranged: fit again once the glide is under way
  const shape = `${graph.layout}:${graph.nodes.length}:${before ? "review" : ""}`;
  useEffect(() => {
    const t = setTimeout(() => void fitView(FIT), 60);
    return () => clearTimeout(t);
  }, [shape, fitView]);
  if (!graph.nodes.length)
    return (
      <EmptyState title="No steps" description="Add a step with the toolbar. The first one is the start. Connect steps by dragging from a step's edge, or in its panel under Goes to." />
    );
  return (
    <ReactFlow<FlowNode, LoopFlowEdge>
      className="pv-loop-flow"
      colorMode={colorMode}
      proOptions={{ hideAttribution: true }}
      nodes={nodes}
      edges={edges}
      nodeTypes={nodeTypes}
      edgeTypes={edgeTypes}
      onNodesChange={onNodesChange}
      onPaneClick={() => useLoopEditor.getState().select(undefined)}
      // one of several, pressed alone: only that one from now on
      onNodeClick={(e, n) => !e.shiftKey && !e.metaKey && !e.ctrlKey && n.data.change !== "removed" && useLoopEditor.getState().select(n.id)}
      onEdgeClick={(_, edge) => useLoopEditor.getState().openEdge(edge.id)}
      onNodeContextMenu={(e, n) => (n.data.change === "removed" ? openMenu(e, () => changeEntries(changes ?? [], changes?.find((c) => c.step === n.id)), "Removed step") : (!picked.includes(n.id) && useLoopEditor.getState().select(n.id), openMenu(e, () => stepEntries(n.id))))}
      onEdgeContextMenu={(e, edge) => openMenu(e, () => edgeEntries(edge.id))}
      onPaneContextMenu={(e) => openMenu(e, () => paneEntries(() => void fitView(FIT)))}
      onConnect={(c) => void useLoopEditor.getState().connect(c.source, c.target)}
      isValidConnection={valid}
      connectOnClick
      deleteKeyCode={null}
      selectionKeyCode="Shift"
      multiSelectionKeyCode={MORE}
      selectionMode={SelectionMode.Partial}
      minZoom={0.3}
      maxZoom={1.5}
      fitView
      fitViewOptions={FIT}
    >
      <Background variant={BackgroundVariant.Dots} gap={16} size={1} color="var(--chakra-colors-canvas-dot)" />
    </ReactFlow>
  );
}

export function LoopCanvas(props: CanvasProps) {
  return (
    <div role="region" aria-label="Flow graph" style={{ flex: 1, minWidth: 0, position: "relative", display: "flex" }}>
      <ReactFlowProvider>
        <Canvas {...props} />
      </ReactFlowProvider>
    </div>
  );
}

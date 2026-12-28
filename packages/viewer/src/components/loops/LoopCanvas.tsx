import { EmptyState, useColorMode } from "@pervidere/design-system";
import type { LoopGraph } from "@pervidere/schema";
import { applyNodeChanges, Background, BackgroundVariant, type Connection, MarkerType, type NodeChange, ReactFlow, ReactFlowProvider, useReactFlow } from "@xyflow/react";
import { useEffect, useMemo, useState } from "react";
import type { FlowChange } from "../../lib/flowDraft.ts";
import { useLoopEditor } from "../../lib/loopEditor.ts";
import { branchesOf, groupOf, groupSize, joinChip, edgeAria, nodeAria, whenWords, startIds } from "../../lib/loopGraph.ts";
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
        const common = { id: n.id, position: { x: n.x, y: n.y }, selected: n.id === selected, ariaLabel: `${nodeAria(graph, n)}${mark.has(n.id) ? `, ${mark.get(n.id) === "added" ? "new" : "changed"}` : ""}` };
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
  }, [graph, selected, info, before, changes]);
  // local nodes keep React Flow's measurements and the drag in progress; re-synced during render
  const [nodes, setNodes] = useState(built);
  const [from, setFrom] = useState(built);
  if (from !== built) {
    setFrom(built);
    setNodes(built.map((b) => ({ ...nodes.find((n) => n.id === b.id), ...b })));
  }
  const edges = useMemo<LoopFlowEdge[]>(() => {
    const at = (id: string) => graph.nodes.find((n) => n.id === id);
    const axis = (id: string) => (graph.layout === "LR" ? (at(id)?.x ?? 0) : (at(id)?.y ?? 0));
    let lane = 0;
    return graph.edges.map((e) => {
      const back = axis(e.to) <= axis(e.from) ? lane++ : undefined;
      return {
        id: e.id,
        source: e.from,
        target: e.to,
        type: "loop",
        ariaLabel: edgeAria(graph, e),
        markerEnd: { type: MarkerType.ArrowClosed, width: 14, height: 14, color: `var(--chakra-colors-${e.when === "pass" ? "diff-added-fg" : e.when === "fail" ? "diff-removed-fg" : "fg-muted"})` },
        data: { when: e.when, words: whenWords(at(e.from)?.kind, e.when), ...(e.max ? { max: e.max } : {}), ...(back !== undefined ? { back } : {}) },
      };
    });
  }, [graph]);
  const onNodesChange = (changes: NodeChange<FlowNode>[]) => {
    const ed = useLoopEditor.getState();
    for (const c of changes) {
      if (c.type === "select" && c.selected) ed.select(c.id);
      // a drag's end, or an arrow key: the place goes to the store
      if (c.type === "position" && c.position && !c.dragging) ed.move(c.id, c.position.x, c.position.y);
    }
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
      <EmptyState title="No steps" description="Add a step with the toolbar. The first one is the start. Connect steps by dragging from a step's edge, or with Add connection in the step's panel." />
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
      onNodeContextMenu={(e, n) => (n.data.change === "removed" ? openMenu(e, () => changeEntries(changes ?? [], changes?.find((c) => c.step === n.id)), "Removed step") : (useLoopEditor.getState().select(n.id), openMenu(e, () => stepEntries(n.id))))}
      onEdgeContextMenu={(e, edge) => openMenu(e, () => edgeEntries(edge.id))}
      onPaneContextMenu={(e) => openMenu(e, () => paneEntries(() => void fitView(FIT)))}
      onConnect={(c) => void useLoopEditor.getState().connect(c.source, c.target)}
      isValidConnection={valid}
      connectOnClick
      deleteKeyCode={null}
      selectionKeyCode={null}
      multiSelectionKeyCode={null}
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

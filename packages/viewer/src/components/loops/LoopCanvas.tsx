import { EmptyState, useColorMode } from "@rae/design-system";
import type { LoopGraph } from "@rae/schema";
import { applyNodeChanges, Background, BackgroundVariant, type Connection, MarkerType, type NodeChange, ReactFlow, ReactFlowProvider, useReactFlow } from "@xyflow/react";
import { useEffect, useMemo, useState } from "react";
import { useLoopEditor } from "../../lib/loopEditor.ts";
import { edgeAria, nodeAria, whenWords } from "../../lib/loopGraph.ts";
import { LoopEdge, type LoopFlowEdge } from "./LoopEdge.tsx";
import { StepNode, type StepFlowNode } from "./StepNode.tsx";

/*
 * The loop editor's canvas: its own React Flow instance (own provider, root class rae-loop-flow).
 * Selection belongs to the editor store (A13): select changes become store actions and nodes are
 * rebuilt with `selected` from it; local node state only keeps drag positions and measurements.
 */

const nodeTypes = { step: StepNode };
const edgeTypes = { loop: LoopEdge };
const FIT = { padding: 0.15, minZoom: 0.6, maxZoom: 1 };

export interface CanvasInfo {
  problems: Map<string, string>;
  missing: Set<string>;
  models: Record<string, string>;
}

function Canvas({ graph, info }: { graph: LoopGraph; info: CanvasInfo }) {
  const colorMode = useColorMode();
  const selected = useLoopEditor((s) => s.selected);
  const { fitView } = useReactFlow();
  const built = useMemo<StepFlowNode[]>(
    () =>
      graph.nodes.map((n) => ({
        id: n.id,
        type: "step",
        position: { x: n.x, y: n.y },
        selected: n.id === selected,
        ariaLabel: nodeAria(graph, n),
        data: { step: n, layout: graph.layout, start: graph.start === n.id, ...(n.kind === "agent" && info.models[n.agent] ? { model: info.models[n.agent] } : {}), ...(info.missing.has(n.id) ? { missing: true } : {}), ...(info.problems.has(n.id) ? { problem: info.problems.get(n.id) } : {}) },
      })),
    [graph, selected, info],
  );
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
  const onNodesChange = (changes: NodeChange<StepFlowNode>[]) => {
    const ed = useLoopEditor.getState();
    for (const c of changes) {
      if (c.type === "select" && c.selected) ed.select(c.id);
      // a drag's end, or an arrow key: the place goes to the store
      if (c.type === "position" && c.position && !c.dragging) ed.move(c.id, c.position.x, c.position.y);
    }
    setNodes((ns) => applyNodeChanges(changes.filter((c) => c.type !== "select"), ns));
  };
  const valid = (c: Connection | LoopFlowEdge) => c.source !== c.target && !graph.edges.some((e) => e.from === c.source && e.to === c.target) && graph.nodes.find((n) => n.id === c.source)?.kind !== "end";
  // the layout direction changed or the steps were arranged: fit again once the glide is under way
  const shape = `${graph.layout}:${graph.nodes.length}`;
  useEffect(() => {
    const t = setTimeout(() => void fitView(FIT), 60);
    return () => clearTimeout(t);
  }, [shape, fitView]);
  if (!graph.nodes.length)
    return (
      <EmptyState title="No steps" description="Add a step with the toolbar. The first one is the start. Connect steps by dragging from a step's edge, or with Add connection in the step's panel." />
    );
  return (
    <ReactFlow<StepFlowNode, LoopFlowEdge>
      className="rae-loop-flow"
      colorMode={colorMode}
      proOptions={{ hideAttribution: true }}
      nodes={nodes}
      edges={edges}
      nodeTypes={nodeTypes}
      edgeTypes={edgeTypes}
      onNodesChange={onNodesChange}
      onPaneClick={() => useLoopEditor.getState().select(undefined)}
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

export function LoopCanvas(props: { graph: LoopGraph; info: CanvasInfo }) {
  return (
    <div role="region" aria-label="Loop graph" style={{ flex: 1, minWidth: 0, position: "relative", display: "flex" }}>
      <ReactFlowProvider>
        <Canvas {...props} />
      </ReactFlowProvider>
    </div>
  );
}

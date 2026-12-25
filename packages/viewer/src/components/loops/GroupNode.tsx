import { IconParallel } from "@pervidere/design-system/icons";
import type { LoopNode } from "@pervidere/schema";
import { Handle, type Node, type NodeProps, Position } from "@xyflow/react";
import { memo } from "react";
import { CHANGE_WORD, type StepChange } from "../../lib/flowDraft.ts";

/** A parallel group's frame on the loop canvas (D3): header (icon, label; the join chip), the handles; its branches are child nodes. Plain HTML + CSS. */
export type GroupFlowNode = Node<{ step: Extract<LoopNode, { kind: "parallel" }>; chip: string; problem?: string; layout: "LR" | "TB"; w: number; h: number; change?: StepChange }, "parallel">;

function GroupNodeView({ data }: NodeProps<GroupFlowNode>) {
  const lr = data.layout === "LR";
  return (
    <div className="pv-loop-group" data-change={data.change} style={{ width: data.w, height: data.h }}>
      <Handle type="target" position={lr ? Position.Left : Position.Top} />
      <div className="pv-loop-group__head">
        <IconParallel size={14} />
        <span className="pv-loop-group__name">{data.step.label}</span>
        {data.change && <span className="pv-loop-step__mark" data-change={data.change}>{CHANGE_WORD[data.change]}</span>}
      </div>
      <div className="pv-loop-group__chip" title={data.chip}>
        {data.chip}
      </div>
      <Handle type="source" position={lr ? Position.Right : Position.Bottom} />
      {data.problem && <span className="pv-loop-step__problem" title={data.problem} aria-hidden="true">!</span>}
    </div>
  );
}

export const GroupNode = memo(GroupNodeView);

import { IconAgent, IconApi, IconUnavailable, IconBranch, IconCheckpoint, IconComment, IconCommit, IconContracts, IconEdit, IconEnd, IconError, IconExternal, IconIssues, IconMerge, IconNewFile, IconNewFolder, IconParallel, IconPullRequest, IconPlay, IconPush, IconRepeat, IconRuler, IconSchedule, IconScripts, IconTests, IconTicket, IconUnlock, IconWarning } from "@pervidere/design-system/icons";
import type { LoopNode } from "@pervidere/schema";
import { Handle, type Node, type NodeProps, Position } from "@xyflow/react";
import { memo } from "react";
import { CHANGE_WORD, type StepChange } from "../../lib/flowDraft.ts";
import { isFixed, secondLine } from "../../lib/loopGraph.ts";

/** A step's card on the loop canvas: kind icon, label, chips, its second and third lines, the problem mark. */
export type StepFlowNode = Node<{ step: LoopNode; model?: string; role?: string; missing?: boolean; problem?: string; start: boolean; layout: "LR" | "TB"; /** A parallel step: no handles, one access word (D5). */ branch?: boolean; /** Waiting for Keep or Undo. */ change?: StepChange }, "step">;

const ICONS = { agent: IconAgent, script: IconScripts, human: IconCheckpoint, end: IconEnd, parallel: IconParallel, contracts: IconContracts };
const EVENT_ICONS = { manual: IconPlay, commit: IconCommit, push: IconPush, request: IconPullRequest, merged: IconMerge, ciFailed: IconWarning, feedback: IconComment, reviewAsked: IconIssues, mainMoved: IconBranch, testsFailed: IconTests, contractBroken: IconContracts, appError: IconError, ticket: IconTicket, schedule: IconSchedule, folderAdded: IconNewFolder, fileAdded: IconNewFile, fileChanged: IconEdit, fileOver: IconRuler, importForbidden: IconUnavailable, ruleLoosened: IconUnlock, importCycle: IconRepeat, packageAdded: IconExternal, apiChanged: IconApi };

function StepNodeView({ data }: NodeProps<StepFlowNode>) {
  const { step, layout, start, problem, missing, branch, change } = data;
  const Icon = step.kind === "event" ? EVENT_ICONS[step.on] : step.kind === "action" ? EVENT_ICONS[step.do] : ICONS[step.kind];
  const lr = layout === "LR";
  const excerpt = step.kind === "agent" || step.kind === "human" ? step.instructions.split("\n").find((l) => l.trim()) : step.kind === "script" ? "Passes on exit 0" : step.kind === "event" && (step.every || step.files) ? "Starts the flow" : isFixed(step) ? "Built in" : undefined;
  const line2 = step.kind === "agent" && missing ? `missing role: ${step.agent}` : step.kind === "script" && missing ? `missing script: ${step.script}` : secondLine(step, data.model, data.role);
  return (
    <div className="pv-loop-step" data-kind={step.kind} data-change={change}>
      {!branch && <Handle type="target" position={lr ? Position.Left : Position.Top} />}
      {start && <span className="pv-loop-step__stub" data-dir={layout} />}
      <div className="pv-loop-step__head">
        <Icon size={14} />
        <span className="pv-loop-step__name">{step.label}</span>
        {change ? (
          <span className="pv-loop-step__mark" data-change={change}>{CHANGE_WORD[change]}</span>
        ) : branch && step.kind === "agent" ? (
          <span className="pv-loop-step__flag" title={step.tree ? `Edits its own copy${step.writes ? `, writes ${step.writes}` : ""}` : step.writes}>
            {step.tree ? "own copy" : step.writes ? "writes" : "read only"}
          </span>
        ) : start ? (
          <span className="pv-loop-step__chip">Start</span>
        ) : (
          step.kind === "agent" && (step.readOnly || step.fresh) && <span className="pv-loop-step__flag">{step.readOnly ? "read only" : "fresh"}</span>
        )}
      </div>
      {step.kind !== "end" && (
        <>
          <div className="pv-loop-step__line" {...(missing ? { "data-missing": "" } : {})}>{line2}</div>
          <div className="pv-loop-step__excerpt" {...(excerpt ? {} : { "data-empty": "" })}>{excerpt ?? "No extra instructions"}</div>
          {!branch && <Handle type="source" position={lr ? Position.Right : Position.Bottom} />}
        </>
      )}
      {problem && <span className="pv-loop-step__problem" title={problem} aria-hidden="true">!</span>}
    </div>
  );
}

export const StepNode = memo(StepNodeView);

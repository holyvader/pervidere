import { IconAgent, IconApi, IconBell, IconBranch, IconCheckpoint, IconComment, IconCommit, IconContracts, IconEdit, IconEnd, IconError, IconExternal, IconIssues, IconMerge, IconNewFile, IconNewFolder, IconParallel, IconPlay, IconPullRequest, IconPush, IconRepeat, IconRuler, IconSchedule, IconScripts, IconTests, IconTicket, IconUnavailable, IconUnlock, IconWarning } from "@pervidere/design-system/icons";
import type { LoopNode } from "@pervidere/schema";

const ICONS = { agent: IconAgent, script: IconScripts, human: IconCheckpoint, end: IconEnd, parallel: IconParallel, contracts: IconContracts };
const EVENT_ICONS = { manual: IconPlay, commit: IconCommit, push: IconPush, request: IconPullRequest, merged: IconMerge, ciFailed: IconWarning, feedback: IconComment, reviewAsked: IconIssues, mainMoved: IconBranch, testsFailed: IconTests, contractBroken: IconContracts, appError: IconError, ticket: IconTicket, schedule: IconSchedule, folderAdded: IconNewFolder, fileAdded: IconNewFile, fileChanged: IconEdit, fileOver: IconRuler, importForbidden: IconUnavailable, ruleLoosened: IconUnlock, importCycle: IconRepeat, packageAdded: IconExternal, apiChanged: IconApi, notify: IconBell };

/** A step's icon: its kind's; an event's or an action's own. The same on the canvas, in the list and in the panel. */
export function StepIcon({ step, size }: { step: LoopNode; size: number }) {
  const Icon = step.kind === "event" ? EVENT_ICONS[step.on] : step.kind === "action" ? EVENT_ICONS[step.do] : ICONS[step.kind];
  return <Icon size={size} />;
}

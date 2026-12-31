import { ActionIconButton, Box, Button, Flex, Input, LineInput, NoticeCard, PanelBar, SegmentedControl, Select, SettingLine, Stepper, Text, Textarea, textPx, Tooltip } from "@pervidere/design-system";
import { IconBack, IconEdit, IconLineUpColumn, IconLineUpRow, IconParallel, IconPlus, IconRemove, IconTrash, IconUngroup, IconWarning } from "@pervidere/design-system/icons";
import { type FlowActionKind, type FlowEventKind, type FlowFileEventKind, type FlowSchedule, flowStarts, type FlowTone, FLOW_TONES, isNotify, type LibraryScope, type LoopGraph, type LoopNode, NOTIFY_MAX } from "@pervidere/schema";
import { useRef, useState, useLayoutEffect } from "react";
import { useAgent, useAiName, useEngine } from "../../lib/agent.ts";
import { sayAs } from "../../lib/assistants.ts";
import { shownName, typedTitle } from "../../lib/shownName.ts";
import { agentOptions, type FormState, formOf, SCOPE_HINT, SCOPE_OPTIONS, skillOptions, useLibrary } from "../../lib/agentLibrary.ts";
import { useLoop } from "../../lib/agentLoop.ts";
import { ACTIONS, TONE_WORDS } from "../../lib/flowActionWords.ts";
import type { FlowChange } from "../../lib/flowDraft.ts";
import { EVENTS } from "../../lib/flowEvents.ts";
import { isAboutRules, isFileKind } from "../../lib/flowFiles.ts";
import { fillNotice } from "../../lib/flowNotices.ts";
import { flowId, type FlowPlace, LIMIT_DEFAULT, setPlace, useFlowRuns } from "../../lib/flowRuns.ts";
import { capital, DAYS, nextRuns, SCHEDULE_HOURS, timeWords } from "../../lib/flowSchedule.ts";
import { PLACES } from "../../lib/flowRunView.ts";
import { type Access, accessOf, accessPatch, groupCheck } from "../../lib/loopEdits.ts";
import { type Draft, useLoopEditor } from "../../lib/loopEditor.ts";
import { asksVerdict, branchesOf, GROUP_MAX, groupOf, INSTRUCTIONS_MAX, isFixed, type LoopProblem, LOOP_MAX, secondLine, stepsOf } from "../../lib/loopGraph.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { useScripts } from "../../lib/scripts.ts";
import { EntryEditor } from "../agent/EntryEditor.tsx";
import { ArchitectureStep } from "./ArchitectureStep.tsx";
import { FilesStep } from "./FilesStep.tsx";
import { DrawnInfo } from "./FlowDraw.tsx";
import { GoesTo } from "./GoesTo.tsx";
import { paneEntries, stepEntries } from "./loopMenu.tsx";
import { noticeWords } from "../Notice.tsx";
import { PanelHeading } from "./PanelHeading.tsx";
import { focusRow, keepFocus, removeAndFocus } from "./removeStep.ts";
import { StepIcon } from "./StepIcon.tsx";
import { StepList } from "./StepList.tsx";

/*
 * The flow editor's right panel. It shows one thing at a time: the flow (its settings, then its steps),
 * the selected step or group, several selected steps, or a role's form (the Library's own, A9). A
 * setting is one line, its name and its value; what it means is the tooltip on its name.
 */

type AgentNode = Extract<LoopNode, { kind: "agent" }>;
const agentsOf = (g: LoopGraph, ids: readonly string[]) => g.nodes.filter((n): n is AgentNode => n.kind === "agent" && ids.includes(n.id));

interface PanelInfo {
  problems: Map<string, string>;
  roles: Record<string, string>;
}

export function FlowPanel({ draft, problems, info, changes }: { draft: Draft; problems: LoopProblem[]; info: PanelInfo; changes: readonly FlowChange[] }) {
  const graph = draft.graph;
  const selected = useLoopEditor((s) => s.selected);
  const several = useLoopEditor((s) => s.several);
  const pane = useLoopEditor((s) => s.pane);
  const node = graph.nodes.find((n) => n.id === selected);
  const editButton = useRef<HTMLSpanElement>(null);
  const [role, setRole] = useState<FormState>();
  const many = several.length > 1;
  const first = useRef(true);
  useLayoutEffect(() => {
    if (first.current) first.current = false;
    else keepFocus();
  }, [selected, several]);
  const back = () => {
    const id = selected ?? several[0];
    useLoopEditor.getState().select(undefined);
    focusRow(id);
  };
  const asRole = pane === "role" && node?.kind === "agent" && role;
  return (
    <>
      <PanelBar
        label={
          asRole ? (
            "Edit role"
          ) : node || many ? (
            <Button size="xs" variant="ghost" ms="-9px" px="1.5" maxW="full" aria-label="Back to the flow" onClick={back}>
              <IconBack size={14} />
              <Text as="span" truncate>
                {shownName(graph)}
              </Text>
            </Button>
          ) : (
            "Flow"
          )
        }
      />
      <Box flex="1" minH="0" overflowY="auto" pb="4" data-flow-panel="" onContextMenu={(e) => !(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) && openMenu(e, () => (node ? stepEntries(node.id) : paneEntries()), node?.label)}>
        {asRole ? (
          <>
            <Text px="4" pt="3" fontWeight="medium">
              {role.create ? `New project role from ${node.agent}` : `Edit ${role.name}`}
            </Text>
            <EntryEditor
              form={role}
              disabled={false}
              onSaved={(name) => role.create && useLoopEditor.getState().patchStep(node.id, { agent: name })}
              setForm={(f) => {
                if (f) return setRole(f);
                setRole(undefined);
                useLoopEditor.getState().setPane("step");
                requestAnimationFrame(() => editButton.current?.querySelector("button")?.focus());
              }}
            />
          </>
        ) : many ? (
          <Several graph={graph} ids={several} roles={info.roles} />
        ) : node ? (
          <StepForm key={node.id} graph={graph} node={node} problems={problems.filter((p) => p.node === node.id)} editButton={editButton} onEdit={setRole} roles={info.roles} />
        ) : (
          <>
            <DrawnInfo draft={draft} changes={changes} />
            <FlowForm graph={graph} draft={draft} />
            <Box px="4">
              <PanelHeading aside={stepsOf(graph)}>Steps</PanelHeading>
            </Box>
            <StepList graph={graph} problems={info.problems} roles={info.roles} changes={changes} />
          </>
        )}
      </Box>
    </>
  );
}

const kindWords = (graph: LoopGraph, n: LoopNode): string => (n.kind === "event" ? (flowStarts(graph).some((s) => s.id === n.id) || graph.start === n.id ? "Starts the flow" : "The flow waits for it") : { agent: "Agent step", script: "Check", human: "Checkpoint", end: "End", parallel: "Parallel group", contracts: "Check, built in", action: "Done by the app" }[n.kind]);

/** One step or group: its name, its settings, where it leads and what leads to it. */
function StepForm({ graph, node, problems, editButton, onEdit, roles }: { graph: LoopGraph; node: LoopNode; problems: LoopProblem[]; editButton: React.RefObject<HTMLSpanElement | null>; onEdit: (f: FormState) => void; roles: Record<string, string> }) {
  const ed = useLoopEditor.getState();
  const patch = (p: Partial<LoopNode>) => ed.patchStep(node.id, p);
  const group = groupOf(graph, node.id);
  const isGroup = node.kind === "parallel";
  const canStart = !group && ["agent", "script", "action"].includes(node.kind) && graph.start !== node.id && !graph.nodes.some((n) => n.id === graph.start && n.kind === "event");
  return (
    <Box as="form" role="form" aria-label={`${isGroup ? "Group" : "Step"} ${node.label}`} px="4" onSubmit={(e: React.FormEvent) => e.preventDefault()}>
      <Flex align="center" gap="2.5" pt="3.5" pb="2">
        <Flex className="pv-cut pv-cut--sm" align="center" justify="center" w={textPx(34)} h={textPx(34)} flexShrink={0} bg="bg.muted" color={node.kind === "human" ? "diff.changed.fg" : "fg"}>
          <StepIcon step={node} size={17} />
        </Flex>
        <Box flex="1" minW="0">
          {isFixed(node) ? (
            <Text px="1.5" fontSize="heading" fontWeight="semibold" truncate title={node.label}>
              {node.label}
            </Text>
          ) : (
            <LineInput data-loop-step-name="" aria-label="Name" px="1.5" h={textPx(24)} fontSize="heading" fontWeight="semibold" value={node.label} maxLength={60} onChange={(e) => patch({ label: e.target.value.replace(/[\r\n]/g, "") })} />
          )}
          <Flex px="1.5" fontSize="note" color="fg.subtle" gap="1" minW="0">
            <Text flexShrink={0}>{kindWords(graph, node)}</Text>
            {group && (
              <>
                in
                <Button size="2xs" variant="plain" h="auto" minW="0" px="0" fontSize="note" fontWeight="normal" color="accent.fg" onClick={() => ed.select(group.id)}>
                  <Text as="span" truncate>
                    {group.label}
                  </Text>
                </Button>
              </>
            )}
          </Flex>
        </Box>
        <ActionIconButton label={isGroup ? "Remove group" : "Remove step"} icon={<IconTrash />} size="xs" onClick={() => removeAndFocus([node.id])} />
      </Flex>
      {problems.length > 0 && (
        <Box role="group" aria-label="Problems" pb="1.5">
          {problems.map((p, i) => (
            <Flex key={i} gap="1.5" align="flex-start" fontSize="note" color={p.level === "error" ? "diff.removed.fg" : "diff.changed.fg"}>
              <Box pt="0.5" flexShrink={0}>
                <IconWarning size={12} />
              </Box>
              <Text>{p.message}</Text>
            </Flex>
          ))}
        </Box>
      )}
      {node.kind === "contracts" && <ContractsStep />}
      {isNotify(node) ? <NotifyStep node={node} graph={graph} /> : node.kind === "action" && <ActionStep kind={node.do} />}
      {node.kind === "event" && (node.every ? <ScheduleStep id={node.id} every={node.every} /> : node.files && isAboutRules(node.on) ? <ArchitectureStep id={node.id} on={node.on as FlowFileEventKind} files={node.files} /> : node.files && isFileKind(node.on) ? <FilesStep id={node.id} on={node.on} files={node.files} /> : <EventStep on={node.on} start={flowStarts(graph).some((n) => n.id === node.id)} />)}
      {node.kind === "agent" && <AgentFields node={node} graph={graph} editButton={editButton} onEdit={onEdit} />}
      {node.kind === "parallel" && <GroupFields node={node} graph={graph} roles={roles} />}
      {node.kind === "script" && <ScriptField node={node} />}
      {node.kind === "human" && <Instructions label="Asks you" placeholder="What should it ask?" value={node.instructions} onChange={(instructions) => patch({ instructions })} hint="Shown when the flow pauses. With no connection for changes, the ones you ask for go to the step that can make them." />}
      {node.kind !== "end" && !group && <GoesTo graph={graph} node={node} />}
      {canStart && (
        <Button size="xs" variant="outline" mt="4" onClick={() => ed.setStart(node.id)}>
          Start here
        </Button>
      )}
    </Box>
  );
}

function Instructions({ label, placeholder, value, onChange, hint }: { label: string; placeholder: string; value: string; onChange: (v: string) => void; hint?: string }) {
  const long = value.length > INSTRUCTIONS_MAX;
  return (
    <>
      {/* the count only once it matters */}
      <PanelHeading aside={value.length > INSTRUCTIONS_MAX * 0.8 ? `${value.length.toLocaleString("en-US")} / 8,000` : undefined}>{hint ? <Tooltip content={hint}><span>{label}</span></Tooltip> : label}</PanelHeading>
      <Textarea aria-label={label} aria-invalid={long || undefined} size="sm" rows={4} placeholder={placeholder} value={value} onChange={(e) => onChange(e.target.value)} />
    </>
  );
}

/** Several selected steps: which, what can be done with them together, and what their agent steps have in common. */
function Several({ graph, ids, roles }: { graph: LoopGraph; ids: readonly string[]; roles: Record<string, string> }) {
  const ed = useLoopEditor.getState();
  const lib = useLibrary((s) => s.lib);
  const can = groupCheck(graph, ids);
  const agents = agentsOf(graph, ids);
  const tops = new Set(ids.map((id) => groupOf(graph, id)?.id ?? id)).size;
  const same = <T,>(of: (n: AgentNode) => T): T | undefined => (agents.every((n) => of(n) === of(agents[0]!)) ? of(agents[0]!) : undefined);
  const role = agents.length ? same((n) => n.agent) : undefined;
  const access = agents.length ? same(accessOf) : undefined;
  // no agent has this name: it can't be one's (an empty one is the Default role)
  const MIXED = "!mixed";
  const mixed = { value: MIXED, label: "Mixed", disabled: true };
  return (
    <Box role="form" aria-label={`${ids.length} selected`}>
      <Flex align="center" justify="space-between" px="4" pt="3" pb="1">
        <Text fontSize="heading" fontWeight="semibold">
          {ids.length} selected
        </Text>
        <ActionIconButton label={`Remove ${ids.length} steps`} icon={<IconTrash />} size="xs" onClick={() => removeAndFocus(ids)} />
      </Flex>
      {ids.map((id) => graph.nodes.find((n) => n.id === id)).map((n) => n && <Row key={n.id} graph={graph} node={n} roles={roles} remove={`Take ${n.label} out of the selection`} onRemove={() => ed.toggle(n.id)} />)}
      <Flex direction="column" align="flex-start" gap="2" px="4" pt="3">
        <Button size="xs" variant="outline" disabled={!can.ok} onClick={() => ed.group(ids)}>
          <IconParallel size={13} /> {can.label}
        </Button>
        <Text fontSize="note" color="fg.muted" data-group-why="">
          {can.why}
        </Text>
        <Flex gap="2" wrap="wrap">
          <Button size="xs" variant="outline" disabled={tops < 2} onClick={() => ed.lineUp(ids, true)}>
            <IconLineUpRow size={13} /> In a row
          </Button>
          <Button size="xs" variant="outline" disabled={tops < 2} onClick={() => ed.lineUp(ids, false)}>
            <IconLineUpColumn size={13} /> In a column
          </Button>
        </Flex>
      </Flex>
      {agents.length > 1 && (
        <Box px="4">
          <PanelHeading>{agents.length === ids.length ? "For all of them" : `For the ${agents.length} agent steps`}</PanelHeading>
          <SettingLine label="Role">
            <Select variant="plain" fit label="Role of all" value={role ?? MIXED} onValueChange={(agent) => ed.patchAll(agents.map((n) => n.id), () => ({ agent }))} options={[...(role === undefined ? [mixed] : []), ...agentOptions(lib, role ?? "", (n) => `${n} (missing)`)]} />
          </SettingLine>
          <SettingLine label="Project files">
            <Select variant="plain" fit label="Project files of all" value={access ?? MIXED} onValueChange={(v) => ed.patchAll(agents.map((n) => n.id), (n) => accessPatch(n as AgentNode, v as Access))} options={[...(access === undefined ? [mixed] : access === "writes" ? [{ value: "writes", label: "Writes a file", disabled: true }] : []), { value: "edit", label: "Can edit" }, { value: "read", label: "Reads only" }]} />
          </SettingLine>
        </Box>
      )}
    </Box>
  );
}

/** A step on one line, to open or take out. */
function Row({ graph, node: n, roles, remove, onRemove }: { graph: LoopGraph; node: LoopNode; roles: Record<string, string>; remove: string; onRemove: () => void }) {
  return (
    <Flex align="center" h="var(--pv-row-h)" ps="4" pe="2.5" gap="1" _hover={{ bg: "bg.subtle" }} onContextMenu={(e) => openMenu(e, () => stepEntries(n.id), n.label)}>
      <Flex as="button" {...{ type: "button" }} data-menu="" data-branch-open={n.id} aria-label={`Open ${n.label}`} flex="1" minW="0" h="full" align="center" gap="2" cursor="pointer" textAlign="start" _focusVisible={{ outline: "1.5px solid var(--chakra-colors-selection-solid)" }} onClick={() => useLoopEditor.getState().select(n.id)}>
        <Box flexShrink={0} color={n.kind === "human" ? "diff.changed.fg" : "fg.muted"}>
          <StepIcon step={n} size={14} />
        </Box>
        <Text flex="1" minW="0" truncate>
          {n.label}
        </Text>
        <Text flexShrink={0} maxW="45%" truncate fontSize="note" color="fg.subtle">
          {n.kind === "parallel" ? `${branchesOf(graph, n.id).length} in parallel` : secondLine(n, undefined, n.kind === "agent" ? roles[n.agent] : undefined)}
        </Text>
      </Flex>
      <ActionIconButton label={remove} icon={<IconRemove />} size="2xs" onClick={onRemove} />
    </Flex>
  );
}

/** The contracts step has nothing to set: what it does, and where its contracts are. Its connections are the flow's own. */
function ContractsStep() {
  return (
    <Box data-loop-contracts="" color="fg.muted">
      <Text color="fg" fontWeight="medium">
        Do the project's contracts still hold?
      </Text>
      <Text mt="1">It checks the import rules, and runs the tests of the lines this flow may have changed, against the contracts from before the flow. A line that was broken already counts only when your task names it.</Text>
      <Text mt="1.5">The next step is told what broke. When the check can't run, the flow stops.</Text>
      <Text mt="1.5">There is nothing to set here: choose below what follows when they hold, and when one is broken.</Text>
    </Box>
  );
}

/** An event has nothing to set either: what it is, and what it does where it stands. */
function EventStep({ on, start }: { on: FlowEventKind; start: boolean }) {
  return (
    <Box data-loop-event={on} color="fg.muted">
      <Text color="fg" fontWeight="medium">
        {EVENTS[on].when}
      </Text>
      <Text mt="1">{EVENTS[on].about}</Text>
      <Text mt="1.5">{on === "manual" ? "What you write is the task the next step gets. Started with Run now, there is nothing to type and the flow's description is the task." : start ? "The flow starts here. Turn it on in the list of flows and it runs by itself each time this happens; what a flow does itself doesn't count." : "The flow waits here until it happens. If it already happened since the flow started, it goes right on."}</Text>
      <Text mt="1.5">There is nothing to set here.{on === "manual" ? "" : " The next step is told what happened."}</Text>
    </Box>
  );
}

const REPEATS: { value: FlowSchedule["every"]; label: string }[] = [
  { value: "hours", label: "Every few hours" },
  { value: "day", label: "Every day" },
  { value: "weekdays", label: "Weekdays" },
  { value: "week", label: "Every week" },
];
function withoutMissed(s: FlowSchedule): FlowSchedule {
  const rest = { ...s };
  delete rest.missed;
  return rest;
}
/** A schedule: when it repeats, and its next times. */
function ScheduleStep({ id, every: s }: { id: string; every: FlowSchedule }) {
  const [now] = useState(() => new Date());
  const missed = s.missed ? { missed: s.missed } : {};
  const at = s.every === "hours" ? "09:00" : s.at;
  const put = (every: FlowSchedule) => useLoopEditor.getState().patchStep(id, { every } as Partial<LoopNode>);
  const repeat = (v: FlowSchedule["every"]) => put(v === "hours" ? { every: v, hours: 1, ...missed } : v === "week" ? { every: v, day: 1, at, ...missed } : { every: v, at, ...missed });
  return (
    <Box data-loop-event="schedule">
      <Text pb="1" color="fg.muted">
        {EVENTS.schedule.about} Turn the flow on in Flows and it runs at these times, by this computer's clock.
      </Text>
      <SettingLine label="Repeats">
        <Select variant="plain" fit label="Repeats" value={s.every} onValueChange={(v) => repeat(v as FlowSchedule["every"])} options={REPEATS} />
      </SettingLine>
      {s.every === "hours" ? (
        <SettingLine label="Every">
          <Select variant="plain" fit label="Every" value={String(s.hours)} onValueChange={(v) => put({ ...s, hours: Number(v) as 1 })} options={SCHEDULE_HOURS.map((h) => ({ value: String(h), label: h === 1 ? "hour" : `${h} hours` }))} />
        </SettingLine>
      ) : (
        <>
          {s.every === "week" && (
            <SettingLine label="Day">
              <Select variant="plain" fit label="Day" value={String(s.day)} onValueChange={(v) => put({ ...s, day: Number(v) })} options={[1, 2, 3, 4, 5, 6, 0].map((d) => ({ value: String(d), label: DAYS[d]! }))} />
            </SettingLine>
          )}
          <SettingLine label="At">
            <LineInput type="time" aria-label="At" value={s.at} onChange={(e) => /^\d\d:\d\d$/.test(e.target.value) && put({ ...s, at: e.target.value })} />
          </SettingLine>
        </>
      )}
      <SettingLine label="If the app was closed" hint="What happens at a time that came while Pervidere was closed.">
        <Select variant="plain" fit label="If the app was closed" value={s.missed ?? "run"} onValueChange={(v) => put(v === "skip" ? { ...s, missed: "skip" } : withoutMissed(s))} options={[{ value: "run", label: "Run once when it opens" }, { value: "skip", label: "Skip that run" }]} />
      </SettingLine>
      <Box bg="bg.subtle" rounded="l2" px="3" py="2" mt="1.5" data-next-runs="">
        <Text fontWeight="medium">Next runs</Text>
        {nextRuns(s, now, 3).map((d) => (
          <Text key={d.getTime()} color="fg.muted">
            {capital(timeWords(d, now))}
          </Text>
        ))}
      </Box>
    </Box>
  );
}

/** An action: what the app does, and when it asks. */
function ActionStep({ kind }: { kind: FlowActionKind }) {
  const engine = useEngine();
  return (
    <Box data-loop-action={kind} color="fg.muted">
      <Text color="fg" fontWeight="medium">
        {ACTIONS[kind].label}
      </Text>
      <Text mt="1">{sayAs(ACTIONS[kind].about, engine)}</Text>
      <Text mt="1.5">There is nothing to set here: choose below what follows when it is done, and when it couldn't be or you said no. The next step is told which, and why.</Text>
    </Box>
  );
}

/** A notification: its words and its kind, and the card as it will show. */
function NotifyStep({ node, graph }: { node: Extract<LoopNode, { do: "notify" }>; graph: LoopGraph }) {
  const patch = (p: Partial<LoopNode>) => useLoopEditor.getState().patchStep(node.id, p);
  const before = graph.nodes.find((n) => n.id === graph.edges.find((e) => e.to === node.id)?.from);
  const text = fillNotice(node.text.trim(), { step: before?.label ?? shownName(graph), branch: "main" });
  return (
    <Box data-loop-action="notify">
      <PanelHeading aside={node.text.length > NOTIFY_MAX * 0.8 ? `${node.text.length} / ${NOTIFY_MAX}` : undefined}>
        <Tooltip content="{step} becomes the name of the step before this one, {branch} the checked-out branch. `Backticks` put a name in the code font.">
          <span>Message</span>
        </Tooltip>
      </PanelHeading>
      <Textarea aria-label="Message" size="sm" rows={2} maxLength={NOTIFY_MAX} placeholder="The review is done on {branch}" value={node.text} onChange={(e) => patch({ text: e.target.value.replace(/[\r\n\t]+/g, " ") })} />
      <Box mt="2">
        <SettingLine label="Kind" hint="The icon and its colour. Done and Information go by themselves after a few seconds, Warning and Failed stay until you close them.">
          <Select variant="plain" fit label="Kind" value={node.tone} onValueChange={(v) => patch({ tone: v as FlowTone })} options={FLOW_TONES.map((t) => ({ value: t, label: TONE_WORDS[t] }))} />
        </SettingLine>
      </Box>
      <Box mt="2" aria-label="How it looks" role="group">
        <NoticeCard kind={node.tone} title={shownName(graph)}>
          {text ? noticeWords(text) : "Your message"}
        </NoticeCard>
      </Box>
      <Text mt="2" color="fg.muted">
        {ACTIONS.notify.about}
      </Text>
    </Box>
  );
}

/** Nothing selected: the flow's own settings. */
function FlowForm({ graph, draft }: { graph: LoopGraph; draft: Draft }) {
  const ed = useLoopEditor.getState();
  const root = useLoopEditor((s) => s.open);
  // where it works is a choice of yours on this computer, not part of the file
  const id = root && flowId(root, draft.savedScope ?? draft.scope, graph.name);
  const place = useFlowRuns((s) => (id ? s.place[id] : undefined));
  const scope: LibraryScope = draft.scope ?? "project";
  const limits = [...new Set([10, 30, 60, 120, 240, graph.limit ?? LIMIT_DEFAULT])].sort((a, b) => a - b);
  return (
    <Box px="4" pt="3">
      <Box mx="-1.5" pb="1.5">
        <LineInput aria-label="Name" title={`ID: ${graph.name}`} px="1.5" fontSize="heading" fontWeight="semibold" value={graph.title ?? ""} placeholder={graph.name} onChange={(e) => ed.patchLoop({ title: typedTitle(e.target.value) || undefined })} />
        <LineInput aria-label="Description" title={graph.description} px="1.5" color="fg.muted" placeholder="Add a description" value={graph.description ?? ""} maxLength={200} onChange={(e) => ed.patchLoop({ description: e.target.value.replace(/[\r\n]/g, " ") || undefined })} />
      </Box>
      <SettingLine label="Rounds per step" hint="How many times one step may run in a run.">
        <Stepper label="Rounds per step" unit="rounds" max={LOOP_MAX} value={graph.max} onValueChange={(v) => v && ed.patchLoop({ max: v })} />
      </SettingLine>
      <SettingLine label="Stop a run after" hint="Of work in the Flows view: waiting for you or for something to happen doesn't count.">
        <Select variant="plain" fit label="Stop a run after" value={String(graph.limit ?? LIMIT_DEFAULT)} onValueChange={(v) => ed.patchLoop({ limit: Number(v) === LIMIT_DEFAULT ? undefined : Number(v) })} options={limits.map((m) => ({ value: String(m), label: m < 60 || m % 60 ? `${m} minutes` : m === 60 ? "1 hour" : `${m / 60} hours` }))} />
      </SettingLine>
      {id && (
        <SettingLine label="Works in" hint={PLACES.find((p) => p.value === place)?.text ?? "Asked when you run it in the Flows view, or turn it on."}>
          <Box minW="0" color={place ? undefined : "diff.changed.fg"}>
            <Select variant="plain" fit label="Works in" value={place ?? ""} onValueChange={(v) => setPlace(id, (v || undefined) as FlowPlace | undefined)} options={[{ value: "", label: "Asks you first" }, ...PLACES.map(({ value, label }) => ({ value, label }))]} />
          </Box>
        </SettingLine>
      )}
      <SettingLine label="Handoff folder" hint={`Steps write their files here, for example .handoff/${graph.name}. Empty: none.`}>
        <LineInput aria-label="Handoff folder" fontFamily="mono" textAlign="end" placeholder="None" value={graph.handoff ?? ""} onChange={(e) => ed.patchLoop({ handoff: e.target.value.trim() || undefined })} />
      </SettingLine>
      <SettingLine label="Saved in" hint={draft.saved !== undefined && (draft.savedScope ?? "project") !== scope ? "Save moves it there." : SCOPE_HINT[scope]}>
        <Select variant="plain" fit label="Saved in" value={scope} onValueChange={(v) => ed.setScope(v as LibraryScope)} options={SCOPE_OPTIONS} />
      </SettingLine>
    </Box>
  );
}

function AgentFields({ node, graph, editButton, onEdit }: { node: AgentNode; graph: LoopGraph; editButton: React.RefObject<HTMLSpanElement | null>; onEdit: (f: FormState) => void }) {
  const lib = useLibrary((s) => s.lib);
  const root = useLibrary((s) => s.root);
  const turn = useAgent((s) => s.running);
  const looping = useLoop((s) => s.running);
  const busy = turn || looping;
  const ai = useAiName();
  const def = lib?.agents.find((a) => a.name === node.agent && !a.invalid);
  const patch = (p: Partial<LoopNode>) => useLoopEditor.getState().patchStep(node.id, p);
  const reason = !node.agent ? "Default has no role file to edit" : !def ? `${ai} has no role of this name` : busy ? "An assistant is working: edit roles when it's done" : undefined;
  const reload = () => root && void useLibrary.getState().load(root, true);
  const access = accessOf(node);
  return (
    <>
      <SettingLine label="Role" hint={def?.model ? `Model: ${def.model} (set in the role)` : "Who does it: an agent with its own instructions."}>
        <Box minW="0" onPointerDownCapture={reload}>
          <Select variant="plain" fit label="Role" value={node.agent} onValueChange={(v) => patch({ agent: v })} options={agentOptions(lib, node.agent, (n) => `${n} (missing)`)} />
        </Box>
        <span ref={editButton} title={reason} data-reason={reason ?? ""}>
          <ActionIconButton
            label="Edit role"
            icon={<IconEdit />}
            size="2xs"
            disabled={!!reason}
            onClick={() => {
              if (!def) return;
              onEdit(formOf(def, def.source === "builtin"));
              useLoopEditor.getState().setPane("role");
            }}
          />
        </span>
      </SettingLine>
      <SettingLine label="Skill" hint="A way of working the step starts with. The instructions say what to use it on.">
        <Box minW="0" onPointerDownCapture={reload}>
          <Select variant="plain" fit label="Skill" value={node.skill ?? ""} onValueChange={(v) => patch({ skill: v || undefined })} options={skillOptions(lib, node.skill ?? "")} />
        </Box>
      </SettingLine>
      <SettingLine label="Project files" hint={node.group ? ACCESS_HINT[access] : access === "read" ? "It reads and searches, and can't change or write a file." : "It works in the project like you do."}>
        <Select variant="plain" fit label="Project files" value={access} onValueChange={(v) => patch(accessPatch(node, v as Access))} options={node.group ? [{ value: "read", label: "Reads only" }, { value: "writes", label: "Writes a file" }, { value: "edit", label: "Edits its own copy" }] : [{ value: "edit", label: "Can edit" }, { value: "read", label: "Reads only" }]} />
      </SettingLine>
      {node.tree && (
        <Text fontSize="note" color="fg.subtle" pb="1">
          The copy has no installed dependencies. Files git ignores (build output, .env changes) aren't merged.
        </Text>
      )}
      {/* shown while a step still writes a file, even with no handoff folder: it can always be cleared (N7) */}
      {(node.writes !== undefined || (graph.handoff && access !== "read")) && (
        <SettingLine label="Writes file" hint={graph.handoff ? `In ${graph.handoff}. {round} becomes the round.` : "Needs a handoff folder (set it on the flow), or clear it."}>
          <LineInput aria-label="Writes file" fontFamily="mono" textAlign="end" placeholder={node.group ? `review-${node.label}.md` : "spec-v{round}.md"} value={node.writes ?? ""} onChange={(e) => patch({ writes: e.target.value.trim() || undefined })} />
        </SettingLine>
      )}
      <SettingLine label="Each round" hint="Fresh is a new session every round, with no memory of earlier rounds.">
        <Select variant="plain" fit label="Each round" value={node.fresh ? "fresh" : "keep"} onValueChange={(v) => patch({ fresh: v === "fresh" || undefined })} options={[{ value: "keep", label: "Remembers the last" }, { value: "fresh", label: "Starts fresh" }]} />
      </SettingLine>
      {/* only a step whose connections depend on it is asked for a verdict (S2, D7) */}
      {(asksVerdict(graph, node.id) || node.verdict) && <Verdict node={node} />}
      <Instructions label="Instructions" placeholder="What this step should do" value={node.instructions} onChange={(instructions) => patch({ instructions })} />
    </>
  );
}
const ACCESS_HINT: Record<Access, string> = {
  read: "It reads and searches, and runs no commands.",
  writes: "Only its own file, in the handoff folder. Commands can still run: they aren't confined.",
  edit: "Its own copy of the project, on its own branch. When every step in this group has finished, its changes are merged into the project. Commands and MCP tools aren't confined.",
};

/** The two words a reply ends with. Both empty: DONE and CHANGES; one empty is a problem until it's filled in. */
function Verdict({ node }: { node: AgentNode }) {
  const [pass, setPass] = useState(node.verdict?.pass ?? "");
  const [fail, setFail] = useState(node.verdict?.fail ?? "");
  const words = (p: string, f: string) => {
    setPass(p);
    setFail(f);
    useLoopEditor.getState().patchStep(node.id, { verdict: p || f ? { pass: p, fail: f } : undefined });
  };
  const field = { size: "2xs", w: textPx(92), px: "1.5", fontFamily: "mono" } as const;
  return (
    <SettingLine label="Verdict" hint="The reply ends with VERDICT: and one of these words. Both empty: DONE or CHANGES.">
      <Input {...field} aria-label="Passes on" placeholder="DONE" value={pass} onChange={(e) => words(e.target.value.toUpperCase(), fail)} />
      <Input {...field} aria-label="Fails on" placeholder="CHANGES" value={fail} onChange={(e) => words(pass, e.target.value.toUpperCase())} />
    </SettingLine>
  );
}

/** A parallel group (D6): when it passes (only one that decides), and its steps. */
function GroupFields({ node, graph, roles }: { node: Extract<LoopNode, { kind: "parallel" }>; graph: LoopGraph; roles: Record<string, string> }) {
  const ed = useLoopEditor.getState();
  const branches = branchesOf(graph, node.id);
  const full = branches.length >= GROUP_MAX;
  const add = () => {
    const id = ed.addBranch(node.id);
    if (id) requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-branch-open="${CSS.escape(id)}"]`)?.focus());
  };
  return (
    <>
      {asksVerdict(graph, node.id) && (
        <SettingLine label="Passes when" hint="A step that gives no verdict counts as asking for changes.">
          <Flex h="var(--pv-row-h)">
            <SegmentedControl
              look="line"
              label="Passes when"
              value={node.join}
              options={[
                { value: "all", label: "All approve" },
                { value: "any", label: "Any approves" },
              ]}
              onValueChange={(v) => ed.patchStep(node.id, { join: v as "all" | "any" })}
            />
          </Flex>
        </SettingLine>
      )}
      <Box role="group" aria-label="Steps in this group">
        <PanelHeading aside={`${branches.length} of ${GROUP_MAX}`}>
          <Tooltip content={branches.some((b) => b.tree) ? "They start together. Steps that edit work in their own copy; when all have finished, their changes are merged into the project in this order." : "They start together, in the same folder. None can edit project files: each reads only, or writes only its own file."}>
            <span>Runs in parallel</span>
          </Tooltip>
        </PanelHeading>
        <Box mx="-4">
          {branches.map((b) => (
            <Row key={b.id} graph={graph} node={b} roles={roles} remove={`Remove ${b.label}`} onRemove={() => ed.removeStep(b.id)} />
          ))}
        </Box>
        <Flex gap="1" ms="-2" pt="1">
          <Tooltip content={full ? "At most 4 steps run in parallel." : "Add a step that only reads"}>
            <span>
              <Button size="xs" variant="ghost" color="fg.muted" px="2" disabled={full} onClick={add}>
                <IconPlus size={13} /> Add step
              </Button>
            </span>
          </Tooltip>
          <Tooltip content="The steps run one after another">
            <Button size="xs" variant="ghost" color="fg.muted" px="2" disabled={!branches.length} onClick={() => ed.ungroup(node.id)}>
              <IconUngroup size={13} /> Ungroup
            </Button>
          </Tooltip>
        </Flex>
      </Box>
    </>
  );
}

function ScriptField({ node }: { node: Extract<LoopNode, { kind: "script" }> }) {
  const scripts = Object.keys(useScripts((s) => s.info?.scripts) ?? {});
  const options = [...(node.script && !scripts.includes(node.script) ? [{ value: node.script, label: `${node.script} (missing)` }] : []), ...scripts.map((s) => ({ value: s, label: s }))];
  return (
    <SettingLine label="Script" hint="From package.json. It passes when it ends with no error.">
      <Select variant="plain" fit label="Script" placeholder="Pick a script" value={node.script} onValueChange={(v) => useLoopEditor.getState().patchStep(node.id, { script: v })} options={options} />
    </SettingLine>
  );
}

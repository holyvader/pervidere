import { ActionIconButton, Box, Button, Flex, FormField, Input, PanelBar, SegmentedControl, Select, SwitchField, Text, Textarea, textPx, Tooltip } from "@pervidere/design-system";
import { IconEdit, IconForward, IconParallel, IconPlus, IconRelations, IconRemove, IconWarning } from "@pervidere/design-system/icons";
import { type FlowActionKind, type FlowEventKind, type FlowFileEventKind, type FlowSchedule, flowStarts, type LoopGraph, type LoopNode, type LoopWhen } from "@pervidere/schema";
import { useRef, useState } from "react";
import { useAgent, useAiName, useEngine } from "../../lib/agent.ts";
import { sayAs } from "../../lib/assistants.ts";
import { typedTitle } from "../../lib/shownName.ts";
import { agentOptions, type FormState, formOf, skillOptions, useLibrary } from "../../lib/agentLibrary.ts";
import { useLoop } from "../../lib/agentLoop.ts";
import { ACTIONS } from "../../lib/flowActionWords.ts";
import { EVENTS } from "../../lib/flowEvents.ts";
import { isAboutRules, isFileKind } from "../../lib/flowFiles.ts";
import { flowId, type FlowPlace, LIMIT_DEFAULT, setPlace, useFlowRuns } from "../../lib/flowRuns.ts";
import { capital, DAYS, nextRuns, SCHEDULE_HOURS, timeWords } from "../../lib/flowSchedule.ts";
import { PLACES } from "../../lib/flowRunView.ts";
import { reverseProblem, useLoopEditor, whensOf } from "../../lib/loopEditor.ts";
import { branchesOf, GROUP_MAX, INSTRUCTIONS_MAX, isFixed, type LoopProblem, LOOP_MAX, whenWords } from "../../lib/loopGraph.ts";
import { useScripts } from "../../lib/scripts.ts";
import { EntryEditor } from "../agent/EntryEditor.tsx";
import { ArchitectureStep } from "./ArchitectureStep.tsx";
import { FilesStep } from "./FilesStep.tsx";
import { removeStepAndFocus } from "./removeStep.ts";

/*
 * The side pane's lower part: the loop's own form (nothing selected), a step's form (role picker with
 * Edit role, extra instructions, verdict words, the file it writes, its connections), or the Edit
 * role pane (the Library's own form in place of the inspector, A9).
 */

const LIMITS = [{ value: "", label: "No limit" }, ...Array.from({ length: LOOP_MAX }, (_, i) => ({ value: String(i + 1), label: String(i + 1) }))];
const ROUNDS = Array.from({ length: LOOP_MAX }, (_, i) => ({ value: String(i + 1), label: String(i + 1) }));
const Label = ({ children }: { children: string }) => (
  <Text textStyle="panelLabel" color="fg.muted" mt="1">
    {children}
  </Text>
);

export function StepInspector({ graph, problems }: { graph: LoopGraph; problems: LoopProblem[] }) {
  const selected = useLoopEditor((s) => s.selected);
  const pane = useLoopEditor((s) => s.pane);
  const node = graph.nodes.find((n) => n.id === selected);
  const editButton = useRef<HTMLSpanElement>(null);
  const [role, setRole] = useState<FormState>();
  if (pane === "role" && node?.kind === "agent" && role)
    return (
      <>
        <PanelBar label="Edit role" />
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
    );
  if (!node) return <LoopForm graph={graph} />;
  const ed = useLoopEditor.getState();
  const patch = (p: Partial<LoopNode>) => ed.patchStep(node.id, p);
  const own = problems.filter((p) => p.node === node.id);
  const group = node.kind === "agent" && node.group ? graph.nodes.find((n) => n.id === node.group && n.kind === "parallel") : undefined;
  const isGroup = node.kind === "parallel";
  return (
    <>
      <PanelBar label={isGroup ? "Group" : "Step"} />
      <Flex as="form" role="form" aria-label={`${isGroup ? "Group" : "Step"} ${node.label}`} direction="column" gap="2" p="3" onSubmit={(e) => e.preventDefault()}>
        {group && (
          <Flex gap="1" align="center" fontSize="note" color="fg.muted">
            <IconParallel size={12} />
            <Text>Runs in parallel in</Text>
            <Button size="xs" variant="ghost" px="1" fontFamily="mono" onClick={() => ed.select(group.id)}>
              {group.label}
            </Button>
          </Flex>
        )}
        {node.kind === "contracts" && <ContractsStep />}
        {node.kind === "action" && <ActionStep kind={node.do} />}
        {node.kind === "event" && (node.every ? <ScheduleStep id={node.id} every={node.every} /> : node.files && isAboutRules(node.on) ? <ArchitectureStep id={node.id} on={node.on as FlowFileEventKind} files={node.files} /> : node.files && isFileKind(node.on) ? <FilesStep id={node.id} on={node.on} files={node.files} /> : <EventStep on={node.on} start={flowStarts(graph).some((n) => n.id === node.id)} />)}
        {!isFixed(node) && <FormField label="Name">
          <Input data-loop-step-name="" size="sm" value={node.label} maxLength={60} onChange={(e) => patch({ label: e.target.value.replace(/[\r\n]/g, "") })} />
        </FormField>}
        {node.kind === "agent" && <AgentFields node={node} graph={graph} editButton={editButton} onEdit={setRole} group={group} />}
        {node.kind === "parallel" && <GroupFields node={node} graph={graph} />}
        {node.kind === "script" && <ScriptField node={node} />}
        {node.kind === "human" && (
          <FormField label="What to ask" hint="Shown on the card when the flow pauses. With no connection for changes, the ones you ask for go to the step that can make them.">
            <Textarea size="sm" rows={4} value={node.instructions} onChange={(e) => patch({ instructions: e.target.value })} />
          </FormField>
        )}
        {node.kind !== "end" && !group && <Connections graph={graph} node={node} />}
        <Flex gap="2" mt="1">
          {!group && !isGroup && node.kind !== "contracts" && (
            <Button size="xs" variant="outline" disabled={node.kind === "end" || node.kind === "human" || graph.start === node.id} onClick={() => ed.setStart(node.id)}>
              Start here
            </Button>
          )}
          <Button size="xs" variant="outline" color="diff.removed.fg" onClick={() => removeStepAndFocus(node.id)}>
            {isGroup ? "Remove group" : "Remove step"}
          </Button>
        </Flex>
        {own.length > 0 && (
          <Box role="group" aria-label="Problems">
            <Label>Problems</Label>
            {own.map((p, i) => (
              <Flex key={i} gap="1.5" align="flex-start" fontSize="note">
                <Box pt="0.5" color={p.level === "error" ? "diff.removed.fg" : "diff.changed.fg"}>
                  <IconWarning size={12} />
                </Box>
                <Text>{p.message}</Text>
              </Flex>
            ))}
          </Box>
        )}
      </Flex>
    </>
  );
}

/** The contracts step has nothing to set: what it does, and where its contracts are. Its connections are the flow's own. */
function ContractsStep() {
  return (
    <Box data-loop-contracts="" fontSize="body" lineHeight={textPx(19)} color="fg.muted">
      <Text color="fg" fontWeight="medium">
        Do the project's contracts still hold?
      </Text>
      <Text mt="1">It checks the import rules, and runs the tests of the lines this flow may have changed, against the contracts from before the flow. A line that was broken already counts only when your task names it.</Text>
      <Text mt="1.5">The next step is told what broke. When the check can't run, the flow stops.</Text>
      <Text mt="1.5">There is nothing to set here. Choose what follows with its connections: "if held" and "if broken".</Text>
    </Box>
  );
}

/** An event has nothing to set either: what it is, and what it does where it stands. */
function EventStep({ on, start }: { on: FlowEventKind; start: boolean }) {
  return (
    <Box data-loop-event={on} fontSize="body" lineHeight={textPx(19)} color="fg.muted">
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
    <Flex direction="column" gap="2.5" data-loop-event="schedule">
      <Text fontSize="body" lineHeight={textPx(19)} color="fg.muted">
        {EVENTS.schedule.about} Turn the flow on in Flows and it runs at these times, by this computer's clock.
      </Text>
      <FormField label="Repeats">
        <Select size="sm" label="Repeats" value={s.every} onValueChange={(v) => repeat(v as FlowSchedule["every"])} options={REPEATS} />
      </FormField>
      {s.every === "hours" ? (
        <FormField label="Every">
          <Select size="sm" label="Every" value={String(s.hours)} onValueChange={(v) => put({ ...s, hours: Number(v) as 1 })} options={SCHEDULE_HOURS.map((h) => ({ value: String(h), label: h === 1 ? "hour" : `${h} hours` }))} />
        </FormField>
      ) : (
        <Flex gap="2">
          {s.every === "week" && (
            <Box flex="1">
              <FormField label="Day">
                <Select size="sm" label="Day" value={String(s.day)} onValueChange={(v) => put({ ...s, day: Number(v) })} options={[1, 2, 3, 4, 5, 6, 0].map((d) => ({ value: String(d), label: DAYS[d]! }))} />
              </FormField>
            </Box>
          )}
          <Box flex="1">
            <FormField label="At">
              <Input size="sm" type="time" aria-label="At" value={s.at} onChange={(e) => /^\d\d:\d\d$/.test(e.target.value) && put({ ...s, at: e.target.value })} />
            </FormField>
          </Box>
        </Flex>
      )}
      <Box bg="bg.subtle" rounded="l2" px="3" py="2" fontSize="body" lineHeight={textPx(20)} data-next-runs="">
        <Text fontWeight="medium">Next runs</Text>
        {nextRuns(s, now, 3).map((d) => (
          <Text key={d.getTime()} color="fg.muted">
            {capital(timeWords(d, now))}
          </Text>
        ))}
      </Box>
      <FormField label="If Pervidere was closed then">
        <Select size="sm" label="If Pervidere was closed then" value={s.missed ?? "run"} onValueChange={(v) => put(v === "skip" ? { ...s, missed: "skip" } : withoutMissed(s))} options={[{ value: "run", label: "Run once when it opens" }, { value: "skip", label: "Skip that run" }]} />
      </FormField>
    </Flex>
  );
}

/** An action: what the app does, and when it asks. */
function ActionStep({ kind }: { kind: FlowActionKind }) {
  const engine = useEngine();
  return (
    <Box data-loop-action={kind} fontSize="body" lineHeight={textPx(19)} color="fg.muted">
      <Text color="fg" fontWeight="medium">
        {ACTIONS[kind].label}
      </Text>
      <Text mt="1">{sayAs(ACTIONS[kind].about, engine)}</Text>
      <Text mt="1.5">There is nothing to set here. Choose what follows with its connections: "if done", and "if not" for when it couldn't or you said no. The next step is told which, and why.</Text>
    </Box>
  );
}

/** Where it works outside the chat: a choice of yours on this computer, not part of the file. */
function PlaceField({ graph }: { graph: LoopGraph }) {
  const root = useLoopEditor((s) => s.open);
  const scope = useLoopEditor((s) => (s.current ? s.drafts[s.current]?.savedScope ?? s.drafts[s.current]?.scope : undefined));
  const id = root && flowId(root, scope, graph.name);
  const place = useFlowRuns((s) => (id ? s.place[id] : undefined));
  if (!id) return null;
  return (
    <FormField label="Works in" hint={PLACES.find((p) => p.value === place)?.text ?? "Asked when you run it in the Flows view, or turn it on."}>
      <Select size="sm" label="Works in" value={place ?? ""} onValueChange={(v) => setPlace(id, (v || undefined) as FlowPlace | undefined)} options={[{ value: "", label: "Not chosen yet" }, ...PLACES.map(({ value, label }) => ({ value, label }))]} />
    </FormField>
  );
}

/** Nothing selected: the loop's own fields. */
function LoopForm({ graph }: { graph: LoopGraph }) {
  const ed = useLoopEditor.getState();
  return (
    <>
      <PanelBar label="Flow" />
      <Flex direction="column" gap="2" p="3">
        <FormField label="Name" hint={`ID: ${graph.name}`}>
          <Input size="sm" value={graph.title ?? ""} placeholder={graph.name} onChange={(e) => ed.patchLoop({ title: typedTitle(e.target.value) || undefined })} />
        </FormField>
        <FormField label="Description">
          <Input size="sm" value={graph.description ?? ""} maxLength={200} onChange={(e) => ed.patchLoop({ description: e.target.value.replace(/[\r\n]/g, " ") || undefined })} />
        </FormField>
        <FormField label="Rounds per step" hint="How many times one step may run in a run.">
          <Select size="sm" label="Rounds per step" value={String(graph.max)} onValueChange={(v) => ed.patchLoop({ max: Number(v) })} options={ROUNDS} />
        </FormField>
        <PlaceField graph={graph} />
        <FormField label="Stop a run after" hint="Of work in the Flows view: waiting for you or for something to happen doesn't count.">
          <Select size="sm" label="Stop a run after" value={String(graph.limit ?? LIMIT_DEFAULT)} onValueChange={(v) => ed.patchLoop({ limit: Number(v) === LIMIT_DEFAULT ? undefined : Number(v) })} options={[...new Set([10, 30, 60, 120, 240, graph.limit ?? LIMIT_DEFAULT])].sort((a, b) => a - b).map((m) => ({ value: String(m), label: m < 60 ? `${m} minutes` : m % 60 ? `${m} minutes` : m === 60 ? "1 hour" : `${m / 60} hours` }))} />
        </FormField>
        <FormField label="Handoff folder" hint="Steps write their files here. Empty: none.">
          <Input size="sm" fontFamily="mono" placeholder={`.handoff/${graph.name}`} value={graph.handoff ?? ""} onChange={(e) => ed.patchLoop({ handoff: e.target.value.trim() || undefined })} />
        </FormField>
      </Flex>
    </>
  );
}

function AgentFields({ node, graph, editButton, onEdit, group }: { node: Extract<LoopNode, { kind: "agent" }>; graph: LoopGraph; editButton: React.RefObject<HTMLSpanElement | null>; onEdit: (f: FormState) => void; group?: LoopNode }) {
  // a group decides only with a pass / fail connection; else its steps give no verdict (D7)
  const decides = !group || graph.edges.some((e) => e.from === group.id && e.when !== "always");
  const lib = useLibrary((s) => s.lib);
  const root = useLibrary((s) => s.root);
  const turn = useAgent((s) => s.running);
  const looping = useLoop((s) => s.running);
  const busy = turn || looping;
  const ai = useAiName();
  const def = lib?.agents.find((a) => a.name === node.agent && !a.invalid);
  const patch = (p: Partial<LoopNode>) => useLoopEditor.getState().patchStep(node.id, p);
  const reason = !node.agent ? "Default has no role file to edit" : !def ? `${ai} has no role of this name` : busy ? "An assistant is working: edit roles when it's done" : undefined;
  const [pass, setPass] = useState(node.verdict?.pass ?? "");
  const [fail, setFail] = useState(node.verdict?.fail ?? "");
  const [was, setWas] = useState(node.id);
  if (was !== node.id) {
    setWas(node.id);
    setPass(node.verdict?.pass ?? "");
    setFail(node.verdict?.fail ?? "");
  }
  const words = (p: string, f: string) => {
    setPass(p);
    setFail(f);
    // both filled: the step's words; both empty: the default; one empty: a problem until fixed
    patch({ verdict: p || f ? { pass: p, fail: f } : undefined });
  };
  const reload = () => root && void useLibrary.getState().load(root, true);
  return (
    <>
      <FormField label="Role" hint={def?.model ? `Model: ${def.model} (set in the role)` : undefined}>
        <Flex gap="1" align="center" onPointerDownCapture={reload}>
          <Box flex="1">
            <Select size="sm" label="Role" value={node.agent} onValueChange={(v) => patch({ agent: v })} options={agentOptions(lib, node.agent, (n) => `${n} (missing)`)} />
          </Box>
          <span ref={editButton} title={reason} data-reason={reason ?? ""}>
            <ActionIconButton
              label="Edit role"
              icon={<IconEdit />}
              size="xs"
              disabled={!!reason}
              onClick={() => {
                if (!def) return;
                onEdit(formOf(def, def.source === "builtin"));
                useLoopEditor.getState().setPane("role");
              }}
            />
          </span>
        </Flex>
      </FormField>
      <FormField label="Skill" hint={node.skill ? "The step starts with it; the instructions below say what to use it on." : "A way of working the step starts with."}>
        <Box onPointerDownCapture={reload}>
          <Select size="sm" label="Skill" value={node.skill ?? ""} onValueChange={(v) => patch({ skill: v || undefined })} options={skillOptions(lib, node.skill ?? "")} />
        </Box>
      </FormField>
      <FormField label="Extra instructions for this step" hint={`${node.instructions.length.toLocaleString("en-US")} / 8,000`} error={node.instructions.length > INSTRUCTIONS_MAX ? "Instructions: up to 8,000 characters." : undefined}>
        <Textarea size="sm" rows={6} fontFamily="mono" fontSize="note" value={node.instructions} onChange={(e) => patch({ instructions: e.target.value })} />
      </FormField>
      {decides ? (
        <FormField label="Verdict words" hint="The reply ends with VERDICT: <word>. Both empty: DONE / CHANGES.">
          <Flex gap="2">
            <Input size="sm" aria-label="Passes on" placeholder="DONE" value={pass} onChange={(e) => words(e.target.value.toUpperCase(), fail)} />
            <Input size="sm" aria-label="Fails on" placeholder="CHANGES" value={fail} onChange={(e) => words(pass, e.target.value.toUpperCase())} />
          </Flex>
        </FormField>
      ) : (
        <Text textStyle="caption" color="fg.muted">
          The group waits for all its steps; no verdict is asked.
        </Text>
      )}
      {group ? (
        <BranchFiles node={node} graph={graph} />
      ) : (
        <>
      {/* shown while a step still writes a file, even with no handoff folder: it can always be cleared (N7) */}
      {(graph.handoff || node.writes !== undefined) && (
        <FormField label="Writes file" hint={graph.handoff ? `In ${graph.handoff}. {round} becomes the round.` : "Needs a handoff folder (set it on the flow), or clear it."}>
          <Input size="sm" fontFamily="mono" placeholder="spec-v{round}.md" value={node.writes ?? ""} onChange={(e) => patch({ writes: e.target.value.trim() || undefined })} />
        </FormField>
      )}
      <SwitchField label="Can't edit files" hint="Runs read only (Ask mode). It can't write a file." checked={!!node.readOnly} onCheckedChange={(on) => patch({ readOnly: on || undefined })} />
        </>
      )}
      <SwitchField label="Start fresh each round" hint="A new session every round, no memory of earlier rounds." checked={!!node.fresh} onCheckedChange={(on) => patch({ fresh: on || undefined })} />
    </>
  );
}

/** A branch's project files (D7, writers D2): read only, writes exactly one file in the handoff folder, or edits its own copy. */
function BranchFiles({ node, graph }: { node: Extract<LoopNode, { kind: "agent" }>; graph: LoopGraph }) {
  const patch = (p: Partial<LoopNode>) => useLoopEditor.getState().patchStep(node.id, p);
  const value = node.tree ? "copy" : node.writes !== undefined || !node.readOnly ? "writes" : "read";
  const hint =
    value === "copy"
      ? "Works in its own copy of the project. When every step in this group has finished, its changes are merged into the project. Commands and MCP tools aren't confined."
      : value === "writes"
        ? `Only this file, in ${graph.handoff ?? "the handoff folder"}. {round} becomes the round. Commands can still run: they aren't confined.`
        : "Ask mode: reads and searches, runs no commands.";
  return (
    <>
      <FormField label="Project files" hint={hint}>
        <SegmentedControl
          label="Project files"
          value={value}
          options={[
            { value: "read", label: "Read only" },
            { value: "writes", label: "Writes a file" },
            { value: "copy", label: "Edits its own copy", tooltip: "A git worktree on its own branch (pervidere/par-…), made from your project as it is when the group starts, uncommitted files included." },
          ]}
          onValueChange={(v) =>
            patch(v === "read" ? { readOnly: true, writes: undefined, tree: undefined } : v === "writes" ? { readOnly: undefined, tree: undefined, writes: node.writes ?? `review-${node.id}.md` } : { readOnly: undefined, tree: true })
          }
        />
      </FormField>
      {value === "copy" && (
        <Text textStyle="caption" color="fg.muted" mt="-1">
          The copy has no installed dependencies. Files git ignores (build output, .env changes) aren't merged.
        </Text>
      )}
      {value !== "read" && (
        <FormField label={value === "copy" ? "Writes file (optional)" : "Writes file"}>
          <Input size="sm" fontFamily="mono" placeholder={value === "copy" ? `dev-${node.label}.md` : `review-${node.label}.md`} value={node.writes ?? ""} onChange={(e) => patch({ writes: e.target.value.trim() || undefined })} />
        </FormField>
      )}
    </>
  );
}

/** A parallel group (D6): how it decides, its steps (up to 4), and the caption. */
function GroupFields({ node, graph }: { node: Extract<LoopNode, { kind: "parallel" }>; graph: LoopGraph }) {
  const ed = useLoopEditor.getState();
  const branches = branchesOf(graph, node.id);
  const decides = graph.edges.some((e) => e.from === node.id && e.when !== "always");
  const full = branches.length >= GROUP_MAX;
  const add = () => {
    const id = ed.addBranch(node.id);
    if (id) requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-branch-open="${CSS.escape(id)}"] button`)?.focus());
  };
  return (
    <>
      <FormField
        label="Decides"
        hint={decides ? "All approve: every step must approve. Any approves: one is enough. A step that gives no verdict counts as asking for changes." : 'Add an "approves" or "asks for changes" connection to make the group decide.'}
      >
        <SegmentedControl
          label="Decides"
          value={node.join}
          options={[
            { value: "all", label: "All approve", disabled: !decides },
            { value: "any", label: "Any approves", disabled: !decides },
          ]}
          onValueChange={(v) => ed.patchStep(node.id, { join: v as "all" | "any" })}
        />
      </FormField>
      <Box role="group" aria-label="Steps in this group">
        <Flex justify="space-between" align="baseline">
          <Label>Steps in this group</Label>
          <Text textStyle="caption" color="fg.muted">{`${branches.length} of ${GROUP_MAX}`}</Text>
        </Flex>
        {branches.map((b) => (
          <Flex key={b.id} gap="1" align="center" mt="1" cursor="pointer" onClick={() => ed.select(b.id)}>
            <Box flex="1" minW="0">
              <Text fontFamily="mono" fontSize="note" truncate>
                {b.label}
              </Text>
              <Text textStyle="caption" color="fg.muted" truncate>
                {`${b.agent || "Default"} · ${b.tree ? `edits its copy${b.writes ? ` · writes ${b.writes}` : ""}` : b.writes !== undefined ? `writes ${b.writes}` : "read only"}`}
              </Text>
            </Box>
            <span data-branch-open={b.id}>
              <ActionIconButton label={`Open ${b.label}`} icon={<IconForward />} size="2xs" onClick={() => ed.select(b.id)} />
            </span>
            <span onClick={(e) => e.stopPropagation()}>
              <ActionIconButton label={`Remove ${b.label}`} icon={<IconRemove />} size="2xs" onClick={() => ed.removeStep(b.id)} />
            </span>
          </Flex>
        ))}
        <Tooltip content={full ? "At most 4 steps run in parallel." : "Add a read-only step to this group"}>
          <span>
            <Button size="xs" variant="ghost" mt="1" disabled={full} onClick={add}>
              <IconPlus size={12} /> Add step
            </Button>
          </span>
        </Tooltip>
      </Box>
      <Text textStyle="caption" color="fg.muted">
        {branches.some((b) => b.tree)
          ? "These steps start together. Steps that edit work in their own copy; when all have finished, their changes are merged into the project in this order."
          : "These steps start together, in the same folder. None can edit project files: each is read only or writes only its own file."}
      </Text>
    </>
  );
}

function ScriptField({ node }: { node: Extract<LoopNode, { kind: "script" }> }) {
  const scripts = Object.keys(useScripts((s) => s.info?.scripts) ?? {});
  const options = [...(node.script && !scripts.includes(node.script) ? [{ value: node.script, label: `${node.script} (missing)` }] : []), ...scripts.map((s) => ({ value: s, label: s }))];
  return (
    <FormField label="Script">
      <Select size="sm" label="Script" placeholder="Pick a script" value={node.script} onValueChange={(v) => useLoopEditor.getState().patchStep(node.id, { script: v })} options={options} />
    </FormField>
  );
}

/** Connections from this step (A10): the keyboard way to connect, turn around and limit them. */
function Connections({ graph, node }: { graph: LoopGraph; node: LoopNode }) {
  const ed = useLoopEditor.getState();
  const out = graph.edges.filter((e) => e.from === node.id);
  const targets = graph.nodes.filter((n) => n.id !== node.id && !out.some((e) => e.to === n.id));
  const whens = whensOf(node);
  const free = whens.filter((w) => !out.some((e) => e.when === w));
  const [to, setTo] = useState("");
  const [when, setWhen] = useState<LoopWhen | "">("");
  const pickTo = to && targets.some((n) => n.id === to) ? to : (targets[0]?.id ?? "");
  const pickWhen = when && free.includes(when) ? when : (free[0] ?? "always");
  const label = (id: string) => graph.nodes.find((n) => n.id === id)?.label ?? id;
  return (
    <Box role="group" aria-label={`Connections from this ${node.kind === "parallel" ? "group" : "step"}`}>
      <Label>{`Connections from this ${node.kind === "parallel" ? "group" : "step"}`}</Label>
      {out.map((e) => {
        const why = reverseProblem(graph, e.id);
        return (
          <Flex key={e.id} gap="1" align="center" mt="1" fontSize="note">
            <Text fontFamily="mono" flex="1" truncate title={label(e.to)}>
              → {label(e.to)}
            </Text>
            <Select size="xs" width="92px" label={`When to ${label(e.to)}`} value={e.when} onValueChange={(v) => ed.setWhen(e.id, v as LoopWhen)} options={[...new Set([...whens, e.when])].map((w) => ({ value: w, label: whenWords(node.kind, w) + (w !== e.when && out.some((x) => x.when === w) ? " (used)" : ""), disabled: w !== e.when && out.some((x) => x.when === w) }))} />
            <Select size="xs" width="84px" label={`Limit to ${label(e.to)}`} value={e.max ? String(e.max) : ""} onValueChange={(v) => ed.setLimit(e.id, v ? Number(v) : undefined)} options={LIMITS} />
            <span title={why}>
              <ActionIconButton label={`Reverse: ${label(e.to)} → ${label(e.from)}`} icon={<IconRelations />} size="2xs" disabled={!!why} onClick={() => ed.reverse(e.id)} />
            </span>
            <ActionIconButton label={`Remove connection to ${label(e.to)}`} icon={<IconRemove />} size="2xs" onClick={() => ed.removeConnection(e.id)} />
          </Flex>
        );
      })}
      {targets.length > 0 && free.length > 0 && (
        <Flex gap="1" align="center" mt="1.5">
          <Select size="xs" label="To" value={pickTo} onValueChange={setTo} options={targets.map((n) => ({ value: n.id, label: n.label }))} />
          <Select size="xs" width="120px" label="When" value={pickWhen} onValueChange={(v) => setWhen(v as LoopWhen)} options={free.map((w) => ({ value: w, label: whenWords(node.kind, w) }))} />
          <Button size="xs" variant="outline" onClick={() => pickTo && ed.connect(node.id, pickTo, pickWhen)}>
            Add
          </Button>
        </Flex>
      )}
    </Box>
  );
}

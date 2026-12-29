import type { AgentEngine } from "@pervidere/schema";
import { ActionIconButton, Box, Flex, Popover, Select, type SelectOption, Text, textPx } from "@pervidere/design-system";
import { IconInProgress, IconMore, IconRepeat } from "@pervidere/design-system/icons";
import { useEffect, useState } from "react";
import { type AgentItem, aiName, MODEL_CHOICES, pickAssistant, useAgent, useEngine } from "../../lib/agent.ts";
import { loadModels, nameOf, setEngineModel, useAssistants } from "../../lib/assistants.ts";
import { agentOptions, useLibrary } from "../../lib/agentLibrary.ts";
import { outsideText, useLoop } from "../../lib/agentLoop.ts";
import { checkTitle } from "../../lib/contractsTurn.ts";
import { useExplorer } from "../../store.ts";

/*
 * The composer's row under the message box: Mode (in AgentPanel), the Agent picker, Effort (EffortPicker.tsx),
 * the flows (FlowsMenu.tsx), the usage (UsageButton.tsx) and "…" (Model); the loop's dividers in the conversation; the hidden live region that says how things ended.
 */

const MODEL_OPTIONS: SelectOption[] = [{ value: "", label: "Default" }, ...MODEL_CHOICES.map((m) => ({ value: m, label: m[0]!.toUpperCase() + m.slice(1) }))];

/** A loop's step as a divider: centred text between rules, coloured by how it went. `live`: the step running now (D15). */
export function LoopDivider({ item, live }: { item: Extract<AgentItem, { kind: "loop" }>; live?: boolean }) {
  const color = live ? "fg" : item.phase === "passed" ? "diff.added.fg" : item.phase === "failed" ? "diff.removed.fg" : item.phase === "wait" ? "diff.changed.fg" : item.phase === "max" || item.phase === "stopped" ? "fg.muted" : "fg.subtle";
  const ended = item.phase === "passed" || item.phase === "max" || item.phase === "stopped";
  const text = (
    item.close ? `${item.step} · ${item.detail ?? ""}` : ended ? (item.detail ?? "Flow ended") : item.step ? `${item.step} · round ${item.iteration}/${item.max}${item.detail ? ` · ${item.detail}` : ""}` : `Iteration ${item.iteration}/${item.max}${item.detail ? ` · ${item.detail}` : " · working"}`
  ).replace(/`/g, "");
  const line = (
    <Flex align="center" gap="2" color={color} fontSize={textPx(11.5)} role="separator" aria-label={text} aria-current={live ? "step" : undefined} data-loop={item.phase} {...(item.close ? { "data-close": "" } : {})}>
      <Box flex="1" borderTopWidth="1px" borderColor="border.muted" />
      {live ? <IconInProgress size={12} /> : <IconRepeat size={12} />}
      <Text as="span" textAlign="center">
        {text}
      </Text>
      <Box flex="1" borderTopWidth="1px" borderColor="border.muted" />
    </Flex>
  );
  if (!item.outside?.length) return line;
  // A8 / D14: repeated under a group's closing divider
  return (
    <Box>
      {line}
      <Text textAlign="center" color="diff.changed.fg" fontSize={textPx(11.5)} mt="1">
        {outsideText(item.outside)}
      </Text>
    </Box>
  );
}

/** Who the next message goes to, once more than one assistant is on. */
export function AssistantPicker({ disabled }: { disabled: boolean }) {
  return <AssistantSelect value={useEngine()} onChange={pickAssistant} disabled={disabled} />;
}

/** Which assistant does it, wherever something asks one: not there while only one is on. */
export function AssistantSelect({ value, onChange, disabled, boxed }: { value: AgentEngine | undefined; onChange: (e: AgentEngine) => void; disabled?: boolean; /** With a box around it, in a form. */ boxed?: boolean }) {
  const on = useAssistants((s) => s.on);
  if (on.length < 2 || !value) return null;
  return (
    <Box flexShrink={0}>
      <Select size={boxed ? "sm" : "xs"} variant={boxed ? undefined : "plain"} label="Assistant" fit={!boxed} value={value} onValueChange={(v) => onChange(v as AgentEngine)} options={on.map((e) => ({ value: e, label: nameOf(e) }))} disabled={disabled} />
    </Box>
  );
}

/** The composer's Agent picker: Default, then built-in, project and user agents (read again when it's opened). */
export function AgentPicker({ disabled }: { disabled: boolean }) {
  const root = useExplorer((s) => s.snapshot?.rootDir);
  const lib = useLibrary((s) => s.lib);
  const name = useAgent((s) => s.agentName);
  useEffect(() => {
    if (root) void useLibrary.getState().load(root);
  }, [root]);
  // an agent picked before that's gone now: still shown, so the select says what will be sent
  const options = agentOptions(lib, name).map((o) => (o.value ? o : { ...o, label: "Default agent" }));
  const reload = () => root && void useLibrary.getState().load(root, true);
  return (
    <Box className="pv-mrow__agent" onPointerDownCapture={reload} onFocusCapture={reload}>
      <Select size="xs" variant="plain" label="Agent" fit value={name} onValueChange={(v) => useAgent.getState().setAgentName(v)} options={options} disabled={disabled} />
    </Box>
  );
}

/** Model ("…" at the composer row's end). */
export function MoreOptions({ disabled }: { disabled: boolean }) {
  const [open, setOpen] = useState(false);
  const claudeModel = useAgent((s) => s.modelChoice);
  const engine = useEngine() ?? "claude";
  const isClaude = engine === "claude";
  const own = useAssistants((s) => s.model[engine]) ?? "";
  const offered = useAssistants((s) => s.models[engine]);
  useEffect(() => {
    if (open) void loadModels(engine);
  }, [open, engine]);
  const model = isClaude ? claudeModel : own;
  // Codex and Gemini say themselves what they have (a model picked before that's gone now is still shown: it's what will be sent)
  const options: SelectOption[] = isClaude ? MODEL_OPTIONS : [{ value: "", label: `${nameOf(engine)}'s default` }, ...(offered?.list ?? []).map((m) => ({ value: m.id, label: m.label })), ...(own && !offered?.list?.some((m) => m.id === own) ? [{ value: own, label: own }] : [])];
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      label="Model"
      placement="top-end"
      width="240px"
      trigger={
        <Box display="inline-flex">
          <ActionIconButton label="More options" icon={<IconMore />} size="xs" color="fg.subtle" aria-pressed={open} disabled={disabled} />
        </Box>
      }
    >
      <Flex direction="column" gap="3" p="3" fontSize={textPx(12)}>
        <Box>
          <Text mb="1" color="fg.muted" fontWeight="medium">
            Model
          </Text>
          <Select size="xs" label="Model" value={model} onValueChange={(v) => (isClaude ? useAgent.getState().setModelChoice(v) : setEngineModel(engine, v))} options={options} />
          {offered?.loading && (
            <Text mt="1.5" color="fg.subtle" role="status">
              Asking {nameOf(engine)} for its models…
            </Text>
          )}
          {offered?.error && (
            <Text mt="1.5" color="diff.removed.fg" role="alert">
              {offered.error}
            </Text>
          )}
        </Box>
      </Flex>
    </Popover>
  );
}

/** Outcomes, said once for screen readers (the pill isn't live). */
export function Announcer() {
  const waitingCheckpoint = useLoop((s) => !!s.checkpoint);
  const text = useAgent((s) => {
    if (waitingCheckpoint && s.items.some((it) => it.kind === "checkpoint" && it.state === "waiting")) return "The flow needs your decision.";
    const last = s.items.at(-1);
    if (s.running) {
      if (s.items.some((it) => it.kind === "permission" && it.state === "waiting" && it.questions)) return `${aiName()} waits for your answer.`;
      if (s.items.some((it) => it.kind === "permission" && it.state === "waiting") || Object.values(s.lanes ?? {}).some((l) => l.items.some((it) => it.kind === "permission" && it.state === "waiting"))) return `${aiName()} needs your permission.`;
      // a parallel group: its start once, its end by its closing divider (D18)
      return last?.kind === "parallel" ? `"${last.step}" started: ${last.lanes.length} steps in parallel.` : "";
    }
    if (!last) return "";
    if (last.kind === "loop" && last.close) return `${last.step} · ${last.detail ?? ""}.`;
    if (last.kind === "loop") return last.phase === "passed" ? `Flow ${(last.detail ?? "passed").toLowerCase()}.` : last.phase === "stopped" || last.phase === "max" ? `${last.detail ?? "Flow stopped"}.` : "";
    if (last.kind === "contracts") return `${checkTitle(last)}.`;
    if (last.kind === "end") return last.plan ? "Plan ready." : last.ok ? `Done.${s.changed.length ? ` ${aiName()} changed ${s.changed.length} ${s.changed.length === 1 ? "file" : "files"}.` : ""}` : "";
    return "";
  });
  return (
    <Box role="status" aria-live="polite" position="absolute" width="1px" height="1px" overflow="hidden" css={{ clip: "rect(0 0 0 0)", whiteSpace: "nowrap" }}>
      {text}
    </Box>
  );
}

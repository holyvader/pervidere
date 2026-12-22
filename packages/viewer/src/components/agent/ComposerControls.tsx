import { ActionIconButton, Box, Button, Flex, Input, Popover, Select, type SelectOption, SwitchField, Text, textPx } from "@pervidere/design-system";
import { IconInProgress, IconMore, IconRepeat } from "@pervidere/design-system/icons";
import { useEffect, useMemo, useState } from "react";
import { type AgentItem, MODEL_CHOICES, useAgent } from "../../lib/agent.ts";
import { agentOptions, useLibrary } from "../../lib/agentLibrary.ts";
import { DEFAULT_MAX, type LoopConfig, type LoopUntil, MAX_ITERATIONS, outsideText, saveScenario, savedScenarios, useLoop } from "../../lib/agentLoop.ts";
import { useScripts } from "../../lib/scripts.ts";
import { useExplorer } from "../../store.ts";

/*
 * The composer's row under the message box: Mode (in AgentPanel), the Agent picker, "Repeat until…" (Loop)
 * and "…" (Model); the loop's dividers in the conversation; the hidden live region that says how things ended.
 */

const MODEL_OPTIONS: SelectOption[] = [{ value: "", label: "Default" }, ...MODEL_CHOICES.map((m) => ({ value: m, label: m[0]!.toUpperCase() + m.slice(1) }))];
const BUILT_IN_SCENARIOS = { script: "Fix until a script passes", review: "Implement → review → fix" };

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
    <Box onPointerDownCapture={reload} onFocusCapture={reload}>
      <Select size="xs" variant="plain" label="Agent" width="136px" value={name} onValueChange={(v) => useAgent.getState().setAgentName(v)} options={options} disabled={disabled} />
    </Box>
  );
}

/** "Repeat until…" (the loop icon before "…"): arms a loop for the next Send. Tinted while armed. */
export function LoopOptions({ disabled }: { disabled: boolean }) {
  const [open, setOpen] = useState(false);
  const armed = useLoop((s) => s.armed);
  const root = useExplorer((s) => s.snapshot?.rootDir);
  const scripts = useScripts((s) => s.info?.scripts);
  const lib = useLibrary((s) => s.lib);
  const [naming, setNaming] = useState<string>();
  const [saved, setSaved] = useState(0);
  const scriptNames = Object.keys(scripts ?? {});
  const defaultScript = scriptNames.includes("typecheck") ? "typecheck" : scriptNames.includes("test") ? "test" : scriptNames[0];
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `saved` re-reads the setting
  const scenarios = useMemo(() => savedScenarios(root), [root, saved]);
  const arm = (c: LoopConfig | undefined) => useLoop.getState().arm(c);
  const loop = armed;
  const untilValue = loop ? (loop.until.kind === "script" ? `script:${loop.until.script}` : `agent:${loop.until.agent}`) : "";
  const untilOptions: SelectOption[] = [
    ...scriptNames.map((n) => ({ value: `script:${n}`, label: n, group: "Scripts" })),
    ...(lib?.agents ?? []).filter((a) => !a.invalid).map((a) => ({ value: `agent:${a.name}`, label: a.name, group: "Reviewers" })),
  ];
  if (!untilOptions.some((o) => o.value === "agent:reviewer")) untilOptions.push({ value: "agent:reviewer", label: "reviewer", group: "Reviewers" });
  if (loop && !untilOptions.some((o) => o.value === untilValue)) untilOptions.push({ value: untilValue, label: untilValue.replace(/^\w+:/, "") });
  const scenarioValue = !loop ? "" : (scenarios.find((sc) => sc.max === loop.max && JSON.stringify(sc.until) === JSON.stringify(loop.until))?.name ?? (loop.until.kind === "script" ? "script" : "review"));
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      label="Repeat until"
      placement="top-end"
      width="300px"
      trigger={
        <Box display="inline-flex" ml="auto">
          <ActionIconButton label={loop ? `Repeat until… (on: ${untilValue.replace(/^\w+:/, "")}, max ${loop.max})` : "Repeat until…"} icon={<IconRepeat />} size="xs" color={loop ? "fg" : "fg.subtle"} bg={loop ? "bg.muted" : undefined} aria-pressed={!!loop} disabled={disabled} />
        </Box>
      }
    >
      <Flex direction="column" gap="3" p="3" fontSize={textPx(12)}>
        <SwitchField
          label="Repeat until a check passes"
          ariaLabel="Repeat"
          size="xs"
          px="0"
          checked={!!loop}
          onCheckedChange={(on) => arm(on ? (defaultScript ? { until: { kind: "script", script: defaultScript }, max: DEFAULT_MAX } : { until: { kind: "review", agent: "reviewer" }, max: DEFAULT_MAX }) : undefined)}
        />
        <Button size="2xs" variant="ghost" color="fg.muted" alignSelf="flex-start" onClick={() => (setOpen(false), useAgent.getState().showLibrary(true, "loops"))}>
          <IconRepeat size={11} /> Edit flows…
        </Button>
        {loop && (
          <>
            <Box>
              <Text mb="1" color="fg.muted">
                Scenario
              </Text>
              <Select
                size="xs"
                label="Scenario"
                value={scenarioValue}
                onValueChange={(v) => {
                  const sc = scenarios.find((x) => x.name === v);
                  if (sc) arm({ until: sc.until, max: sc.max });
                  else if (v === "script") arm({ until: { kind: "script", script: defaultScript ?? "test" }, max: loop.max });
                  else arm({ until: { kind: "review", agent: "reviewer" }, max: loop.max });
                }}
                options={[{ value: "script", label: BUILT_IN_SCENARIOS.script }, { value: "review", label: BUILT_IN_SCENARIOS.review }, ...scenarios.map((sc) => ({ value: sc.name, label: sc.name, group: "Saved" }))]}
              />
            </Box>
            <Box>
              <Text mb="1" color="fg.muted">
                Until
              </Text>
              <Select
                size="xs"
                label="Until"
                value={untilValue}
                onValueChange={(v) => {
                  const until: LoopUntil = v.startsWith("script:") ? { kind: "script", script: v.slice(7) } : { kind: "review", agent: v.slice(6) };
                  arm({ ...loop, until });
                }}
                options={untilOptions}
              />
            </Box>
            <Box>
              <Text mb="1" color="fg.muted">
                Max iterations
              </Text>
              <Select size="xs" label="Max iterations" value={String(loop.max)} onValueChange={(v) => arm({ ...loop, max: Number(v) })} options={Array.from({ length: MAX_ITERATIONS }, (_, i) => ({ value: String(i + 1), label: String(i + 1) }))} />
            </Box>
            {naming === undefined ? (
              <Button size="2xs" variant="ghost" alignSelf="flex-start" onClick={() => setNaming("")}>
                Save as scenario…
              </Button>
            ) : (
              <Flex
                as="form"
                gap="2"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!root || !naming.trim()) return;
                  saveScenario(root, { name: naming.trim(), ...loop });
                  setNaming(undefined);
                  setSaved((n) => n + 1);
                }}
              >
                <Input size="xs" aria-label="Scenario name" placeholder="Name" value={naming} onChange={(e) => setNaming(e.target.value)} autoFocus />
                <Button size="xs" type="submit" disabled={!naming.trim()}>
                  Save
                </Button>
              </Flex>
            )}
          </>
        )}
      </Flex>
    </Popover>
  );
}

/** Model ("…" at the composer row's end). */
export function MoreOptions({ disabled }: { disabled: boolean }) {
  const [open, setOpen] = useState(false);
  const model = useAgent((s) => s.modelChoice);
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
          <Select size="xs" label="Model" value={model} onValueChange={(v) => useAgent.getState().setModelChoice(v)} options={MODEL_OPTIONS} />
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
      if (s.items.some((it) => it.kind === "permission" && it.state === "waiting") || Object.values(s.lanes ?? {}).some((l) => l.items.some((it) => it.kind === "permission" && it.state === "waiting"))) return "Claude needs your permission.";
      // a parallel group: its start once, its end by its closing divider (D18)
      return last?.kind === "parallel" ? `"${last.step}" started: ${last.lanes.length} steps in parallel.` : "";
    }
    if (!last) return "";
    if (last.kind === "loop" && last.close) return `${last.step} · ${last.detail ?? ""}.`;
    if (last.kind === "loop") return last.phase === "passed" ? `Flow ${(last.detail ?? "passed").toLowerCase()}.` : last.phase === "stopped" || last.phase === "max" ? `${last.detail ?? "Flow stopped"}.` : "";
    if (last.kind === "end") return last.plan ? "Plan ready." : last.ok ? `Done.${s.changed.length ? ` Claude changed ${s.changed.length} ${s.changed.length === 1 ? "file" : "files"}.` : ""}` : "";
    return "";
  });
  return (
    <Box role="status" aria-live="polite" position="absolute" width="1px" height="1px" overflow="hidden" css={{ clip: "rect(0 0 0 0)", whiteSpace: "nowrap" }}>
      {text}
    </Box>
  );
}

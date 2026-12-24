import { Alert, Box, Button, Flex, Modal, PanelBar, SegmentedControl, Text, textPx, ToolGroup, Tooltip } from "@pervidere/design-system";
import { IconAgent, IconArrowDown, IconCheckpoint, IconContracts, IconEnd, IconForward, IconLayout, IconParallel, IconPlay, IconPlus, IconScripts } from "@pervidere/design-system/icons";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import type { LibraryScope } from "@pervidere/schema";
import { SCOPE_HINT, SCOPE_OPTIONS, scopeFolder, useLibrary } from "../../lib/agentLibrary.ts";
import { armLoop, usableAgents, useBusyForRoles, useLoop } from "../../lib/agentLoop.ts";
import { type AddKind, isUnsaved, useLoopEditor } from "../../lib/loopEditor.ts";
import { useLoopFiles } from "../../lib/loopFiles.ts";
import { useContracts } from "../../lib/contracts.ts";
import { branchesOf, stepsOf, validateLoop } from "../../lib/loopGraph.ts";
import { createRoles, missingRoles } from "../../lib/loopTemplates.ts";
import { useScripts } from "../../lib/scripts.ts";
import { plural } from "../../lib/text.ts";
import { ErrorBoundary } from "../errors/ErrorBoundary.tsx";
import { RECOVERY } from "../errors/recovery.ts";
import { LoopCanvas } from "./LoopCanvas.tsx";
import { StepInspector } from "./StepInspector.tsx";
import { removeStepAndFocus } from "./removeStep.ts";
import { StepList } from "./StepList.tsx";
import "./loops.css";

/*
 * The loop editor (A1): a full-window dialog, mounted once in App.tsx, open while `useLoopEditor.open`
 * names a project. Toolbar, the canvas, and a 320px side pane (the step list, then the inspector).
 * Closing keeps the draft (A2). Nothing here reads the main store's view state.
 */

const ADD: { kind: AddKind; label: string; tip: string; icon: ReactNode }[] = [
  { kind: "agent", label: "Step", tip: "Add an agent step", icon: <IconAgent size={13} /> },
  { kind: "script", label: "Check", tip: "Add a check (a package.json script)", icon: <IconScripts size={13} /> },
  { kind: "contracts", label: "Contracts", tip: "Add a contracts step: do the project's contracts still hold?", icon: <IconContracts size={13} /> },
  { kind: "human", label: "Checkpoint", tip: "Add a checkpoint: the flow waits for you", icon: <IconCheckpoint size={13} /> },
  { kind: "end", label: "End", tip: "Add an end step", icon: <IconEnd size={13} /> },
  { kind: "parallel", label: "Parallel group", tip: "Add a parallel group: 2 to 4 agents that run at once", icon: <IconParallel size={13} /> },
];
const mac = typeof navigator !== "undefined" && /Mac/.test(navigator.platform);
const typing = (t: EventTarget | null) => t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));

export function LoopEditorDialog() {
  const root = useLoopEditor((s) => s.open);
  const draft = useLoopEditor((s) => (s.current ? s.drafts[s.current] : undefined));
  const saving = useLoopEditor((s) => s.saving);
  const notice = useLoopEditor((s) => s.notice);
  const selected = useLoopEditor((s) => s.selected);
  const roleErrors = useLoopEditor((s) => s.roleErrors);
  const confirmRemove = useLoopEditor((s) => s.confirmRemove);
  const running = useLoop((s) => s.running);
  const busy = useBusyForRoles();
  const lib = useLibrary((s) => s.lib);
  const scripts = useScripts((s) => s.info?.scripts);
  const [confirm, setConfirm] = useState(false);
  useEffect(() => {
    if (!root) return;
    void useLibrary.getState().load(root, true);
    void useScripts.getState().load(root);
    void useLoopFiles.getState().load(root);
  }, [root]);
  const graph = draft?.graph;
  const agents = useMemo(() => (lib?.agents ?? []).filter((a) => !a.invalid), [lib]);
  // undefined: not read yet
  const contracts = useContracts((c) => (c.info ? c.info.folders.length > 0 : undefined));
  const problems = useMemo(() => (graph ? validateLoop(graph, { agents: lib ? agents.map((a) => a.name) : undefined, scripts: scripts ? Object.keys(scripts) : undefined, contracts }) : []), [graph, lib, agents, scripts, contracts]);
  const info = useMemo(() => {
    const first = new Map<string, string>();
    for (const p of problems) if (p.level === "error" && p.node && !first.has(p.node)) first.set(p.node, p.message);
    const missing = new Set(problems.filter((p) => p.node && /^(Missing role|Script ")/.test(p.message)).map((p) => p.node!));
    return { problems: first, missing, models: Object.fromEntries(agents.flatMap((a) => (a.model ? [[a.name, a.model]] : []))) };
  }, [problems, agents]);
  if (!root || !graph) return null;
  const ed = useLoopEditor.getState();
  const unsaved = isUnsaved(draft);
  const scope: LibraryScope = draft.scope ?? "project";
  const moving = draft.saved !== undefined && (draft.savedScope ?? "project") !== scope;
  const missing = lib ? missingRoles(graph, usableAgents()) : [];
  const flash = (text: string) => {
    ed.setNotice(text);
    setTimeout(() => useLoopEditor.getState().notice === text && useLoopEditor.getState().setNotice(undefined), 2000);
  };
  // one save at a time (S5); a saved loop whose file is gone is written again as new
  const save = async () => {
    const said = await useLoopEditor.getState().saveDraft((g, create, to, from) => useLoopFiles.getState().save(g, create, to, from));
    if (said?.startsWith("Saved")) flash(said);
    else if (said) ed.setNotice(said);
  };
  const createMissing = async () => {
    setConfirm(false);
    const failed = await createRoles(missing, { scope, save: (f) => useLibrary.getState().save(f), reload: async () => (await useLibrary.getState().load(root, true), usableAgents()) });
    useLoopEditor.setState({ roleErrors: failed.length ? failed : undefined });
  };
  const status = notice ?? (running ? "Running in the Claude panel: changes apply to the next run." : "");
  return (
    <Modal
      open
      onOpenChange={(o) => !o && ed.close()}
      size="cover"
      flush
      height="calc(100dvh - 80px)"
      title={
        <>
          Flow: {graph.name}
          {unsaved && (
            <Text as="span" color="fg.muted" fontWeight="normal">
              {" "}
              · unsaved
            </Text>
          )}
        </>
      }
      description={`${plural(stepsOf(graph), "step")} · up to ${plural(graph.max, "round")} per step${graph.handoff ? ` · files in ${graph.handoff}` : ""}`}
    >
      <Flex
        direction="column"
        flex="1"
        minW="0"
        onKeyDown={(e) => {
          // The keys the editor handles are its own: they never reach the main diagram's handler
          // (useCanvasKeys, on window) behind the dialog. Other keys (Esc) go on as usual.
          if (e.key === "s" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            e.stopPropagation();
            void save();
          } else if ((e.key === "Delete" || e.key === "Backspace") && !typing(e.target)) {
            e.preventDefault();
            e.stopPropagation();
            if (selected) removeStepAndFocus(selected);
          }
        }}
      >
        <Flex align="center" gap="2" h="40px" px="3" flexShrink={0} bg="panel.bg" borderBottomWidth="1px" borderColor="border.muted" fontSize={textPx(12)}>
          <ToolGroup>
            {ADD.map((a) => (
              <Tooltip key={a.kind} content={a.tip}>
                <Button size="xs" variant="ghost" aria-label={a.tip} onClick={() => ed.addStep(a.kind) && requestAnimationFrame(() => document.querySelector<HTMLInputElement>("[data-loop-step-name]")?.focus())}>
                  <IconPlus size={11} />
                  {a.icon} {a.label}
                </Button>
              </Tooltip>
            ))}
          </ToolGroup>
          <Box w="1px" h="20px" bg="border" />
          <Tooltip content="Lay the steps out along the connections">
            <Button size="xs" variant="ghost" onClick={() => ed.arrange()}>
              <IconLayout size={13} /> Arrange
            </Button>
          </Tooltip>
          <SegmentedControl
            label="Layout"
            value={graph.layout}
            onValueChange={(v) => ed.setLayout(v as "LR" | "TB")}
            options={[
              { value: "LR", label: "Left to right", icon: <IconForward size={12} /> },
              { value: "TB", label: "Top to bottom", icon: <IconArrowDown size={12} /> },
            ]}
          />
          <Text flex="1" textAlign="right" color={/^(Couldn't|Can't|A flow)/.test(status) ? "diff.removed.fg" : "fg.muted"} role="status" truncate>
            {status}
          </Text>
          <Tooltip content={moving ? `Save moves it from ${scopeFolder(draft.savedScope)}/loops to ${scopeFolder(scope)}/loops` : SCOPE_HINT[scope]}>
            <span>
              <SegmentedControl label="Save in" value={scope} onValueChange={(v) => ed.setScope(v as LibraryScope)} options={SCOPE_OPTIONS} />
            </span>
          </Tooltip>
          {missing.length > 0 && (
            <Tooltip content={busy ? "Claude is working: create roles when it's done" : undefined}>
              <Button size="xs" variant="outline" color="diff.changed.fg" disabled={busy} onClick={() => setConfirm(true)}>
                Create missing roles ({missing.length})
              </Button>
            </Tooltip>
          )}
          <Tooltip content={mac ? "Save (⌘S)" : "Save (Ctrl+S)"}>
            <Button size="xs" variant="outline" disabled={!unsaved || saving} onClick={() => void save()}>
              Save
            </Button>
          </Tooltip>
          <Button size="xs" colorPalette="accent" onClick={() => void armLoop(root, graph)}>
            <IconPlay size={12} /> Run
          </Button>
        </Flex>
        {confirm && (
          <Box px="3" pt="2">
            <Alert status="info">
              <Flex align="center" gap="2">
                <Text flex="1">Create these roles in {scopeFolder(scope)}/agents: {missing.join(", ")}. A role that already exists is kept as it is.</Text>
                <Button size="xs" variant="outline" onClick={() => setConfirm(false)}>
                  Cancel
                </Button>
                <Button size="xs" colorPalette="accent" disabled={busy} onClick={() => void createMissing()}>
                  Create
                </Button>
              </Flex>
            </Alert>
          </Box>
        )}
        {confirmRemove && graph.nodes.some((n) => n.id === confirmRemove) && (
          <Box px="3" pt="2" data-confirm-remove="">
            <Alert status="warning">
              <Flex align="center" gap="2">
                <Text flex="1">
                  Remove "{graph.nodes.find((n) => n.id === confirmRemove)?.label}" and its {branchesOf(graph, confirmRemove).length} steps? Their instructions are lost.
                </Text>
                <Button size="xs" variant="outline" onClick={() => useLoopEditor.setState({ confirmRemove: undefined })}>
                  Cancel
                </Button>
                <Button size="xs" variant="outline" color="diff.removed.fg" onClick={() => removeStepAndFocus(confirmRemove, true)}>
                  Remove
                </Button>
              </Flex>
            </Alert>
          </Box>
        )}
        {roleErrors && (
          <Box px="3" pt="2">
            <Alert status="error" title="Some roles weren't created:">
              {roleErrors.map((r) => (
                <Text key={r.name}>
                  {r.name}: {r.message}
                </Text>
              ))}
            </Alert>
          </Box>
        )}
        <ErrorBoundary area="Flow editor" kind="panel" recovery={RECOVERY.loops}>
          <Flex flex="1" minH="0">
            <LoopCanvas graph={graph} info={info} />
            <Flex direction="column" w="320px" flexShrink={0} bg="panel.bg" borderLeftWidth="1px" borderColor="border" minH="0">
              <PanelBar label="Steps">
                <Text fontSize={textPx(11)} color="fg.muted">
                  {stepsOf(graph)}
                </Text>
              </PanelBar>
              <StepList graph={graph} problems={info.problems} />
              <Box flex="1" minH="0" overflowY="auto" borderTopWidth="1px" borderColor="border.muted">
                <StepInspector graph={graph} problems={problems} />
              </Box>
            </Flex>
          </Flex>
        </ErrorBoundary>
      </Flex>
    </Modal>
  );
}

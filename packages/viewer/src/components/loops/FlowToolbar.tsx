import { ActionIconButton, Box, Button, Flex, SplitButton, Tooltip } from "@pervidere/design-system";
import { IconAgent, IconCheckpoint, IconChevronDown, IconCommit, IconEnd, IconEvent, IconLayout, IconParallel, IconPlay, IconRedo, IconScripts, IconUndo } from "@pervidere/design-system/icons";
import type { MenuEntry } from "@pervidere/design-system";
import type { ReactNode } from "react";
import { useLoopEditor } from "../../lib/loopEditor.ts";
import { openMenuBelow } from "../../lib/menuHost.ts";
import { actionEntries, addAndName, arrangeEntries, checkEntries, checkpointEntries, LOOP_KEYS, runEntries, startEntries } from "./loopMenu.tsx";

/*
 * The flow editor's toolbar: the steps to add, one press each or a short menu, then undo and arrange;
 * Save and Run at the end. One row at any width: when it is narrow the steps' names go (loops.css).
 */

/** A tool with a name, and an arrow when it opens a menu. */
function Tool({ icon, name, tip, menu, onClick }: { icon: ReactNode; name: string; tip: string; menu?: () => MenuEntry[]; onClick?: () => void }) {
  return (
    <Tooltip content={tip}>
      <Button size="xs" variant="ghost" px="2" gap="1.5" aria-label={tip} {...(menu ? { "aria-haspopup": "menu" as const } : {})} onClick={(e) => (menu ? openMenuBelow(e.currentTarget, menu(), tip) : onClick?.())}>
        {icon}
        <span className="pv-loop-bar__name">{name}</span>
        {menu && <IconChevronDown size={12} />}
      </Button>
    </Tooltip>
  );
}
const Line = () => <Box w="1px" h="18px" mx="1" bg="border" flexShrink={0} />;

export function FlowToolbar({ held, saveOff, runOff, onSave, onRun, onRunWithMessage }: { held?: string; saveOff: boolean; runOff: boolean; onSave: () => void; onRun: () => void; onRunWithMessage: () => void }) {
  const past = useLoopEditor((s) => (s.current ? (s.history[s.current]?.past.length ?? 0) : 0));
  const next = useLoopEditor((s) => (s.current ? (s.history[s.current]?.next.length ?? 0) : 0));
  const { undo, redo } = useLoopEditor.getState();
  return (
    <Box className="pv-loop-bar" flexShrink={0} bg="panel.bg" borderBottomWidth="1px" borderColor="border.muted">
      <Flex role="toolbar" aria-label="Flow" align="center" gap="0.5" h="var(--pv-bar-h)" px="2.5">
        <Tool icon={<IconEvent size={14} />} name="Start" tip="Add what starts the flow" menu={startEntries} />
        <Tool icon={<IconAgent size={14} />} name="Step" tip="Add an agent step" onClick={() => addAndName("agent")} />
        <Tool icon={<IconParallel size={14} />} name="Group" tip="Add a parallel group: 2 to 4 agents that run at once" onClick={() => addAndName("parallel")} />
        <Tool icon={<IconScripts size={14} />} name="Check" tip="Add a check: a script or the contracts" menu={checkEntries} />
        <Tool icon={<IconCheckpoint size={14} />} name="Checkpoint" tip="Add a checkpoint: the flow waits" menu={checkpointEntries} />
        <Tool icon={<IconCommit size={14} />} name="Do" tip="Add what the app does: commit, push, open a PR / MR, send a notification" menu={actionEntries} />
        <Tool icon={<IconEnd size={14} />} name="End" tip="Add an end step" onClick={() => addAndName("end")} />
        <Line />
        <ActionIconButton label={`Undo (${LOOP_KEYS.undo})`} icon={<IconUndo />} size="xs" disabled={!past || !!held} onClick={undo} />
        <ActionIconButton label={`Redo (${LOOP_KEYS.redo})`} icon={<IconRedo />} size="xs" disabled={!next || !!held} onClick={redo} />
        <Tool icon={<IconLayout size={14} />} name="Arrange" tip="Arrange the steps" menu={arrangeEntries} />
        <Box flex="1" />
        <Button size="xs" variant="outline" disabled={saveOff} title={held ?? `Save (${LOOP_KEYS.undo.replace("Z", "S")})`} onClick={onSave}>
          Save
        </Button>
        <Box ms="1.5" display="flex">
          <SplitButton disabled={!!held} title={held ?? "Run it in the Flows view, with nothing to type"} moreLabel="More ways to run" onClick={() => !runOff && onRun()} onMore={(b) => openMenuBelow(b, runEntries(onRun, onRunWithMessage, { now: runOff }), "Run")}>
            <IconPlay size={12} /> Run now
          </SplitButton>
        </Box>
      </Flex>
    </Box>
  );
}

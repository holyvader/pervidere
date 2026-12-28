import { Box, Button, Flex, Spinner, Text, textPx } from "@pervidere/design-system";
import { IconFlows } from "@pervidere/design-system/icons";
import { useEffect, useMemo, useState } from "react";
import { useAgent, useAiName } from "../../lib/agent.ts";
import { drawnFlow } from "../../lib/flowDraft.ts";
import { drawnState, openDrawn, placeOf, saveDrawn } from "../../lib/flowDraw.ts";
import { startsWords } from "../../lib/flowRunView.ts";
import { useLoopEditor } from "../../lib/loopEditor.ts";
import { useLoopFiles } from "../../lib/loopFiles.ts";
import { stepsOf } from "../../lib/loopGraph.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { shownName } from "../../lib/shownName.ts";
import { plural } from "../../lib/text.ts";
import { useExplorer } from "../../store.ts";
import { flowCardEntries } from "../loops/flowDrawMenu.tsx";

const WORD = { new: "Not saved", saved: "Saved", differs: "Not as saved" } as const;

/** What was asked before this answer, for the editor's "You asked for". */
const askedBefore = (text: string): string => {
  const { items } = useAgent.getState();
  const at = items.findLastIndex((it) => it.kind === "text" && it.text.includes(text));
  const you = items.slice(0, Math.max(0, at)).findLast((it) => it.kind === "user");
  return you?.kind === "user" ? you.text : "";
};

/**
 * A flow an assistant drew in its answer, instead of its JSON: its name, when it starts, whether it's saved;
 * Open shows it in the flow editor (a saved one's: the changes, to keep or undo), Save writes a new one.
 */
export function FlowCard({ text }: { text: string }) {
  const root = useExplorer((s) => s.snapshot?.rootDir);
  const by = useAiName();
  const running = useAgent((s) => s.running);
  const loops = useLoopFiles((s) => s.loops);
  const drafts = useLoopEditor((s) => s.drafts);
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const flow = useMemo(() => drawnFlow(text), [text]);
  const ok = typeof flow !== "string";
  useEffect(() => {
    if (root && ok) void useLoopFiles.getState().load(root);
  }, [root, ok]);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the stores it reads
  const state = useMemo(() => (root && typeof flow !== "string" ? drawnState(flow, placeOf(root, flow.graph.name), text) : "new"), [root, flow, text, loops, drafts]);
  if (typeof flow === "string") {
    if (running)
      return (
        <Flex align="center" gap="2" color="fg.muted" role="status">
          <Spinner size="xs" /> Drawing the flow…
        </Flex>
      );
    return (
      <Box role="group" aria-label="A flow that can't be used" borderWidth="1px" borderColor="border" rounded="l2" bg="bg.panel" px="3.5" py="3" tabIndex={0} data-menu="" onContextMenu={(e) => openMenu(e, () => [{ type: "item", value: "again", label: `Ask ${by} to draw it again`, onSelect: again }], "Flow")}>
        <Text color="diff.removed.fg">This flow can't be used: {flow}</Text>
        <Button mt="2" size="xs" variant="outline" onClick={() => again()}>
          Ask {by} to draw it again
        </Button>
      </Box>
    );
  }
  function again() {
    void useAgent.getState().send(`The flow in your last answer can't be used: ${flow as string} Draw the whole flow again.`);
  }
  const { graph } = flow;
  const label = state === "differs" ? "Show the changes" : "Open flow";
  const open = () => root && void openDrawn(root, text, by, askedBefore(text));
  const save = () => {
    if (!root || saving) return;
    setSaving(true);
    void saveDrawn(root, text, by, askedBefore(text)).then((why) => (setError(why), setSaving(false)));
  };
  const starts = startsWords(graph);
  return (
    <Box role="group" aria-label={`Flow ${shownName(graph)}`} borderWidth="1px" borderColor="border" rounded="l2" bg="bg.panel" px="3.5" py="3" tabIndex={0} data-menu="" data-flow-card={graph.name} onContextMenu={(e) => openMenu(e, () => flowCardEntries(flow, { label, go: open }, state === "new" ? save : undefined), shownName(graph))}>
      <Flex align="center" gap="2" color="accent.fg">
        <IconFlows size={16} />
        <Text fontWeight="medium" color="fg" truncate minW="0" title={graph.name}>
          {shownName(graph)}
        </Text>
        <Text flexShrink={0} px="1.5" rounded="l1" fontSize={textPx(11.5)} lineHeight={textPx(18)} bg={state === "saved" ? "diff.added.subtle" : "diff.changed.subtle"} color={state === "saved" ? "diff.added.fg" : "diff.changed.fg"} data-flow-state={state}>
          {WORD[state]}
        </Text>
      </Flex>
      <Text mt="1" color="fg.muted" fontSize={textPx(13)}>
        {[starts, plural(stepsOf(graph), "step"), graph.description].filter(Boolean).join(" · ")}
      </Text>
      {error && (
        <Text mt="1.5" role="alert" color="diff.removed.fg" fontSize={textPx(12.5)}>
          {error}
        </Text>
      )}
      <Flex gap="2" mt="2.5" wrap="wrap">
        <Button size="xs" px="3.5" colorPalette="accent" onClick={open}>
          {label}
        </Button>
        {state === "new" && (
          <Button size="xs" px="3.5" variant="outline" disabled={saving} onClick={save}>
            Save
          </Button>
        )}
      </Flex>
    </Box>
  );
}

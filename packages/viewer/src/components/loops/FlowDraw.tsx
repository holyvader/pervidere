import { Box, Button, chakra, Flex, Input, PanelBar, Spinner, Text, Textarea, textPx } from "@pervidere/design-system";
import { IconAgent } from "@pervidere/design-system/icons";
import { useState } from "react";
import { useAgent, useAiName, useEngine } from "../../lib/agent.ts";
import { CHANGE_WORD, type FlowChange } from "../../lib/flowDraft.ts";
import { drawInEditor, stopDrawing, useFlowDraw } from "../../lib/flowDraw.ts";
import { type Draft, useLoopEditor } from "../../lib/loopEditor.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { plural } from "../../lib/text.ts";
import { AssistantPicker } from "../agent/ComposerControls.tsx";
import { askedEntries, changeEntries, noteEntries, startEntries } from "./flowDrawMenu.tsx";

/*
 * Drawing with an assistant in the flow editor: "What should this flow do?" on an empty flow, the line
 * under the canvas that asks for a change, the bar that keeps or undoes one, and in the side pane what
 * changed and what the assistant decided by itself.
 */

/** The largest ask (scanner/src/flowDraft.ts ASK_MAX). */
const ASK_MAX = 8000;
const failedOf = (key: string | undefined) => (s: ReturnType<typeof useFlowDraw.getState>) => (key ? s.failed[key] : undefined);

function Failed({ why }: { why: string }) {
  return (
    <Text role="alert" color="diff.removed.fg" fontSize="body" css={{ overflowWrap: "anywhere" }}>
      {why}
    </Text>
  );
}
function Drawing({ by, what }: { by: string; what: string }) {
  return (
    <Flex align="center" gap="2.5" minH="34px" flex="1" minW="0" role="status" color="fg.muted">
      <Spinner size="xs" />
      <Text truncate flex="1" minW="0" title={what}>
        {by} is drawing: {what}
      </Text>
      <Button size="xs" variant="outline" onClick={stopDrawing}>
        Stop
      </Button>
    </Flex>
  );
}

/** An empty flow: say what it should do, or start by hand (`byHand`). */
export function FlowStart({ draft, byHand }: { draft: Draft; byHand: () => void }) {
  const by = useAiName();
  const working = useAgent((s) => s.running);
  const key = useLoopEditor((s) => s.current);
  const failed = useFlowDraw(failedOf(key));
  const [ask, setAsk] = useState(failed?.ask ?? "");
  const go = () => void drawInEditor(ask);
  return (
    <Flex flex="1" minW="0" align="center" justify="center" p="10" bg="canvas.bg" overflowY="auto" onContextMenu={(e) => !(e.target instanceof HTMLTextAreaElement) && draft.drawing === undefined && openMenu(e, () => startEntries(byHand), "New flow")}>
      <Flex as="form" aria-label="New flow" direction="column" w="full" maxW="620px" gap="3" onSubmit={(e) => (e.preventDefault(), go())}>
        <Box>
          <chakra.label htmlFor="pv-flow-ask" display="block" fontSize="title" lineHeight={textPx(26)} fontWeight="semibold">
            What should this flow do?
          </chakra.label>
          <Text id="pv-flow-ask-hint" color="fg.muted">
            Say when it starts, what happens in it, and when it should ask you. {by} draws the steps.
          </Text>
        </Box>
        <Textarea
          id="pv-flow-ask"
          aria-describedby="pv-flow-ask-hint"
          autoFocus
          rows={5}
          maxLength={ASK_MAX}
          value={ask}
          disabled={draft.drawing !== undefined}
          placeholder="When a contract line breaks, find what broke it, fix the code, check the contracts again, and ask me before the commit."
          onChange={(e) => setAsk(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && (e.metaKey || e.ctrlKey) && (e.preventDefault(), go())}
        />
        {failed && draft.drawing === undefined && <Failed why={failed.why} />}
        {draft.drawing !== undefined ? (
          <Drawing by={by} what={draft.drawing} />
        ) : (
          <Flex gap="2" wrap="wrap">
            <Button size="sm" type="submit" colorPalette="accent" disabled={!ask.trim()}>
              Draw it
            </Button>
            <Button size="sm" variant="outline" onClick={byHand}>
              Start with an empty flow
            </Button>
            <AssistantPicker disabled={working} />
          </Flex>
        )}
      </Flex>
    </Flex>
  );
}

/** Under the canvas: the changes waiting for you, and the line that asks for one. */
export function FlowAsk({ draft, changes }: { draft: Draft; changes: readonly FlowChange[] }) {
  const by = useAiName();
  const engine = useEngine();
  const working = useAgent((s) => s.running);
  const key = useLoopEditor((s) => s.current);
  const failed = useFlowDraw(failedOf(key));
  // a menu's "Ask Claude to change these…" puts the steps' names here, for you to go on
  const about = useLoopEditor((s) => s.ask);
  const [ask, setAsk] = useState(about?.text ?? "");
  const [seen, setSeen] = useState(about?.n);
  if (about && seen !== about.n) {
    setSeen(about.n);
    setAsk(about.text);
  }
  const { keepChanges, undoChanges } = useLoopEditor.getState();
  if (!engine && !draft.before) return null;
  const send = () => {
    if (!ask.trim()) return;
    const words = ask;
    setAsk("");
    // an ask that came to nothing comes back to be put another way
    void drawInEditor(words).then(() => key && useFlowDraw.getState().failed[key] && setAsk((now) => now || words));
  };
  return (
    <Box flexShrink={0} borderTopWidth="1px" borderColor="border.muted" bg="panel.bg">
      {draft.before && (
        <Flex role="status" align="center" gap="2.5" wrap="wrap" px="4" py="2.5" bg="accent.subtle" borderBottomWidth="1px" borderColor="border.muted" data-flow-review="" tabIndex={0} data-menu="" onContextMenu={(e) => openMenu(e, () => changeEntries(changes), "Changes")}>
          <Text flex="1 1 240px">
            <Text as="span" fontWeight="semibold">
              {draft.drawn?.by ?? by} made {plural(changes.length, "change")}.
            </Text>{" "}
            <Text as="span" color="fg.muted">
              They count once you keep them.
            </Text>
          </Text>
          <Button size="sm" variant="outline" onClick={undoChanges}>
            Undo
          </Button>
          <Button size="sm" colorPalette="accent" onClick={keepChanges}>
            Keep changes
          </Button>
        </Flex>
      )}
      {engine && (
        <Flex as="form" aria-label={`Change it with ${by}`} direction="column" gap="1.5" px="4" py="2.5" onSubmit={(e) => (e.preventDefault(), send())}>
          {failed && draft.drawing === undefined && <Failed why={failed.why} />}
          {draft.drawing !== undefined ? (
            <Drawing by={by} what={draft.drawing} />
          ) : (
            <Flex align="center" gap="2.5">
              <Box color="accent.fg" flexShrink={0}>
                <IconAgent size={16} />
              </Box>
              <Input data-flow-ask="" size="sm" flex="1" aria-label={`Tell ${by} what to change`} placeholder={`Tell ${by} what ${draft.before ? "else " : ""}to change`} maxLength={ASK_MAX} value={ask} onChange={(e) => setAsk(e.target.value)} />
              <AssistantPicker disabled={working} />
              <Button size="sm" type="submit" variant="outline" disabled={!ask.trim()}>
                Change it
              </Button>
            </Flex>
          )}
        </Flex>
      )}
    </Box>
  );
}

const ROW = { display: "block", w: "full", textAlign: "left", px: "3", py: "2", borderTopWidth: "1px", borderColor: "border.muted", _first: { borderTopWidth: 0 }, _focusVisible: { outline: "1.5px solid var(--chakra-colors-selection-solid)", outlineOffset: "-1.5px" } } as const;

/** In the side pane, over the flow's own form: what changed, or what was decided for you, and what you asked. */
export function DrawnInfo({ draft, changes }: { draft: Draft; changes: readonly FlowChange[] }) {
  const select = (id: string | undefined) => id && useLoopEditor.getState().select(id);
  const d = draft.drawn;
  if (!draft.before && !d?.notes.length) return null;
  return (
    <>
      {draft.before && (
        <Box role="group" aria-label="What changed">
          <PanelBar label="What changed" />
          {changes.map((c, i) => {
            const goes = c.step && c.kind !== "removed" ? c.step : undefined;
            return (
              <chakra.button key={i} type="button" {...ROW} data-menu="" data-flow-change={c.kind} cursor={goes ? "pointer" : "default"} _hover={goes ? { bg: "bg.subtle" } : undefined} onClick={() => select(goes)} onContextMenu={(e) => openMenu(e, () => changeEntries(changes, c), c.title)}>
                <Flex justify="space-between" gap="2">
                  <Text fontWeight="medium" fontSize="body" truncate>
                    {c.title}
                  </Text>
                  <Text flexShrink={0} fontSize="note" color={`diff.${c.kind}.fg`}>
                    {CHANGE_WORD[c.kind]}
                  </Text>
                </Flex>
                {c.text.map((t, k) => (
                  <Text key={k} fontSize="note" color="fg.muted" css={{ overflowWrap: "anywhere" }}>
                    {t}
                  </Text>
                ))}
              </chakra.button>
            );
          })}
        </Box>
      )}
      {!!d?.notes.length && (
        <Box role="group" aria-label="Check before you save">
          <PanelBar label="Check before you save" />
          <Text px="3" pt="2" fontSize="note" color="fg.muted">
            What {d.by} decided because you didn't say.
          </Text>
          {d.notes.map((n, i) => (
            <chakra.button key={i} type="button" {...ROW} data-menu="" cursor={n.step ? "pointer" : "default"} _hover={n.step ? { bg: "bg.subtle" } : undefined} title={n.step ? "Show the step" : undefined} onClick={() => select(n.step)} onContextMenu={(e) => openMenu(e, () => noteEntries(n), n.about || "Note")}>
              {n.about && <Text fontWeight="medium" fontSize="body">{n.about}</Text>}
              <Text fontSize="note" color="fg.muted" css={{ overflowWrap: "anywhere" }}>
                {n.text}
              </Text>
            </chakra.button>
          ))}
        </Box>
      )}
      {d?.asked && (
        <Box role="group" aria-label="You asked for" px="3" py="2" borderTopWidth="1px" borderColor="border.muted" tabIndex={0} data-menu="" onContextMenu={(e) => openMenu(e, () => askedEntries(d.asked), "You asked for")}>
          <Text textStyle="panelLabel" color="fg.muted">
            You asked for
          </Text>
          <Text mt="1" fontSize="note" lineClamp={6} whiteSpace="pre-wrap" title={d.asked} css={{ overflowWrap: "anywhere" }}>
            {d.asked}
          </Text>
        </Box>
      )}
    </>
  );
}

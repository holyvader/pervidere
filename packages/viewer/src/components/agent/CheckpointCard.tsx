import { Box, Button, Flex, FormField, Text, Textarea } from "@pervidere/design-system";
import { IconCheck, IconCheckpoint, IconUndo } from "@pervidere/design-system/icons";
import { useEffect, useRef, useState } from "react";
import type { AgentItem } from "../../lib/agent.ts";
import { answerCheckpoint } from "../../lib/agentLoop.ts";
import { changesLine } from "../../lib/flowAsk.ts";

/** A loop's checkpoint in the conversation: the step's question, a comment, Request changes / Approve; folded once answered. */
export function CheckpointCard({ item, readOnly, still, below }: { item: Extract<AgentItem, { kind: "checkpoint" }>; readOnly?: boolean; /** It never takes the focus (the top bar's card). */ still?: boolean; /** Asked over the message box (FlowAsk.tsx): a line here. */ below?: boolean }) {
  const [text, setText] = useState("");
  const changes = changesLine(item);
  const box = useRef<HTMLTextAreaElement>(null);
  const waiting = item.state === "waiting" && !readOnly;
  // it takes the focus only from the composer (the calm budget: nothing else moves focus during a run)
  useEffect(() => {
    if (waiting && !still && document.activeElement?.hasAttribute("data-ai-box")) box.current?.focus();
  }, [waiting, still]);
  if (waiting && below)
    return (
      <Flex role="article" aria-label={`Checkpoint ${item.step}`} align="center" gap="1.5" fontSize="note" color="diff.changed.fg">
        <IconCheckpoint size={13} />
        <Text>{item.step}: waiting for your answer, below</Text>
      </Flex>
    );
  if (!waiting)
    return (
      <Box role="article" aria-label={`Checkpoint ${item.step}`} fontSize="note">
        <Flex align="center" gap="1.5" color={item.state === "approved" ? "diff.added.fg" : item.state === "changes" ? "diff.changed.fg" : "fg.muted"}>
          {item.state === "approved" ? <IconCheck size={13} /> : item.state === "changes" ? <IconUndo size={13} /> : null}
          <Text>
            {item.step}: {item.state === "approved" ? "approved" : item.state === "changes" ? (item.yes ? "you said no" : "changes requested") : "Not answered: the flow ended"}
          </Text>
        </Flex>
        {item.reply && (
          <Text color="fg.muted" mt="1" pl="2" borderLeftWidth="2px" borderColor="border" whiteSpace="pre-wrap">
            {item.reply}
          </Text>
        )}
      </Box>
    );
  return (
    <Box role="article" aria-label={`Checkpoint ${item.step}`} borderWidth="1px" borderColor="border.emphasized" borderLeftWidth="3px" borderLeftColor="diff.changed.solid" w="full" rounded="16px" p="4" bg="bg.subtle">
      <Flex align="center" gap="2" mb="1.5">
        <Box color="diff.changed.fg">
          <IconCheckpoint size={14} />
        </Box>
        <Text fontWeight="semibold">{item.step}</Text>
        <Text color="fg.muted">Your decision</Text>
      </Flex>
      <Text mb="2" whiteSpace="pre-wrap">
        {item.text}
      </Text>
      <FormField label={item.yes ? "Comment (optional)" : `Comment (needed to request changes${changes ? `: ${changes}` : ""})`} hint={`${text.length.toLocaleString("en-US")} / 4,000`}>
        <Textarea ref={box} size="sm" rows={3} maxLength={4000} value={text} onChange={(e) => setText(e.target.value)} />
      </FormField>
      <Flex gap="2" justify="flex-end" mt="2">
        <Button size="xs" variant="outline" disabled={!item.yes && !text.trim()} onClick={() => answerCheckpoint(item.id, false, text)}>
          {item.yes ? "Don't" : "Request changes"}
        </Button>
        <Button size="xs" colorPalette="accent" onClick={() => answerCheckpoint(item.id, true, text)}>
          {item.yes ?? "Approve"}
        </Button>
      </Flex>
    </Box>
  );
}

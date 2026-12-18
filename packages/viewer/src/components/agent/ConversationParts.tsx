import { ActionIconButton, Box, Button, chakra, dur, Flex, Spinner, Text, textPx } from "@rae/design-system";
import { IconAgent, IconAttachment, IconCheck, IconChevronRight, IconClose, IconDetailsOpen, IconQueued } from "@rae/design-system/icons";
import { type ReactNode, useMemo, useState } from "react";
import { type AgentItem, type QueuedMessage, useAgent } from "../../lib/agent.ts";
import { activitySummary, type ConversationEntry, turnFiles, type TurnFile } from "../../lib/conversationGroups.ts";
import { shortCount, tokensTitle, totalTokens } from "../../lib/planLimits.ts";
import { useExplorer } from "../../store.ts";
import { openMenu } from "../menus/menuHost.ts";
import { activityMenu, claudeStripMenu, fileBadgeMenu, openTurnFile, queuedMenu } from "./conversationMenu.tsx";

/*
 * The compact conversation's parts (Bart, 2026-12-18): what Claude ran folds into one row, the files
 * a turn changed are small badges, messages written while it works wait in a queue.
 */

const KIND = { A: "added", M: "changed", D: "removed", R: "changed" } as const;

/**
 * Tool calls in a row, folded to one line ("Read 3 files, ran a command"; while one runs, that one
 * with a spinner). A click unfolds the steps, each as its own line (`renderStep`).
 */
export function ActivityRow({ entry, answerOf, renderStep }: { entry: Extract<ConversationEntry, { type: "activity" }>; answerOf: (id: string) => "waiting" | "allowed" | "denied" | undefined; renderStep: (it: AgentItem, index: number) => ReactNode }) {
  const [open, setOpen] = useState(false);
  const { text, failed, denied } = activitySummary(entry.steps, answerOf);
  const toggle = () => setOpen((o) => !o);
  return (
    <Box data-activity="" data-running={entry.running || undefined}>
      <chakra.button
        type="button"
        data-menu=""
        aria-expanded={open}
        aria-label={`${text}${failed ? `, ${failed} failed` : ""}${denied ? `, ${denied} denied` : ""} (${entry.steps.length} ${entry.steps.length === 1 ? "step" : "steps"})`}
        display="flex"
        alignItems="center"
        gap="1.5"
        maxW="full"
        minH="20px"
        color="fg.subtle"
        fontSize={textPx(12)}
        textAlign="left"
        rounded="l1"
        _hover={{ color: "fg.muted" }}
        _focusVisible={{ outline: "1.5px solid var(--chakra-colors-selection-solid)", outlineOffset: "1px" }}
        onClick={toggle}
        onContextMenu={(e) => openMenu(e, () => activityMenu(entry.steps, open, toggle), text)}
      >
        <Box flexShrink={0} display="inline-flex" w="13px" justifyContent="center">
          {entry.running ? <Spinner size="xs" /> : <IconChevronRight size={12} style={{ transform: open ? "rotate(90deg)" : undefined, transition: `transform ${dur("hover")} ease` }} />}
        </Box>
        <Text as="span" truncate minW="0">
          {text}
        </Text>
        {failed > 0 && (
          <Text as="span" flexShrink={0} color="diff.removed.fg">
            · {failed} failed
          </Text>
        )}
        {denied > 0 && (
          <Text as="span" flexShrink={0} color="diff.removed.fg">
            · {denied} denied
          </Text>
        )}
      </chakra.button>
      {open && (
        <Flex direction="column" gap="1" mt="1" ml="1.5" pl="3" borderLeftWidth="1px" borderColor="border.muted" role="list" aria-label="Steps">
          {entry.steps.map(({ item, index }) => (
            <Box key={index} data-item={index} role="listitem" minW="0">
              {renderStep(item, index)}
            </Box>
          ))}
        </Flex>
      )}
    </Box>
  );
}

/** A changed file, small and dim: its letter, its name; the path as the tooltip; a click opens it. */
export function FileBadge({ f }: { f: TurnFile }) {
  const name = f.path.split("/").pop() ?? f.path;
  const gone = f.status === "D";
  return (
    <chakra.button
      type="button"
      data-menu=""
      data-change={KIND[f.status]}
      className="rae-ai-badge"
      display="inline-flex"
      alignItems="center"
      gap="1"
      h="18px"
      maxW="full"
      px="1.5"
      rounded="l1"
      bg="bg.subtle"
      borderWidth="1px"
      borderColor="border.muted"
      color="fg.subtle"
      fontFamily="mono"
      fontSize={textPx(11)}
      cursor={gone ? "default" : "pointer"}
      title={f.from ? `${f.from} → ${f.path}` : gone ? `${f.path} (deleted)` : f.path}
      aria-label={`${{ A: "Added", M: "Modified", D: "Deleted", R: "Renamed" }[f.status]} ${f.path}`}
      _hover={gone ? undefined : { color: "fg", borderColor: "border.emphasized" }}
      _focusVisible={{ outline: "1.5px solid var(--chakra-colors-selection-solid)", outlineOffset: "1px" }}
      transition={`color ${dur("hover")} ease, border-color ${dur("hover")} ease`}
      onClick={() => openTurnFile(f)}
      onContextMenu={(e) => openMenu(e, () => fileBadgeMenu(f), name)}
    >
      <Text as="span" fontWeight="bold" color={`diff.${KIND[f.status]}.fg`} opacity={0.85}>
        {f.status}
      </Text>
      <Text as="span" truncate minW="0" textDecoration={gone ? "line-through" : undefined}>
        {name}
      </Text>
    </chakra.button>
  );
}

const formatMs = (ms: number) => (ms < 60_000 ? `${Math.max(1, Math.round(ms / 1000))}s` : `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`);

/** A turn's end: the files it changed as badges, then how it ended (dim, on the same line when it fits). */
export function TurnEnd({ entry }: { entry: Extract<ConversationEntry, { type: "files" }> }) {
  const diff = useExplorer((s) => s.snapshot?.diff);
  const files = useMemo(() => turnFiles(entry.paths, diff), [entry.paths, diff]);
  const end = entry.end?.item;
  const failed = end && !end.ok && !end.stopped;
  const word = end ? (end.plan ? "Plan ready" : end.stopped ? "Stopped" : end.ok ? "Done" : `Didn't finish: ${end.text ?? "unknown error"}`) : undefined;
  return (
    <Flex align="center" gap="1" wrap="wrap" rowGap="1" data-item={entry.end?.index} aria-label={files.length ? `Changed ${files.length} ${files.length === 1 ? "file" : "files"}` : undefined}>
      {files.map((f) => (
        <FileBadge key={f.path} f={f} />
      ))}
      {end && (
        <Flex
          as="span"
          align="center"
          gap="1"
          ml={files.length && !failed ? "auto" : undefined}
          w={failed ? "full" : undefined}
          color={failed ? "diff.removed.fg" : "fg.subtle"}
          opacity={failed ? 1 : 0.8}
          fontSize={textPx(11)}
          whiteSpace={failed ? "pre-wrap" : "nowrap"}
        >
          {end.ok && <IconCheck size={11} />}
          {word}
          {end.ms !== undefined && ` · ${formatMs(end.ms)}`}
          {end.tokens && (
            <Text as="span" title={tokensTitle(end.tokens)}>
              {` · ${shortCount(totalTokens(end.tokens))} tokens`}
            </Text>
          )}
          {!!end.costUsd && ` · $${end.costUsd.toFixed(end.costUsd < 0.1 ? 3 : 2)}`}
        </Flex>
      )}
    </Flex>
  );
}

/** Messages written while Claude works, above the box: each waits for the turn to end, or goes now. */
export function QueueList({ queue }: { queue: QueuedMessage[] }) {
  const { sendQueuedNow, unqueue } = useAgent.getState();
  return (
    <Box mb="2" role="list" aria-label="Queued messages">
      {queue.map((q, i) => (
        <Flex
          key={q.id}
          role="listitem"
          tabIndex={0}
          data-menu=""
          align="center"
          gap="1.5"
          h="24px"
          pl="2"
          pr="0.5"
          mt={i ? "1" : undefined}
          rounded="l1"
          bg="bg.subtle"
          borderWidth="1px"
          borderStyle="dashed"
          borderColor="border.emphasized"
          fontSize={textPx(12)}
          title={`${q.text}${q.files?.length ? `\n${q.files.map((f) => f.name).join(", ")}` : ""}\n\nSent when Claude finishes`}
          _focusVisible={{ outline: "1.5px solid var(--chakra-colors-selection-solid)", outlineOffset: "-1.5px" }}
          onContextMenu={(e) => openMenu(e, () => queuedMenu(q), "Queued message")}
        >
          <Box color="fg.subtle" display="inline-flex" flexShrink={0}>
            <IconQueued size={12} />
          </Box>
          <Text as="span" flex="1" minW="0" truncate color="fg.muted">
            {q.text}
          </Text>
          {!!q.files?.length && (
            <Flex as="span" align="center" gap="0.5" color="fg.subtle" flexShrink={0} fontSize={textPx(11)} title={q.files.map((f) => f.name).join(", ")}>
              <IconAttachment size={11} />
              {q.files.length}
            </Flex>
          )}
          <Button size="2xs" variant="ghost" h="18px" px="1.5" fontSize={textPx(11)} onClick={() => void sendQueuedNow(q.id)}>
            Send now
          </Button>
          <ActionIconButton label="Remove from the queue" icon={<IconClose />} size="2xs" minW="18px" h="18px" color="fg.subtle" onClick={() => void unqueue(q.id)} />
        </Flex>
      ))}
    </Box>
  );
}

/** The Claude panel folded to a strip (the secondary sidebar's, as Details folds): a click opens it. */
export function ClaudeStrip() {
  const running = useAgent((s) => s.running);
  const queued = useAgent((s) => s.queue?.length ?? 0);
  const open = () => useExplorer.getState().setDetailsOpen(true);
  const label = running ? "Claude · working" : "Claude";
  return (
    <Flex direction="column" align="center" gap="3" py="2" h="full" cursor="pointer" onClick={open} onContextMenu={(e) => openMenu(e, claudeStripMenu, "Claude")} _hover={{ bg: "bg.subtle" }} transition={`background ${dur("hover")} ease`}>
      <ActionIconButton
        label="Show Claude"
        icon={<IconDetailsOpen />}
        size="xs"
        data-menu=""
        onClick={(e) => {
          e.stopPropagation();
          open();
        }}
      />
      <Box color="kind.module.fg" display="inline-flex">
        {running ? <Spinner size="xs" /> : <IconAgent size={15} />}
      </Box>
      <Box minH="0" flex="1" overflow="hidden">
        <Text fontSize="xs" fontWeight="semibold" color="fg.muted" whiteSpace="nowrap" style={{ writingMode: "vertical-rl" }} title={label}>
          {label}
          {queued ? ` · ${queued} queued` : ""}
        </Text>
      </Box>
    </Flex>
  );
}

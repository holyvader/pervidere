
import { ActionIconButton, Box, Button, chakra, EmptyState, Flex, Select, Spinner, TagChip, Text, textPx } from "@pervidere/design-system";
import { IconAgent, IconArrowUp, IconBack, IconCheck, IconClose, IconFile, IconFlows, IconHistory, IconNewChat, IconPermission, IconPlus, IconRescan, IconScripts, IconSearch, IconStop, IconWarning } from "@pervidere/design-system/icons";
import type { AgentMode } from "@pervidere/schema";
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { type AgentRef, elementForPath, SELECTION_MAX, withRefs } from "../../lib/agentRefs.ts";
import { type Pointed, usePointed } from "../../lib/pointed.ts";
import { type AgentItem, fromRecord, type Lane, MODE_LABEL, MODE_PLACEHOLDER, modeFor, modeHint, modesOffered, agentHooks, aiName, onlyBackground, type QueuedMessage, useAgent, useAiName, useEngine } from "../../lib/agent.ts";
import { nameOf, sayAs, TOOL_NAME, toolStatus, useAssistants } from "../../lib/assistants.ts";
import { answerCheckpoint, runGraph, stopLoop, useLoop, useLoopHere } from "../../lib/agentLoop.ts";
import { armedChip } from "../../lib/loopGraph.ts";
import { ContractsCard, SentContractsLine } from "./ContractsCard.tsx";
import { CheckpointCard } from "./CheckpointCard.tsx";
import { fadeInNew } from "../../lib/chatEntrance.ts";
import { followEnd, INPUT_PAUSE_MS, panelBusy } from "../../lib/followClaude.ts";
import { keyHint } from "../../lib/keymap.ts";
import { isComparison } from "../../lib/diff.ts";
import { alwaysLabel, replyable, replyMessage } from "../../lib/questions.ts";
import { reveal } from "../../lib/reveal.ts";
import { useExplorer } from "../../store.ts";
import { ViewBody } from "../containers/viewHost.tsx";
import { ViewBar } from "../containers/ViewBar.tsx";
import { AgentPicker, Announcer, AssistantPicker, LoopDivider, MoreOptions } from "./ComposerControls.tsx";
import { EffortPicker } from "./EffortPicker.tsx";
import { FlowAskCard } from "./FlowAsk.tsx";
import { FlowsMenu } from "./FlowsMenu.tsx";
import { useAskLater, useFlowAsk } from "../../lib/flowAsk.ts";
import "./messageRow.css";
import { Answer, Bubble, type LinkOf, Markdown } from "./Markdown.tsx";
import { openLite } from "../../lib/claudeLite.ts";
import { useProjectRemote } from "../../lib/chatRemote.ts";
import { TicketText } from "./TicketLink.tsx";
import { Mention } from "./Mention.tsx";
import { ParallelBlock } from "./ParallelBlock.tsx";
import { BOX_BUTTON } from "./boxButton.ts";
import { AnsweredCard, AnswerInput, QuestionCard } from "./QuestionCard.tsx";
import { PlanCard } from "./PlanCard.tsx";
import { TasksStrip } from "./TasksStrip.tsx";
import { FinishBar, ThreadStrip } from "./Threads.tsx";
import { claudeHasServers, useMcp } from "../../lib/mcp.ts";
import { McpAsk } from "../mcp/McpAsk.tsx";
import { openMenu } from "../../lib/menuHost.ts";
import { isEditable } from "../menus/textMenu.tsx";
import { conversationMenu, conversationText } from "./conversationMenu.tsx";
import type { MenuEntry } from "@pervidere/design-system";
import { elementMenu } from "../menus/elementMenu.tsx";
import { copyText, groups, I } from "../menus/menuParts.ts";
import { openCode } from "../../lib/codeEditor.ts";
import { conversationEntries, type ConversationEntry, entrySide, requestCards, stepText, TOOL_WORDS } from "../../lib/conversationGroups.ts";
import { UsageButton } from "./UsageButton.tsx";
import { FitPath } from "./FitPath.tsx";
import { SlashList } from "./SlashList.tsx";
import { applySkill, slashQuery } from "../../lib/slashSkills.ts";
import { suggestionShown } from "../../lib/suggestion.ts";
import { suggestionMenu } from "./composerMenus.tsx";
import { commandOf, goesAlone, runsAtOnce, slashItems, slashName, type SlashItem } from "../../lib/slashCommands.ts";
import { runAppCommand } from "../../lib/slashRun.ts";
import { useLibrary } from "../../lib/agentLibrary.ts";
import { ActivityRow, BackgroundLine, ClaudeRow, QueueList, RequestCard, TurnEnd } from "./ConversationParts.tsx";
import { AttachButton, ComposerFiles, FileDropZone, FilePreviewHost, SentFiles } from "./Attachments.tsx";
import { filesOf } from "../../lib/agentFiles.ts";

/** Mentions of files as links to their elements on the diagram, for the open snapshot (none without one). */
function useLinkOf(): LinkOf | undefined {
  const snapshot = useExplorer((s) => s.snapshot);
  return useMemo(() => (snapshot ? (mention: string) => elementForPath(snapshot, mention) : undefined), [snapshot]);
}

/** A path, as a link when the diagram has its element. */
function PathText({ path, linkOf }: { path: string; linkOf?: LinkOf }) {
  const id = linkOf?.(path);
  return id ? (
    <Mention id={id} path={path}>
      <FitPath path={path} plain />
    </Mention>
  ) : (
    <FitPath path={path} />
  );
}

/*
 * The Claude panel: Claude Code working on the open project (lib/agent.ts, the servers' /api/agent).
 * The secondary sidebar's Claude tab (beside Details, ⌃⌘I), so the view stays in view and follows the edits as they land.
 * A conversation: your messages, Claude's replies (streamed), its tool calls, the questions it asks
 * before running anything but an edit in the project, and how each turn ended.
 */

/** Rendered in the secondary sidebar's place while Claude's tab is picked (App.tsx), at its width. */
export function AgentPanel() {
  const ai = useAiName();
  return (
    <ViewBody
      as="aside"
      aria-label={ai}
      data-ai-panel=""
      fontSize={textPx(12.5)}
      display="flex"
      flexDirection="column"
      overflowY="hidden"
      onKeyDown={(e) => {
        // (a popover opened from the panel is portalled outside it: its Esc closes it, not the panel)
        if (e.key === "Escape" && !e.defaultPrevented && e.currentTarget.contains(e.target as Node)) {
          e.stopPropagation();
          agentHooks.hide();
        }
      }}
    >
      <AgentBody />
    </ViewBody>
  );
}

function AgentBody() {
  const engine = useEngine() ?? "claude";
  const status = useAgent((s) => s.status);
  const statusError = useAgent((s) => s.statusError);
  const running = useAgent((s) => s.running);
  // a loop between turns (a checkpoint waiting, a check script) keeps its conversation (S3); only the loop's own thread (S1)
  const looping = useLoopHere();
  const empty = useAgent((s) => !s.items.length);
  const snapshot = useExplorer((s) => s.snapshot);
  const historyOpen = useAgent((s) => s.historyOpen);
  const pastCount = useAgent((s) => s.past.length);
  const { reset, checkStatus, showHistory } = useAgent.getState();
  const tool = toolStatus(status, engine);
  const ai = nameOf(engine);
  // on screen without having been opened (a half of the split sidebar, another container): `setOpen` never asked
  useEffect(() => {
    if (!useAgent.getState().status) void useAgent.getState().checkStatus();
  }, []);
  // an assistant turned on after the tools were looked for
  useEffect(() => {
    if (status && !tool) void checkStatus();
  }, [status, tool, checkStatus]);

  let body: ReactNode;
  if (statusError) body = <Unavailable title="Couldn't reach Pervidere's server" text={statusError} onRetry={() => void checkStatus(true)} />;
  else if (!tool)
    body = (
      <Flex flex="1" align="center" justify="center">
        <Spinner size="lg" label={`Opening ${ai}`} />
      </Flex>
    );
  else if (!tool.path) body = <Unavailable title={`${TOOL_NAME[engine]} isn't installed`} text={tool.error} onRetry={() => void checkStatus(true)} />;
  else if (!snapshot)
    body = (
      <Flex flex="1" align="center" justify="center" px="6">
        <EmptyState icon={<IconAgent />} title="Open a project first" description={`${ai} works on the open project, and the diagram follows its edits.`} />
      </Flex>
    );
  else if (historyOpen) body = <History />;
  else
    body = (
      <>
        <FileDropZone>
          <Conversation />
          <FinishBar />
          <Composer />
        </FileDropZone>
        <FilePreviewHost />
      </>
    );

  return (
    <>
      <ViewBar>
        {status?.fake && <TagChip color="diff.changed.fg">Fake agent</TagChip>}
        <Button size="2xs" variant="ghost" px="1.5" color="fg.subtle" title="Dock mode: only the message box, floating over the editor" disabled={!snapshot || !tool?.path} onClick={openLite}>
          Dock
        </Button>
        <ActionIconButton
          label={historyOpen ? "Back to the conversation" : `History${pastCount ? ` (${pastCount})` : ""}`}
          icon={historyOpen ? <IconBack /> : <IconHistory />}
          size="2xs"
          color="fg.subtle"
          aria-pressed={historyOpen}
          disabled={!snapshot}
          onClick={() => showHistory(!historyOpen)}
        />
        <ActionIconButton
          label="New conversation (this one goes to History)"
          icon={<IconNewChat />}
          size="2xs"
          color="fg.subtle"
          disabled={running || looping || empty}
          onClick={() => {
            reset();
            showHistory(false);
          }}
        />
      </ViewBar>
      {tool?.path && snapshot && <ThreadStrip />}
      {body}
    </>
  );
}

function Unavailable({ title, text, onRetry }: { title: string; text?: string; onRetry: () => void }) {
  return (
    <Flex flex="1" align="center" justify="center" px="6">
      <EmptyState icon={<IconWarning />} title={title} description={text}>
        <Button size="xs" variant="outline" onClick={onRetry}>
          <IconRescan size={13} /> Look again
        </Button>
      </EmptyState>
    </Flex>
  );
}

/** The conversation going on. */
function Conversation() {
  const conversationId = useAgent((s) => s.conversationId);
  const items = useAgent((s) => s.items);
  const draft = useAgent((s) => s.draft);
  const running = useAgent((s) => s.running);
  const lanes = useAgent((s) => s.lanes);
  const queue = useAgent((s) => s.queue);
  const checking = useAgent((s) => s.checking);
  const answered = useAgent((s) => s.answered);
  const background = useAgent((s) => (onlyBackground(s) ? s.background : undefined));
  const startedAt = useAgent((s) => s.startedAt);
  // (keyed: another conversation opens as it is, only what comes later fades in)
  return <ConversationView key={conversationId} items={items} draft={draft} running={running} lanes={lanes} queue={queue} checking={checking} answered={answered} background={background} startedAt={startedAt} />;
}

/** The project's past conversations: a list, then one of them, read-only (no links, no answers). */
function History() {
  const past = useAgent((s) => s.past);
  const viewing = useAgent((s) => s.viewing);
  const { showHistory } = useAgent.getState();
  const record = viewing ? past.find((r) => r.id === viewing) : undefined;
  if (record) {
    const { items, lanes } = fromRecord(record);
    return (
      <>
        <Flex align="center" gap="2" px="3" py="2" borderBottomWidth="1px" borderColor="border.muted" flexShrink={0}>
          <ActionIconButton label="All past conversations" icon={<IconBack />} size="2xs" color="fg.subtle" onClick={() => showHistory(true)} />
          <Box minW="0" flex="1">
            <Text fontWeight="medium" truncate title={record.title}>
              {record.title}
            </Text>
            <Text fontSize={textPx(11)} color="fg.subtle">
              {when(record.startedAt)} · read-only
            </Text>
          </Box>
        </Flex>
        <ConversationView items={items} lanes={lanes} startedAt={record.startedAt} readOnly />
      </>
    );
  }
  return (
    <Box flex="1" minH="0" overflowY="auto" py="2" role="list" aria-label="Past conversations">
      {!past.length && (
        <Text px="4" py="3" color="fg.muted">
          No past conversations yet. “New conversation” puts the one going on here, and a chat you close goes to Main’s History.
        </Text>
      )}
      {past.map((r) => (
        <chakra.button
          key={r.id}
          type="button"
          role="listitem"
          display="flex"
          flexDirection="column"
          alignItems="flex-start"
          gap="0.5"
          w="full"
          textAlign="left"
          px="4"
          py="2"
          _hover={{ bg: "bg.muted" }}
          _focusVisible={{ outline: "1.5px solid var(--chakra-colors-selection-solid)", outlineOffset: "-1.5px" }}
          onClick={() => showHistory(true, r.id)}
          onContextMenu={(e) =>
            openMenu(
              e,
              [
                { type: "item", value: "open", label: "Open", onSelect: () => showHistory(true, r.id) },
                { type: "separator" },
                { type: "item", value: "copy-title", label: "Copy title", onSelect: () => copyText(r.title, "the title") },
                { type: "item", value: "copy-all", label: "Copy conversation", onSelect: () => copyText(conversationText(fromRecord(r).items), "the conversation") },
              ],
              r.title,
            )
          }
        >
          <Text truncate maxW="full">
            {r.title}
          </Text>
          <Text fontSize={textPx(11)} color="fg.subtle">
            {when(r.startedAt)} · {r.items.filter((it) => (it as AgentItem).kind === "user").length} {r.items.filter((it) => (it as AgentItem).kind === "user").length === 1 ? "message" : "messages"}
            {r.changed?.length ? ` · ${r.changed.length} ${r.changed.length === 1 ? "file" : "files"} changed` : ""}
          </Text>
        </chakra.button>
      ))}
    </Box>
  );
}

/** A date and time as people read it: today's as a time, older ones with their day. */
const when = (iso: string) => {
  const d = new Date(iso);
  const today = new Date().toDateString() === d.toDateString();
  return today ? `Today ${d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}` : d.toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
};

/**
 * A conversation's entries, following its end unless scrolled up: your messages on the right, Claude's
 * on the left in groups with one avatar. `readOnly`: from the History (no links, nothing to answer).
 */
function ConversationView({ items, draft = "", running = false, readOnly = false, lanes, queue, checking, answered, background, startedAt }: { items: AgentItem[]; draft?: string; running?: boolean; readOnly?: boolean; lanes?: Record<string, Lane>; queue?: QueuedMessage[]; checking?: string; answered?: boolean; background?: string[]; startedAt?: string }) {
  const project = useExplorer((s) => s.snapshot?.rootDir.split(/[\\/]/).filter(Boolean).at(-1));
  const ai = useAiName();
  const box = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  const lastTop = useRef(0);
  const shownItems = useRef(items);
  const live = useLinkOf();
  const linkOf = readOnly ? undefined : live;
  // the running step's divider is the live marker (D15): the newest step divider while a loop runs
  const looping = useLoopHere();
  const lastLoop = items.findLastIndex((it) => it.kind === "loop");
  const liveLoop = !readOnly && looping && lastLoop >= 0 && items[lastLoop]?.kind === "loop" && !!(items[lastLoop] as { step?: string }).step ? lastLoop : -1;
  const waiting = items.some((it) => it.kind === "permission" && it.state === "waiting");
  const remote = useProjectRemote();
  const cards = useMemo(() => requestCards(items, remote), [items, remote]);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    // what you just sent shows, wherever you were reading
    const sent = items.at(-1)?.kind === "user" && items !== shownItems.current;
    shownItems.current = items;
    if (sent) {
      atEnd.current = true;
      el.scrollTop = el.scrollHeight;
    } else followEnd(el, atEnd.current);
    // a press in the conversation (an answer, say) holds the scrolling: a question that came meanwhile, with
    // nothing after it to catch up, shows once that's over
    if (!waiting || !atEnd.current || !panelBusy()) return;
    const t = setTimeout(() => followEnd(el, atEnd.current), INPUT_PAUSE_MS + 50);
    return () => clearTimeout(t);
  }, [items, draft, lanes, queue, cards, checking, waiting]);
  // (a passive effect would miss what lands before it runs; what is here already doesn't fade)
  useLayoutEffect(() => (readOnly || !list.current ? undefined : fadeInNew(list.current)), [readOnly]);

  const { asked } = questionsOf(items);
  // the turn's files show once it ended (while it works, the Changes panel says them)
  const entries = useMemo(() => conversationEntries(items).filter((e) => !(running && e.type === "files" && !e.end)), [items, running]);
  const lastEntry = entries.at(-1);
  // the answer being written has the row (and key) its finished text will get, so it stays the same row then
  const drawn: ConversationEntry[] = draft ? [...entries, { type: "item", index: items.length, item: { kind: "text", text: draft } }] : entries;
  // the steps at the end say what runs now on their own row (its spinner); under later words, a line of its own does
  const liveActivity = lastEntry?.type === "activity" && lastEntry.running && !draft;
  const step = items.findLast((it) => it.kind === "tool" && it.status === "running");
  // only the latest plan, with no message after it, has its buttons (D7)
  const lastPlan = items.findLastIndex((it) => it.kind === "plan");
  const activePlan = !readOnly && !running && lastPlan >= 0 && !items.slice(lastPlan + 1).some((it) => it.kind === "user") ? lastPlan : -1;
  const afterClaude = !!lastEntry && entrySide(lastEntry) === "claude";
  return (
    <Box
      ref={box}
      flex="1"
      minH="0"
      overflowY="auto"
      px="4"
      pt="5"
      pb="3"
      fontSize={textPx(14)}
      lineHeight={textPx(22)}
      role="log"
      aria-label={`Conversation with ${ai}`}
      data-ai-log=""
      onContextMenu={(e) => {
        if (isEditable(e.target)) return;
        openMenu(e, () => conversationMenu(e.target, items, readOnly));
      }}
      onScroll={(e) => {
        const el = e.currentTarget;
        // only going up leaves the end: this event comes a frame late, when more may have landed below
        const up = el.scrollTop < lastTop.current;
        lastTop.current = el.scrollTop;
        atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 32 || (atEnd.current && !up);
      }}
    >
      {/* a column in the middle of a wide panel, so lines stay readable */}
      <Flex ref={list} direction="column" maxW="760px" mx="auto" data-path-room="">
        {!items.length && !readOnly && (
          <Flex direction="column" gap="2" color="fg.muted">
            <Text color="fg" fontWeight="medium">
              Ask {ai} to change {project ?? "this project"}.
            </Text>
            <Text>It edits the files in the project folder, and the diagram follows each edit as it lands. Anything else, like running a command, asks you first.</Text>
          </Flex>
        )}
        {items.length > 0 && startedAt && (
          <Text alignSelf="center" color="fg.subtle" fontSize={textPx(12)} lineHeight={textPx(16)} mb="6">
            {when(startedAt)}
          </Text>
        )}
        {drawn.map((en, at) => {
          const side = entrySide(en);
          const before = drawn[at - 1];
          const first = !before || entrySide(before) !== side;
          if (en.type === "activity")
            return (
              <ClaudeRow key={en.key} first={first}>
                <ActivityRow entry={en} live={en === lastEntry} answerOf={(id) => asked.get(id)} renderStep={(it) => <Item item={it} answer={it.kind === "tool" ? asked.get(it.id) : undefined} linkOf={linkOf} readOnly={readOnly} />} />
              </ClaudeRow>
            );
          if (en.type === "files")
            return (
              <ClaudeRow key={en.key} first={first} index={en.end?.index}>
                <TurnEnd entry={en} readOnly={readOnly} />
              </ClaudeRow>
            );
          const { item: it, index: i } = en;
          if (side === "between")
            return (
              <Box key={i} data-item={i} mt="5" fontSize={textPx(12.5)} lineHeight={textPx(18)}>
                {it.kind === "loop" ? <LoopDivider item={it} live={i === liveLoop} /> : it.kind === "parallel" ? <ParallelBlock item={it} lanes={lanes} renderItems={(xs, who) => <LaneItems items={xs} who={who} linkOf={linkOf} readOnly={readOnly} />} /> : <Item item={it} />}
              </Box>
            );
          if (side === "you")
            return (
              <Flex key={i} data-item={i} direction="column" align="flex-end" mt={at ? "6" : undefined}>
                <Item item={it} linkOf={linkOf} readOnly={readOnly} />
                {it.kind === "user" && it.contracts && <SentContractsLine sent={it.contracts} />}
              </Flex>
            );
          return (
            <ClaudeRow key={i} first={first} index={i}>
              {it.kind === "text" ? <Answer text={it.text} linkOf={linkOf} /> : it.kind === "plan" ? <PlanCard item={it} active={i === activePlan} linkOf={linkOf} /> : <Item item={it} linkOf={linkOf} readOnly={readOnly} />}
              {cards.get(i)?.map((r) => (
                <RequestCard key={r.url} r={r} />
              ))}
            </ClaudeRow>
          );
        })}
        {running && !background && !draft && !waiting && items.at(-1)?.kind !== "parallel" && !liveActivity && (
          <ClaudeRow first={!afterClaude}>
            <Flex align="center" gap="2" minH="30px" px="1" maxW="full" color="fg.subtle" fontSize={textPx(13)} role="status">
              {/* after Claude's last word, the diagram's final (typed) refresh still runs */}
              <Spinner size="xs" />
              <Text as="span" truncate>
                {checking ? checking : answered ? "Finishing up…" : step ? stepText(step, true) : "Working…"}
              </Text>
            </Flex>
          </ClaudeRow>
        )}
        {background && (
          <ClaudeRow first={!afterClaude}>
            <BackgroundLine tasks={background} />
          </ClaudeRow>
        )}
        {!!queue?.length && <QueueList queue={queue} />}
      </Flex>
    </Box>
  );
}

/** A question is about a tool call (same id): its card shows while it waits, then the call's line says the answer. */
function questionsOf(items: AgentItem[]) {
  const asked = new Map<string, "waiting" | "allowed" | "denied">();
  for (const it of items) if (it.kind === "permission") asked.set(it.id, it.state);
  return { asked, toolIds: new Set(items.flatMap((it) => (it.kind === "tool" ? [it.id] : []))) };
}

/** A parallel step's transcript (inside its row): the panel's own entries without the bubbles (folded steps, files), its questions naming it. */
function LaneItems({ items, who, linkOf, readOnly }: { items: AgentItem[]; who: string; linkOf?: LinkOf; readOnly?: boolean }) {
  const { asked } = questionsOf(items);
  return conversationEntries(items).map((en, i, all) => {
    if (en.type === "activity") return <ActivityRow key={en.key} entry={en} live={i === all.length - 1} answerOf={(id) => asked.get(id)} renderStep={(it) => <Item item={it} answer={it.kind === "tool" ? asked.get(it.id) : undefined} linkOf={linkOf} readOnly={readOnly} who={who} />} />;
    if (en.type === "files") return <TurnEnd key={en.key} entry={en} readOnly={readOnly} />;
    return <Item key={en.index} item={en.item} linkOf={linkOf} readOnly={readOnly} who={who} />;
  });
}

/** What an assistant did in one step of a flow's run (the Flows view). `link`: its files are the project's, so they open. */
export function StepItems({ items, link }: { items: AgentItem[]; link: boolean }) {
  const live = useLinkOf();
  return <LaneItems items={items} who="" linkOf={link ? live : undefined} />;
}

const TOOL_ICONS: Record<string, ReactNode> = {
  Bash: <IconScripts size={13} />,
  Read: <IconFile size={13} />,
  Write: <IconFile size={13} />,
  Edit: <IconFile size={13} />,
  MultiEdit: <IconFile size={13} />,
  NotebookEdit: <IconFile size={13} />,
  Grep: <IconSearch size={13} />,
  Glob: <IconSearch size={13} />,
};

function Item({ item, answer, linkOf, readOnly, who }: { item: AgentItem; answer?: "waiting" | "allowed" | "denied"; linkOf?: LinkOf; readOnly?: boolean; /** A parallel step's label: its questions name it (D11). */ who?: string }) {
  switch (item.kind) {
    case "user":
      return (
        <Box className="pv-cut pv-cut--lg pv-cut--mirror" alignSelf="flex-end" maxW="82%" bg="filled.solid" color="filled.contrast" px="4" py="11px" whiteSpace="pre-wrap" title={item.at ? when(new Date(item.at).toISOString()) : undefined} css={{ overflowWrap: "anywhere" }}>
          {item.agent && (
            <Text fontSize={textPx(12)} lineHeight={textPx(18)} opacity={0.8} title={`Sent to the ${item.agent} agent`}>
              To {item.agent}
            </Text>
          )}
          <TicketText text={item.text} plain />
          {item.files && <SentFiles files={item.files} />}
          {item.refs && (
            <Flex gap="1" wrap="wrap" mt="1.5">
              {item.refs.map((r) => (
                <RefChip key={r.id} r={r} linkable={!readOnly} />
              ))}
            </Flex>
          )}
        </Box>
      );
    case "note":
      return (
        <Text fontSize={textPx(12)} lineHeight={textPx(18)} color="fg.subtle" textAlign="center">
          {item.text}
        </Text>
      );
    case "text":
      return <Markdown text={item.text} linkOf={linkOf} />;
    case "tool": {
      // (the verb and the path are in two fonts: they share a baseline, the icon is centred)
      const words = TOOL_WORDS[item.name];
      const verb = answer === "denied" ? "Skipped" : words ? words[item.status === "running" ? 0 : 1] : item.name;
      // a parallel step's answered question folds to "<label> · <tool>: allowed" (D11)
      const folded = who && (answer === "allowed" || answer === "denied") ? `${who} · ${item.name}: ${answer}${answer === "allowed" && item.status === "failed" ? ", failed" : ""}` : undefined;
      if (folded)
        return (
          <Flex align="baseline" gap="2" color={item.status === "failed" || answer === "denied" ? "diff.removed.fg" : "fg.muted"} fontSize={textPx(12)} minW="0" lineHeight={textPx(20)} title={`${item.name}: ${item.summary}`}>
            <Box flexShrink={0} display="inline-flex" alignSelf="center" color="fg.subtle">
              {TOOL_ICONS[item.name] ?? <IconAgent size={13} />}
            </Box>
            <Text as="span" flexShrink={0}>
              {folded}
            </Text>
            <Text as="span" fontFamily="mono" fontSize={textPx(11.5)} color="fg.subtle" truncate minW="0">
              {item.name === "Bash" ? item.summary : <PathText path={item.summary} linkOf={linkOf} />}
            </Text>
          </Flex>
        );
      return (
        <Flex align="baseline" gap="2" color={item.status === "failed" ? "diff.removed.fg" : "fg.muted"} fontSize={textPx(12)} minW="0" lineHeight={textPx(20)} title={`${item.name}: ${item.summary}`}>
          <Box flexShrink={0} display="inline-flex" alignSelf="center" color="fg.subtle">
            {item.status === "running" ? <Spinner size="xs" /> : (TOOL_ICONS[item.name] ?? <IconAgent size={13} />)}
          </Box>
          <Text as="span" flexShrink={0}>
            {verb}
          </Text>
          <Text as="span" fontFamily="mono" fontSize={textPx(11.5)} truncate minW="0">
            {item.name === "Bash" ? item.summary : <PathText path={item.summary} linkOf={linkOf} />}
          </Text>
          {(answer === "allowed" || answer === "denied" || item.status === "failed") && (
            <Text as="span" flexShrink={0} color={answer === "denied" ? "diff.removed.fg" : undefined}>
              {answer === "denied" ? "· denied by you" : answer === "allowed" ? `· allowed by you${item.status === "failed" ? ", failed" : ""}` : "· failed"}
            </Text>
          )}
        </Flex>
      );
    }
    case "file":
      return (
        <Flex align="baseline" gap="2" color="fg.muted" fontSize={textPx(12)} minW="0">
          <Box flexShrink={0} display="inline-flex" alignSelf="center">
            <IconFile size={13} />
          </Box>
          <Text as="span" flexShrink={0}>
            Changed
          </Text>
          <Text as="span" fontFamily="mono" fontSize={textPx(11.5)} truncate minW="0">
            <PathText path={item.path} linkOf={linkOf} />
          </Text>
        </Flex>
      );
    case "contracts":
      return <ContractsCard item={item} readOnly={readOnly} />;
    case "permission":
      return <PermissionCard item={item} readOnly={readOnly} who={who} />;
    case "end":
      return (
        <Flex align="center" gap="2" color={item.ok || item.stopped ? "fg.subtle" : "diff.removed.fg"} fontSize={textPx(11.5)} borderTopWidth="1px" borderColor="border.muted" pt="2">
          {item.ok && <IconCheck size={12} />}
          <Text as="span" whiteSpace="pre-wrap">
            {item.plan ? "Plan ready" : item.stopped ? "Stopped" : item.ok ? "Done" : `Didn't finish: ${item.text ?? "unknown error"}`}
            {item.ms !== undefined && ` · ${formatMs(item.ms)}`}
            {!!item.costUsd && ` · $${item.costUsd.toFixed(item.costUsd < 0.1 ? 3 : 2)}`}
          </Text>
        </Flex>
      );
    case "plan":
      return <PlanCard item={item} active={false} linkOf={linkOf} />;
    case "loop":
      return <LoopDivider item={item} />;
    case "checkpoint":
      return <ChatCheckpoint item={item} readOnly={readOnly} />;
    case "parallel":
      return null;
    case "error":
      return (
        <Bubble tone="error">
          <Flex align="flex-start" gap="2">
            <Box pt="1" flexShrink={0}>
              <IconWarning size={14} />
            </Box>
            <Text whiteSpace="pre-wrap" minW="0" css={{ overflowWrap: "anywhere" }}>
              {item.text}
            </Text>
          </Flex>
        </Bubble>
      );
  }
}

const formatMs = (ms: number) => (ms < 60_000 ? `${Math.max(1, Math.round(ms / 1000))}s` : `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`);

/** A question Claude asks before running a tool: Allow / Deny while it waits, then what was answered. */
export function PermissionCard({ item, readOnly, who }: { item: Extract<AgentItem, { kind: "permission" }>; readOnly?: boolean; who?: string }) {
  const { answer } = useAgent.getState();
  const waiting = item.state === "waiting" && !readOnly;
  if (item.questions) return waiting ? <QuestionCard key={item.id} item={item} who={who ?? aiName()} /> : <AnsweredCard item={item} />;
  // as it will run: invisible and reordering characters shown as markers
  const shown = reveal(item.input);
  return (
    <Box w="full" borderWidth="1px" borderColor={waiting ? "border.emphasized" : "border.muted"} className="pv-cut pv-cut--lg" p={waiting ? "4" : "3"} bg="bg.panel" data-permission={item.state}>
      <Flex align="center" gap="2.5" mb={waiting ? "3" : "1.5"} color={waiting ? "fg" : "fg.muted"}>
        <Box display="inline-flex" flexShrink={0} color={waiting ? "diff.changed.fg" : undefined}>
          <IconPermission size={waiting ? 18 : 14} />
        </Box>
        <Text fontWeight={waiting ? "semibold" : "medium"} minW="0">{item.local ? (waiting ? `${item.summary}?` : `${item.summary}: ${item.state === "allowed" ? "allowed" : "skipped"}`) : waiting ? `${who ?? aiName()} wants to use ${item.tool}` : `${who ? `${who} · ` : ""}${item.tool}: ${item.state === "allowed" ? "allowed" : "denied"}`}</Text>
      </Flex>
      {/* everything that would run, never clipped: scrolls when long */}
      {waiting && item.summary !== item.input && (
        <Text color="fg.muted" mb="1.5" css={{ overflowWrap: "anywhere" }}>
          {item.local ? `Tests are code, and ${aiName()} may just have changed them. Running these files:` : item.summary}
        </Text>
      )}
      <Box
        as="pre"
        fontFamily="code"
        fontSize={textPx(12.5)}
        lineHeight={textPx(19)}
        color={waiting ? "fg" : "fg.muted"}
        whiteSpace="pre-wrap"
        css={{ overflowWrap: "anywhere" }}
        maxH={waiting ? "240px" : "3lh"}
        overflowY={waiting ? "auto" : "hidden"}
        bg={waiting ? "bg.muted" : undefined}
        rounded="10px"
        px={waiting ? "3" : undefined}
        py={waiting ? "2.5" : undefined}
        aria-label={`What ${item.tool} would run`}
      >
        {shown.parts.map((p, i) =>
          "text" in p ? (
            p.text
          ) : (
            <Box as="mark" key={i} title={p.title} bg="diff.removed.subtle" color="diff.removed.fg" rounded="2px" px="0.5">
              {p.hidden}
            </Box>
          ),
        )}
      </Box>
      {waiting && shown.lines > 1 && (
        <Text fontSize={textPx(11)} color="fg.subtle" mt="1">
          {shown.lines} lines
        </Text>
      )}
      {waiting && shown.hidden > 0 && (
        <Text fontSize={textPx(11)} color="diff.removed.fg" mt="1.5">
          This contains {shown.hidden} hidden {shown.hidden === 1 ? "character" : "characters"} (marked) that can change how it looks from what it does. Deny unless you expected them.
        </Text>
      )}
      {item.blockedPath && waiting && (
        <Text fontSize={textPx(11)} color="fg.subtle" mt="1.5">
          Outside the project: {item.blockedPath}
        </Text>
      )}
      {!!item.truncated && waiting && (
        <Text fontSize={textPx(11)} color="diff.removed.fg" mt="1.5">
          {item.truncated.toLocaleString()} more characters aren't shown. Deny unless you know what this is.
        </Text>
      )}
      {waiting && (
        <Flex gap="2" mt="3" wrap="wrap">
          <Button size="sm" px="5" colorPalette="accent" onClick={() => void answer(item.id, true)}>
            {item.local ? "Run them" : "Allow"}
          </Button>
          {item.local && (
            <Button size="sm" px="5" variant="subtle" onClick={() => void answer(item.id, true, true)}>
              Always in this project
            </Button>
          )}
          {item.always && (
            <Button size="sm" px="5" variant="subtle" onClick={() => void answer(item.id, true, true)}>
              {alwaysLabel(item.always)}
            </Button>
          )}
          <Button size="sm" px="5" variant="subtle" onClick={() => void answer(item.id, false)}>
            {item.local ? "Not now" : "Deny"}
          </Button>
        </Flex>
      )}
      {waiting && item.always && (
        <Text fontSize={textPx(11)} color="fg.subtle" mt="1.5" css={{ overflowWrap: "anywhere" }}>
          {alwaysLabel(item.always)} allows <Text as="span" fontFamily="mono">{item.always.rules.join(", ")}</Text>
        </Text>
      )}
      {waiting && item.freeReply && <DenyWith id={item.id} />}
    </Box>
  );
}

/** No, and what to do instead: goes back with the refusal, so the turn goes on from it. */
function DenyWith({ id }: { id: string }) {
  const [text, setText] = useState("");
  const said = text.trim();
  return (
    <chakra.form display="flex" gap="2" mt="2.5" onSubmit={(e) => { e.preventDefault(); if (said) void useAgent.getState().answer(id, false, false, `The user said no, and: ${said}`); }} onContextMenu={(e) => { if ((e.target as HTMLElement).closest("input")) e.stopPropagation(); }}>
      <AnswerInput aria-label="No, do this instead" placeholder="Or say what to do instead" flex="1" minW="0" py="1" fontSize={textPx(12.5)} value={text} onChange={(e) => setText(e.currentTarget.value)} />
      {said && <Button type="submit" size="sm" variant="subtle">Deny and send</Button>}
    </chakra.form>
  );
}

/** A ref's menu: an element's own while the diagram has it, else its place; `last` after it. */
function refEntries(r: AgentRef, last: MenuEntry[]): MenuEntry[] {
  const snap = useExplorer.getState().snapshot;
  const live = !!snap && (r.id.startsWith("dir:") || !!snap.nodes[r.id]) && snap.diff?.nodes[r.id] !== "removed";
  const where = whereOf(r);
  return live && !r.lines
    ? elementMenu(r.id, { destructive: last })
    : groups(
        r.path ? [{ type: "item", value: "open", label: "Open in Code", onSelect: () => (useExplorer.getState().setViewMode("code"), openCode({ file: r.path!, line: r.lines?.[0] ?? 1 })) }] : [],
        [{ type: "item", value: "copy", label: "Copy path:lines", onSelect: () => copyText(where ?? r.label, "the place") }],
        last,
      );
}
const whereOf = (r: AgentRef) => (r.lines ? `${r.path}:${r.lines[0]}${r.lines[1] !== r.lines[0] ? `-${r.lines[1]}` : ""}` : r.path);

/** An element of the diagram attached to a message: its name, and where (hover: file and lines). */
function RefChip({ r, onRemove, linkable }: { r: AgentRef; onRemove?: () => void; linkable?: boolean }) {
  const where = whereOf(r);
  // still on the diagram's snapshot (not deleted since): a click shows it
  const live = useExplorer((s) => !!s.snapshot && (r.id.startsWith("dir:") || !!s.snapshot.nodes[r.id]) && s.snapshot.diff?.nodes[r.id] !== "removed");
  return (
    <Flex
      as="span"
      align="center"
      gap="1"
      maxW="100%"
      h="22px"
      pl="2"
      pr={onRemove ? "0.5" : "2"}
      rounded="l1"
      bg="bg.subtle"
      color="fg"
      borderWidth="1px"
      borderColor="border.muted"
      fontSize={textPx(11.5)}
      title={`${r.kind}: ${where}`}
      // before the mention inside (its element menu): the chip's own, with Don't attach
      onContextMenuCapture={(e) => {
        openMenu(e, () => refEntries(r, onRemove ? [{ type: "item", value: "detach", label: "Don't attach", onSelect: onRemove }] : []), r.label);
      }}
    >
      <Text as="span" fontFamily="mono" truncate minW="0">
        {linkable && live ? <Mention id={r.id}>{r.label}</Mention> : r.label}
      </Text>
      {onRemove && <ActionIconButton label={`Don't attach ${r.label}`} icon={<IconClose />} size="2xs" minW="18px" h="18px" color="fg.subtle" onClick={onRemove} />}
    </Flex>
  );
}

const POINTED_NOUN: Record<Pointed["how"], string> = { lines: "The lines selected in the code", selection: "What you have selected", file: "The file you have open" };

/** The chip's menu: on or off, then what it stands for. */
export function pointedEntries(refs: readonly AgentRef[], on: boolean): MenuEntry[] {
  const flip: MenuEntry = { type: "item", value: "include", label: on ? "Don't include it" : "Include it", icon: on ? <IconClose size={I} /> : <IconPlus size={I} />, onSelect: () => useAgent.getState().setIncludePointed(!on) };
  return groups([flip], refs.length === 1 ? refEntries(refs[0]!, []) : [{ type: "item", value: "copy", label: "Copy their paths", onSelect: () => copyText(refs.map((r) => whereOf(r) ?? r.label).join("\n"), "the paths") }]);
}

/**
 * What's pointed at (lib/pointed.ts), offered over the message box: one press includes it with every
 * message from then on, another leaves it out. On or off is kept; what it names follows what you have
 * open or selected. Nothing it names is sent while it's off.
 */
function PointedChip() {
  const pointed = usePointed();
  const attached = useAgent((s) => s.refs);
  const on = useAgent((s) => s.includePointed);
  const refs = useMemo(() => pointed?.refs.filter((r) => !attached.some((a) => a.id === r.id)) ?? [], [pointed, attached]);
  if (!pointed || !refs.length) return null;
  const shown = refs.slice(0, 3).map((r) => r.label).join(", ");
  const more = refs.length - 3;
  return (
    <button
      type="button"
      className="pv-include pv-cut pv-cut--sm"
      data-include={pointed.how}
      data-menu=""
      aria-pressed={on}
      title={`${POINTED_NOUN[pointed.how]}${on ? " goes with your messages. Press to leave it out." : " isn't sent. Press to include it with your messages."}\n${refs.slice(0, 12).map(whereOf).join("\n")}${pointed.cut ? `\nOnly the first ${SELECTION_MAX} selected` : ""}`}
      // a mouse press leaves the focus in the message box: typing goes on
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => useAgent.getState().setIncludePointed(!on)}
      onContextMenu={(e) => openMenu(e, () => pointedEntries(refs, on), shown)}
    >
      {on ? <IconCheck size={13} aria-hidden /> : <IconPlus size={13} aria-hidden />}
      <span>{on ? "Included" : "Include"}</span>
      <span className="pv-include__what">{shown}</span>
      {more > 0 && <span>+{more} more</span>}
    </button>
  );
}

/** A checkpoint in the conversation: while it waits it is asked over the message box, unless it was put aside. */
function ChatCheckpoint({ item, readOnly }: { item: Extract<AgentItem, { kind: "checkpoint" }>; readOnly?: boolean }) {
  const aside = useAskLater((s) => s.id === item.id);
  return <CheckpointCard item={item} readOnly={readOnly} below={!aside} />;
}

/** What's written and not sent, while the box moves between the panel and dock mode. */
let unsent = "";

/**
 * The message box: Enter sends, Shift+Enter a new line; Stop while Claude works. Mode, Agent and "…" under it
 * (they keep the box where it was). `lite`: the floating box alone (ClaudeLite.tsx), `small` while it's at rest.
 */
export function Composer({ lite }: { lite?: { small: boolean; tail: ReactNode } }) {
  const running = useAgent((s) => s.running);
  const looping = useLoopHere();
  const busy = running || looping;
  const followError = useAgent((s) => s.followError);
  const follows = useExplorer((s) => !!s.snapshot && !isComparison(s.snapshot) && !s.snapshot.commit);
  const refs = useAgent((s) => s.refs);
  const pointed = usePointed();
  const included = useAgent((s) => s.includePointed);
  const focusToken = useAgent((s) => s.focusToken);
  const allowBypass = useAgent((s) => s.allowBypass);
  const engine = useEngine() ?? "claude";
  const isClaude = engine === "claude";
  const several = useAssistants((s) => s.on.length > 1);
  const ai = nameOf(engine);
  const mode = modeFor(useAgent((s) => s.mode), engine);
  const revising = useAgent((s) => s.revising);
  const insert = useAgent((s) => s.insert);
  const armedGraph = useLoop((s) => s.armedGraph);
  const files = useAgent((s) => s.files);
  const reading = useAgent((s) => s.filesReading);
  // Claude asks something and waits: a message typed now answers it
  const question = useAgent((s) => (s.running ? replyable(s.items) : undefined));
  // a flow waits for a decision: what's written answers it (dock mode has the question in a bubble)
  const flowAsk = useFlowAsk();
  const ask = lite ? undefined : flowAsk;
  const decides = ask?.item.kind === "checkpoint" ? ask.item.id : undefined;
  const background = useAgent(onlyBackground) && !looping;
  const { send, stop, detach, setMode, enqueue } = useAgent.getState();
  // text put in from elsewhere (a skill's Use): taken once — when the box mounts with it (it was
  // put in from the Library page), or by its number while the box is there — then cleared
  const [text, setText] = useState(() => (insert && unsent && !unsent.endsWith(" ") ? `${unsent} ${insert.text}` : `${unsent}${insert?.text ?? ""}`));
  const [taken, setTaken] = useState(insert?.n ?? 0);
  if (insert && insert.n !== taken) {
    setTaken(insert.n);
    setText((t) => (t && !t.endsWith(" ") ? `${t} ${insert.text}` : `${t}${insert.text}`));
  }
  useEffect(() => {
    if (insert) useAgent.setState({ insert: undefined });
  }, [insert]);
  useEffect(() => {
    unsent = text;
  }, [text]);
  const box = useRef<HTMLTextAreaElement>(null);
  // "/" lists the commands (Claude Code's; with another assistant the app's own) and the skills (the `/word` at the caret), until Esc or a pick
  const [caret, setCaret] = useState(0);
  const [slashActive, setSlashActive] = useState(0);
  const [slashClosed, setSlashClosed] = useState<number>();
  const root = useExplorer((s) => s.snapshot?.rootDir);
  const lib = useLibrary((s) => s.lib);
  const libLoading = useLibrary((s) => s.loading);
  const skillsOff = useAgent((s) => s.skillsOff);
  const mcpCommands = useMcp((s) => (root ? s.commands[root] : undefined));
  const mcpAsking = useMcp((s) => s.asking);
  const mcpToAsk = useMcp((s) => s.root === root && claudeHasServers(s.list));
  const slash = slashQuery(text, caret);
  const slashOpen = !!slash && slashClosed !== slash.start;
  const slashList = slashOpen ? slashItems(slash!, lib?.skills ?? [], skillsOff, { commands: isClaude ? mcpCommands : undefined, ask: !isClaude ? undefined : mcpAsking ? "asking" : mcpToAsk ? "ask" : undefined }, isClaude) : [];
  useEffect(() => {
    if (slashOpen && root) void useLibrary.getState().load(root);
  }, [slashOpen, root]);
  const pickSlash = (it: SlashItem, write = false) => {
    if (!slash) return;
    if (it.ask) {
      if (it.ask === "ask" && root) void useMcp.getState().ask(root).then((e) => e && useExplorer.getState().notify(e));
      return;
    }
    const name = slashName(it);
    // a command with nothing to add runs at once (Tab only writes it)
    if (it.command && !write && runsAtOnce(it.command) && !text.slice(caret).trim()) {
      submit(`/${name}`);
      return;
    }
    const next = applySkill(text, slash.start, caret, name);
    setText(next.text);
    setCaret(next.caret);
    setSlashActive(0);
    requestAnimationFrame(() => box.current?.setSelectionRange(next.caret, next.caret));
  };
  // something was attached from the diagram, or text put in: the box takes the focus, ready for the
  // question, the caret after the text (typing goes on from there)
  useEffect(() => {
    const el = box.current;
    if (!focusToken || !el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, [focusToken]);
  const ready = (!!text.trim() || files.length > 0) && !reading;
  const submit = (message = text) => {
    if (!ready) return;
    const built = commandOf(message, isClaude);
    if (built?.command.kind === "app") {
      // /help: the list itself, with everything in it
      const next = built.command.name === "help" ? "/" : runAppCommand(built, busy).keep ? message : "";
      setText(next);
      setCaret(next.length);
      setSlashActive(0);
      setSlashClosed(undefined);
      return;
    }
    // what's attached stays for the next message
    if (decides && message.trim() && !built) {
      answerCheckpoint(decides, false, message.trim());
      setText("");
      return;
    }
    const report = isClaude && goesAlone(message);
    // sent: the floating box gives the focus back, so it can shrink once Claude is done
    if (lite) box.current?.blur();
    // Claude is working: the message waits in the queue (sent when the turn ends, or now by Send now)
    if (busy) {
      // …unless it's Claude that waits: then what's typed is the answer (files go in a message of their own)
      if (question && !files.length && !built) {
        void useAgent.getState().answer(question.id, true, false, replyMessage(message.trim()));
        setText("");
        return;
      }
      const behind = onlyBackground(useAgent.getState());
      enqueue(message, report ? [] : files, report ? [] : useAgent.getState().takeRefs());
      if (files.length && !report) useAgent.setState({ files: [] });
      setText("");
      // Claude has answered and only a background command holds the turn: it ends, and this goes now
      const mine = useAgent.getState().queue?.at(-1);
      if (behind && !looping && mine) void useAgent.getState().sendQueuedNow(mine.id);
      return;
    }
    if (armedGraph && !report) void runGraph(armedGraph, withRefs(message, useAgent.getState().takeRefs()));
    else void send(message, report ? {} : { refs: useAgent.getState().takeRefs() });
    setText("");
  };
  const offered = modesOffered(allowBypass, mode, engine);
  const cycleMode = () => setMode(offered[(offered.indexOf(mode) + 1) % offered.length]!);
  const next = useAgent((s) => suggestionShown(s, { text, engine, taken: busy || !!question || !!decides || (revising && mode === "plan"), attached: refs.length > 0 || files.length > 0, small: !!lite?.small }));
  /** The suggestion becomes what's written: to change, or to send. */
  const takeNext = () => {
    if (!next) return;
    setText(next);
    setCaret(next.length);
    requestAnimationFrame(() => {
      box.current?.focus();
      box.current?.setSelectionRange(next.length, next.length);
    });
  };
  const leaveNext = () => useAgent.setState({ suggestion: undefined });
  const placeholder = next ? next : lite?.small ? `Ask ${ai}` : question
    ? "Answer in your own words…"
    : decides
    ? "What should change?"
    : busy && !background
    ? "Write the next message…"
    : revising && mode === "plan"
      ? "What should change in the plan?"
      : refs.length || files.length || (included && pointed && pointed.how !== "file")
        ? `What should ${ai} do with these?`
        : sayAs(MODE_PLACEHOLDER[mode], engine);
  const context = (
    <>
      {/* (an answer to Claude's question goes alone) */}
      {!question && !decides && <PointedChip />}
      {isClaude && <McpAsk />}
      {!lite && (followError || !follows) && (
        <Text fontSize={textPx(11)} color="fg.subtle" mb="2">
          {followError ? `The diagram couldn't follow the last edits: ${followError}` : `The diagram follows ${ai}'s edits in the working tree; open it to watch them land.`}
        </Text>
      )}
      <ComposerFiles />
      {refs.length > 0 && (
        <Flex gap="1" wrap="wrap" mb="2" aria-label="Attached from the diagram">
          {refs.map((r) => (
            <RefChip key={r.id} r={r} linkable onRemove={() => detach(r.id)} />
          ))}
        </Flex>
      )}
      {mode === "bypass" && (
        <Text mb="2" fontSize={textPx(11.5)} color="red.fg" role="note">
          Bypass permissions: {ai} edits and runs commands without asking you.
        </Text>
      )}
      {armedGraph && (
        <Flex align="flex-start" gap="1.5" mb="2" pl="2" pr="0.5" py="0.5" rounded="l1" bg="bg.subtle" borderWidth="1px" borderColor="border.muted" fontSize={textPx(11.5)} role="group" aria-label="Flow armed">
          <Box pt="1">
            <IconFlows size={12} />
          </Box>
          {/* the disclosure (A19): wraps, never truncated */}
          <Text as="span" flex="1" py="0.5" data-testid="armed-loop">
            {armedChip(armedGraph, mode)}
          </Text>
          <ActionIconButton label="Don't run the flow" icon={<IconClose />} size="2xs" minW="18px" h="18px" color="fg.subtle" disabled={looping} onClick={() => useLoop.getState().armGraph(undefined)} />
        </Flex>
      )}
    </>
  );
  const message = (
    <Box position="relative">
      {slashOpen && <SlashList items={slashList} active={Math.min(slashActive, Math.max(0, slashList.length - 1))} off={skillsOff} loading={libLoading && !lib} onPick={pickSlash} onHover={setSlashActive} />}
      <Flex className={lite ? "pv-composer pv-cut pv-lite__pill" : "pv-composer pv-cut"} align="flex-end" gap="1" {...(lite ? {} : { p: "6px", pl: "8px" })} borderWidth="1px" borderColor="border.emphasized" bg="bg.panel" boxShadow="0 4px 16px -8px rgb(0 0 0 / 0.25)" _focusWithin={{ borderColor: "accent.solid" }}
        // a press on the icon or the box's edge is a press on the box
        onMouseDown={(e) => {
          if (e.button !== 0 || (e.target as HTMLElement).closest("button, textarea")) return;
          e.preventDefault();
          box.current?.focus();
        }}
      >
        {lite?.small ? (
          <Flex w="36px" h="36px" flexShrink={0} align="center" justify="center" color="accent.fg" aria-hidden>
            <IconAgent size={17} />
          </Flex>
        ) : (
          <AttachButton />
        )}
        <chakra.textarea
          ref={box}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setCaret(e.target.selectionStart);
            setSlashActive(0);
          }}
          onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
          // a pasted screenshot or copied file is attached (text pastes as usual)
          onPaste={(e) => {
            const pasted = filesOf(e.clipboardData);
            if (!pasted.length) return;
            e.preventDefault();
            void useAgent.getState().addFiles(pasted);
          }}
          aria-controls={slashOpen ? "pv-slash-skills" : undefined}
          aria-activedescendant={slashOpen && slashList.length ? `pv-slash-${Math.min(slashActive, slashList.length - 1)}` : undefined}
          onKeyDown={(e) => {
            // the list has the keys while it's open
            if (slashOpen) {
              const n = slashList.length;
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                if (n) setSlashActive((i) => (Math.min(i, n - 1) + (e.key === "ArrowDown" ? 1 : n - 1)) % n);
                return;
              }
              if ((e.key === "Enter" || e.key === "Tab") && !e.shiftKey && n && !e.nativeEvent.isComposing) {
                e.preventDefault();
                pickSlash(slashList[Math.min(slashActive, n - 1)]!, e.key === "Tab");
                return;
              }
              if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                setSlashClosed(slash!.start);
                return;
              }
            }
            if (next && e.key === "Tab" && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              takeNext();
            } else if (next && e.key === "Escape") {
              // (Tab then leaves the box again)
              e.preventDefault();
              e.stopPropagation();
              leaveNext();
            } else if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              submit();
            } else if (e.key === "." && (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey) {
              e.preventDefault();
              if (!busy) cycleMode();
            }
          }}
          placeholder={placeholder}
          aria-label={`Message to ${ai}`}
          aria-description={next ? `Suggested: ${next}. Tab writes it here, Escape dismisses it.` : undefined}
          data-ai-box=""
          rows={1}
          flex="1"
          minW="0"
          minH="36px"
          maxH="200px"
          px="1"
          // one line is as tall as the buttons beside it at every text size, so it's centred on them
          py={`max(2px, calc((36px - ${textPx(22)}) / 2))`}
          resize="none"
          border="0"
          outline="none"
          bg="transparent"
          fontSize={textPx(14)}
          lineHeight={textPx(22)}
          _placeholder={{ color: "fg.subtle", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}
          // grows with what's written, up to maxH
          css={{ fieldSizing: "content" }}
        />
        {next && (
          <button type="button" className="pv-next" data-menu="" aria-label="Use the suggestion (Tab)" title={`${next}\nTab writes it here, Esc dismisses it`} onMouseDown={(e) => e.preventDefault()} onClick={takeNext} onContextMenu={(e) => openMenu(e, () => suggestionMenu(next, takeNext, leaveNext), next)}>
            Tab
          </button>
        )}
        {busy && ready && <ActionIconButton label={background ? "Send (Enter)" : "Add to the queue (Enter)"} icon={<IconArrowUp />} {...BOX_BUTTON} variant="subtle" onClick={() => submit()} />}
        {busy ? (
          <ActionIconButton label={looping ? "Stop flow" : background ? "Stop the background command" : "Stop"} icon={<IconStop />} {...BOX_BUTTON} variant="solid" bg="fg" color="bg.panel" onClick={() => void (looping ? stopLoop() : stop())} />
        ) : lite?.small && !ready ? null : (
          <ActionIconButton label="Send (Enter)" icon={<IconArrowUp />} {...BOX_BUTTON} variant="solid" colorPalette="accent" disabled={!ready} onClick={() => submit()} />
        )}
        {!lite?.small && lite?.tail}
      </Flex>
    </Box>
  );
  if (lite)
    return (
      <>
        <Announcer />
        {!lite.small && <div className="pv-lite__extras">{context}</div>}
        {message}
      </>
    );
  return (
    <Box data-message-box="" flexShrink={0} w="full" maxW="792px" mx="auto" px="4" pt="2.5" pb="3" position="relative">
      <Announcer />
      <TasksStrip />
      {ask && <FlowAskCard key={ask.item.id} ask={ask} text={text} taken={() => setText("")} permission={ask.item.kind === "permission" && <PermissionCard item={ask.item} {...(ask.who ? { who: ask.who } : {})} />} />}
      {context}
      {message}
      {/* each as wide as its words; the agent's name gives way first (messageRow.css) */}
      <div className="pv-mrow-at">
        <div className="pv-mrow" data-several={several || undefined}>
          <Box className="pv-mrow__mode" title={`${MODE_LABEL[mode]}: ${modeHint(mode, engine)} (${keyHint("modeCycle")} cycles the modes)`} data-mode={mode}>
            <Select size="xs" variant="plain" label="Mode" fit value={mode} disabled={busy} onValueChange={(v) => setMode(v as AgentMode)} options={offered.map((m) => ({ value: m, label: MODE_LABEL[m], group: m === "ask" || m === "plan" ? "Look" : "Change" }))} />
          </Box>
          <AssistantPicker disabled={busy} />
          <AgentPicker disabled={busy} />
          <EffortPicker disabled={busy} />
          <span className="pv-mrow__space" />
          <FlowsMenu disabled={busy} />
          <UsageButton />
          <MoreOptions disabled={busy} />
        </div>
      </div>
    </Box>
  );
}

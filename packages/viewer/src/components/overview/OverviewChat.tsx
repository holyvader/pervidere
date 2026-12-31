import { ActionIconButton, Box, Button, EmptyState, Flex, Select, StateDot, Textarea, textPx } from "@pervidere/design-system";
import { IconArrowUp, IconPlus, IconStop } from "@pervidere/design-system/icons";
import type { AgentEngine, AgentMode } from "@pervidere/schema";
import { type KeyboardEvent, type ReactNode, type RefObject, useMemo, useRef, useState } from "react";
import { aiName, currentEngine, MODE_LABEL, modeFor, modeHint, modesOffered, sendTo, threadHooks, useAgent, useAiName } from "../../lib/agent.ts";
import { nameOf } from "../../lib/assistants.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { chatDetail, lastWords, type OverviewCard, type OverviewUnit, pickUnit, setDraft, useOverview } from "../../lib/overview.ts";
import { useOverviewChanges } from "../../lib/overviewChanges.ts";
import { activityOfThread, activityWord } from "../../lib/projectsPanel.ts";
import { replyable, replyMessage } from "../../lib/questions.ts";
import { createThread, threadsWithState } from "../../lib/threads.ts";
import { useWheelScrollX } from "../../lib/wheelScroll.ts";
import { useExplorer } from "../../store.ts";
import { ConversationView } from "../agent/AgentPanel.tsx";
import { BOX_BUTTON } from "../agent/boxButton.ts";
import { ChatAt, type ChatPlace } from "../agent/chatAt.ts";
import { AssistantSelect } from "../agent/ComposerControls.tsx";
import "../agent/messageRow.css";
import "../tabs.css";
import { openChatThere } from "./overviewActions.ts";
import { isUnopened, Unopened } from "./OverviewChanges.tsx";
import { chatAiName, chatKeyOf, chatRoot, type ChatKey, useChat, useChatEngine, useReadChat } from "./overviewChats.ts";
import { chatTabMenu, ticketChatMenu } from "./overviewMenus.tsx";

/*
 * The side panel's Chat: a project's chats, answered and written to from here while another project is the
 * open one. The conversation is the assistant panel's own (ConversationView, told whose chat it is through
 * ChatAt). A ticket lists its projects' chats, and one message goes to the ones picked under To.
 */

/** The one frame every message is written in here: the field, then what goes with it. Enter sends. */
function MessageFrame({ box, label, placeholder, value, onChange, onSend, children }: { box: RefObject<HTMLTextAreaElement | null>; label: string; placeholder: string; value: string; onChange: (text: string) => void; onSend: () => void; children: ReactNode }) {
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
    e.preventDefault();
    onSend();
  };
  return (
    <Flex className="pv-composer pv-cut" direction="column" borderWidth="1px" borderColor="border.emphasized" bg="bg.panel" _focusWithin={{ borderColor: "accent.solid" }}>
      <Box px="2.5" pt="1.5">
        <Textarea ref={box} aria-label={label} placeholder={placeholder} value={value} rows={1} onChange={(e) => onChange(e.target.value)} onKeyDown={onKey} minH="36px" maxH="180px" px="1" py="7px" resize="none" border="0" outline="none" bg="transparent" fontSize="body" lineHeight={textPx(22)} _placeholder={{ color: "fg.subtle" }} css={{ fieldSizing: "content" }} />
      </Box>
      <div className="pv-mrow-at">
        <div className="pv-mrow">{children}</div>
      </div>
    </Flex>
  );
}

export function ProjectChat({ card }: { card: OverviewCard }) {
  const { row } = card;
  const root = chatRoot(row);
  const chosen = useOverview((s) => s.chat[root]);
  const threads = threadsWithState(root);
  const key: ChatKey = !row.thread && chosen && threads.some((t) => t.rec.id === chosen) ? { root, thread: chosen } : chatKeyOf(row);
  const unopened = isUnopened(useOverviewChanges((s) => s.byDir[card.key]));
  useReadChat(row.dir, key, !unopened);
  if (unopened) return <Unopened card={card} what="Open it to talk to an assistant there." />;
  return (
    <div className="pv-ov__pane" data-overview-chat={key.thread}>
      {!row.thread && <ChatTabs card={card} current={key} threads={threads} />}
      <OneChat key={`${key.root}\n${key.thread}`} card={card} at={key} />
    </div>
  );
}

function ChatTabs({ card, current, threads }: { card: OverviewCard; current: ChatKey; threads: ReturnType<typeof threadsWithState> }) {
  const strip = useRef<HTMLDivElement>(null);
  useWheelScrollX(strip);
  const { root } = current;
  const show = (id: string) => useOverview.setState((s) => ({ chat: { ...s.chat, [root]: id } }));
  const add = () =>
    void createThread(`Chat ${threads.length + 1}`, root)
      .then((t) => show(t.id))
      .catch((e: Error) => useExplorer.getState().notify(e.message, "failed"));
  const move = (e: KeyboardEvent<HTMLDivElement>) => {
    const by = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    const tabs = [...(strip.current?.querySelectorAll<HTMLElement>('[role="tab"]') ?? [])];
    const i = tabs.indexOf(document.activeElement as HTMLElement);
    if (!by || i < 0) return;
    e.preventDefault();
    tabs[(i + by + tabs.length) % tabs.length]!.focus();
  };
  return (
    <div className="pv-ov__chatbar">
      <div ref={strip} className="pv-tabstrip pv-threadtabs" role="tablist" aria-label={`Chats of ${card.name}`} onKeyDown={move}>
        {threads.map(({ rec, state, seen }) => (
          <button
            key={rec.id}
            type="button"
            role="tab"
            className="pv-line"
            aria-selected={rec.id === current.thread}
            tabIndex={rec.id === current.thread ? 0 : -1}
            data-chat={rec.id}
            data-menu=""
            onClick={() => show(rec.id)}
            onContextMenu={(e) => openMenu(e, () => chatTabMenu({ show: () => show(rec.id), working: state === "working" || state === "needs-input", stop: () => void useAgent.getState().stop({ root, thread: rec.id }), openThere: () => void openChatThere(card.row, rec.id), title: rec.title }), rec.title)}
          >
            <StateDot state={state} seen={seen} />
            <span>{rec.title.length > 18 ? `${rec.title.slice(0, 17)}…` : rec.title}</span>
          </button>
        ))}
      </div>
      <ActionIconButton label="New chat" icon={<IconPlus />} size="2xs" color="fg.subtle" onClick={add} />
    </div>
  );
}

function OneChat({ card, at }: { card: OverviewCard; at: ChatKey }) {
  const chat = useChat(at);
  const engine = useChatEngine(at);
  const allowBypass = useAgent((s) => s.allowBypass);
  const here = useAgent((s) => s.mode);
  const id = `${at.root}\n${at.thread}`;
  const text = useOverview((s) => s.draft[id] ?? "");
  const [own, setOwn] = useState<AgentMode>();
  const box = useRef<HTMLTextAreaElement>(null);
  const place = useMemo<ChatPlace>(
    () => ({
      ...at,
      compose: (more) => {
        setDraft(id, `${useOverview.getState().draft[id] ?? ""}${more}`);
        requestAnimationFrame(() => {
          box.current?.focus();
          box.current?.setSelectionRange(box.current.value.length, box.current.value.length);
        });
      },
      showFile: (path) => useOverview.setState({ tab: "changes", file: { dir: card.key, path: path.startsWith(`${card.key}/`) ? path.slice(card.key.length + 1) : path } }),
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [id, card.key],
  );
  if (!engine) return <EmptyState title="No assistant is on" description="Turn one on in Settings, under Plugins." />;
  const ai = nameOf(engine);
  const running = !!chat?.running;
  const mode = modeFor(own ?? threadHooks.mode(at.root) ?? here, engine);
  const question = running ? replyable(chat?.items ?? []) : undefined;
  const ready = !!text.trim();
  const send = () => {
    if (!ready) return;
    setDraft(id, "");
    if (question) void useAgent.getState().answer(question.id, true, false, replyMessage(text.trim()));
    else void sendTo(at, text.trim(), { mode, engine }).catch((e: Error) => (setDraft(id, text), useExplorer.getState().notify(e.message, "failed")));
  };
  return (
    <ChatAt.Provider value={place}>
      <ConversationView
        key={chat?.conversationId}
        items={chat?.items ?? []}
        draft={chat?.draft}
        running={running}
        lanes={chat?.lanes}
        queue={chat?.queue}
        checking={chat?.checking}
        answered={chat?.answered}
        background={chat?.background}
        startedAt={chat?.startedAt}
      />
      <div className="pv-ov__box">
        <MessageFrame box={box} label={`Message to ${ai} in ${card.name}`} placeholder={question ? "Answer in your own words…" : running ? "Write the next message…" : `Ask ${ai} in ${card.name}`} value={text} onChange={(v) => setDraft(id, v)} onSend={send}>
          <Box className="pv-mrow__mode" title={`${MODE_LABEL[mode]}: ${modeHint(mode, engine)}`} data-mode={mode}>
            <Select size="xs" variant="plain" label="Mode" fit value={mode} disabled={running} onValueChange={(v) => setOwn(v as AgentMode)} options={modesOffered(allowBypass, mode, engine).map((m) => ({ value: m, label: MODE_LABEL[m], group: m === "ask" || m === "plan" ? "Look" : "Change" }))} />
          </Box>
          <AssistantSelect value={engine} onChange={(e: AgentEngine) => threadHooks.update(at.root, at.thread, () => ({ pick: e }))} disabled={running} />
          <span className="pv-mrow__space" />
          {running && ready && <ActionIconButton label={question ? "Answer (Enter)" : "Add to the queue (Enter)"} icon={<IconArrowUp />} {...BOX_BUTTON} variant="subtle" onClick={send} />}
          {running ? (
            <ActionIconButton label="Stop" icon={<IconStop />} {...BOX_BUTTON} variant="solid" bg="fg" color="bg.panel" onClick={() => void useAgent.getState().stop(at)} />
          ) : (
            <ActionIconButton label="Send (Enter)" icon={<IconArrowUp />} {...BOX_BUTTON} variant="solid" colorPalette="accent" disabled={!ready} onClick={send} />
          )}
        </MessageFrame>
      </div>
    </ChatAt.Provider>
  );
}

/** A ticket's chats: each project's, and a message to several at once. */
export function TicketChats({ unit }: { unit: OverviewUnit }) {
  const ai = useAiName();
  const byDir = useOverviewChanges((s) => s.byDir);
  const text = useOverview((s) => s.draft[unit.key] ?? "");
  const only = useOverview((s) => s.only[unit.key]);
  const box = useRef<HTMLTextAreaElement>(null);
  const [error, setError] = useState<string>();
  const can = unit.cards.filter((c) => !isUnopened(byDir[c.key]) && !c.row.discarding);
  const to = can.filter((c) => !only || only.includes(c.key));
  const toggle = (c: OverviewCard) => useOverview.setState((s) => ({ only: { ...s.only, [unit.key]: to.includes(c) ? to.filter((x) => x !== c).map((x) => x.key) : [...to.map((x) => x.key), c.key] } }));
  const ready = !!text.trim() && to.length > 0;
  const send = () => {
    if (!ready) return;
    setDraft(unit.key, "");
    setError(undefined);
    // each in its own chat, with its project's own mode and assistant: one that can't take it doesn't hold the others
    for (const c of to) void sendTo(chatKeyOf(c.row), text.trim()).catch((e: Error) => setError(`${c.name}: ${e.message}`));
  };
  if (!currentEngine()) return <EmptyState title="No assistant is on" description="Turn one on in Settings, under Plugins." />;
  return (
    <div className="pv-ov__pane" data-overview-chats="">
      <div className="pv-ov__chats">
        {unit.cards.map((c) => (
          <ChatRow key={c.key} card={c} unopened={isUnopened(byDir[c.key])} />
        ))}
      </div>
      <div className="pv-ov__box">
        <div className="pv-ov__to" role="group" aria-label="To">
          To
          {can.map((c) => (
            <Button key={c.key} size="xs" variant={to.includes(c) ? "subtle" : "outline"} aria-pressed={to.includes(c)} data-to={c.key} onClick={() => toggle(c)}>
              {c.name}
            </Button>
          ))}
        </div>
        <MessageFrame box={box} label={`Message to ${plural(to.length)}`} placeholder={`Ask ${ai || aiName()} in ${plural(to.length)}`} value={text} onChange={(v) => setDraft(unit.key, v)} onSend={send}>
          <span className="pv-ov__dim">{error ?? "Each project keeps its own mode"}</span>
          <span className="pv-mrow__space" />
          <Button size="xs" colorPalette="accent" disabled={!ready} onClick={send} data-send-many="">
            Send to {to.length}
          </Button>
        </MessageFrame>
      </div>
    </div>
  );
}
const plural = (n: number) => `${n} ${n === 1 ? "project" : "projects"}`;

function ChatRow({ card, unopened }: { card: OverviewCard; unopened: boolean }) {
  const key = chatKeyOf(card.row);
  useReadChat(card.row.dir, key, !unopened, false);
  const chat = useChat(key);
  const t = threadsWithState(key.root).find((x) => x.rec.id === key.thread);
  const activity = card.row.activity ?? (t && activityOfThread(t.state, t.seen));
  const said = unopened ? "Not opened here yet" : chatDetail(chat?.items ?? [], activity) || lastWords(chat?.items ?? []) || "No messages yet";
  return (
    <button type="button" className="pv-ov__chatrow" data-chat-of={card.key} data-menu="" onClick={() => pickUnit(card.key, "chat")} onContextMenu={(e) => openMenu(e, () => ticketChatMenu(card), card.name)}>
      <div className="pv-ov__l1">
        <StateDot state={t?.state ?? "idle"} seen={t?.seen} />
        <span className="pv-ov__name">{card.name}</span>
        <span className="pv-ov__dim">{chatAiName(key)}</span>
        <span className="pv-ov__end pv-ov__dim">{activityWord({ ...card.row, activity })}</span>
      </div>
      <div className="pv-ov__l2">
        <span className="pv-ov__said">{said}</span>
      </div>
    </button>
  );
}

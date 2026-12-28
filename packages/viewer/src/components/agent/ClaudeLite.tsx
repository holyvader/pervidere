import { nameOf, TOOL_NAME, toolStatus } from "../../lib/assistants.ts";
import { ActionIconButton, Box, Button, chakra, EASE, Flex, motionMs, Spinner, Text, textPx } from "@pervidere/design-system";
import { IconClose, IconDetailsOpen, IconPermission, IconQueued } from "@pervidere/design-system/icons";
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { type AgentItem, aiName, onlyBackground, type QueuedMessage, useAgent, useAiName, useEngine } from "../../lib/agent.ts";
import { useLoopHere } from "../../lib/agentLoop.ts";
import { requestMark } from "../../lib/chatLinks.ts";
import { openChatRequest, useProjectRemote } from "../../lib/chatRemote.ts";
import { LITE_ATTR, openClassic, useLite } from "../../lib/claudeLite.ts";
import { openAllChanges } from "../../lib/compareDialog.ts";
import { conversationEntries, requestCards, stepText } from "../../lib/conversationGroups.ts";
import { useGitStatus } from "../../lib/gitStatus.ts";
import { bubbleLife, feedBubbles, LITE_FADE_MS, LITE_MAX, type LiteBubble, type LiteFeed, type LiteQuestion, openQuestion, shortAnswer } from "../../lib/liteBubbles.ts";
import { usePanel } from "../../lib/panel.ts";
import { useExplorer } from "../../store.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { Composer, PermissionCard } from "./AgentPanel.tsx";
import { BOX_BUTTON } from "./boxButton.ts";
import { FilePreviewHost } from "./Attachments.tsx";
import { ContractsCard } from "./ContractsCard.tsx";
import { CheckpointCard } from "./CheckpointCard.tsx";
import { queuedMenu } from "./conversationMenu.tsx";
import { liteBubbleMenu, liteMenu } from "./liteMenu.tsx";
import { Blocks } from "./Markdown.tsx";
import { PlanCard } from "./PlanCard.tsx";
import "./claudeLite.css";

/*
 * Claude's lite mode (Bart, 2026-12-22): only the message box, floating at the bottom of the main area,
 * always the same distance from its edge. What's said shows in bubbles above it that go by themselves;
 * a question stays until it's answered, Claude's last message until you write again (or close them). The whole conversation is in the panel.
 */

/** From the main area's bottom edge (the bottom panel's top while it's open). */
const GAP = 16;

export function ClaudeLite() {
  const panel = useLite((s) => s.panel);
  const ai = useAiName();
  // over the bottom panel, not on it (a workspace covers the panel)
  const above = usePanel((s) => (s.open ? s.height : 0));
  const space = useExplorer((s) => !!s.pluginSpace);
  if (panel) return null;
  return (
    <div className="pv-lite" role="region" aria-label={`${ai}, lite mode`} style={{ bottom: GAP + (space ? 0 : above) }}>
      <Lite />
    </div>
  );
}

function Lite() {
  const items = useAgent((s) => s.items);
  const lanes = useAgent((s) => s.lanes);
  const running = useAgent((s) => s.running);
  const queue = useAgent((s) => s.queue);
  const checking = useAgent((s) => s.checking);
  const background = useAgent((s) => (onlyBackground(s) ? s.background : undefined));
  const conv = useAgent((s) => s.conversationId);
  const status = useAgent((s) => s.status);
  const engine = useEngine() ?? "claude";
  const ai = nameOf(engine);
  const looping = useLoopHere();
  const busy = running || looping;
  const [focused, setFocused] = useState(false);
  const pressing = useRef(false);
  // a press on a bubble focuses it, and the box would grow and push the bubble away from under the pointer before
  // the click or the menu gets its target: it grows once the button is up, if the focus is still here
  const press = (e: React.PointerEvent) => {
    const all = e.currentTarget.parentElement!;
    pressing.current = true;
    const up = () => {
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      setTimeout(() => {
        pressing.current = false;
        if (all.contains(document.activeElement)) setFocused(true);
      });
    };
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  };
  const [feed, setFeed] = useState<LiteFeed>(() => ({ conv, seen: items.length, bubbles: [] }));
  const [closed, setClosed] = useState<string>();
  const question = useMemo(() => openQuestion(items, lanes), [items, lanes]);
  const asking = question && closed !== question.item.id;

  useEffect(() => {
    if (!useAgent.getState().status) void useAgent.getState().checkStatus();
  }, []);
  // while rendering, so a message and its bubble come in the same frame (unchanged: the same object)
  const next = feedBubbles(feed, conv, items, asking ? LITE_MAX - 1 : LITE_MAX);
  if (next !== feed) setFeed(next);

  const change = (key: string, f: (b: LiteBubble) => LiteBubble | undefined) => setFeed((s) => ({ ...s, bubbles: s.bubbles.flatMap((b) => (b.key === key ? (f(b) ?? []) : b)) }));
  const step = running && !question ? items.findLast((it) => it.kind === "tool" && it.status === "running") : undefined;
  const menu = (e: React.MouseEvent) => openMenu(e, () => liteMenu({ busy, looping }), ai);
  // full size while it's used, while Claude works and while it waits for you (Bart); a small pill at rest
  const small = !focused && (!busy || (!!background && !looping)) && !question;
  const tool = toolStatus(status, engine);
  const missing = tool && !tool.path;

  return (
    <div
      className="pv-lite__all"
      // focus in a bubble or a question counts too: the box stays full size while you're in any of it (Bart)
      onFocus={() => !pressing.current && setFocused(true)}
      onBlur={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setFocused(false)}
      // Esc puts it to rest (the skills list takes its own first)
      onKeyDown={(e) => e.key === "Escape" && !e.defaultPrevented && (e.stopPropagation(), (document.activeElement as HTMLElement | null)?.blur())}
    >
      <Box className="pv-lite__log" data-path-room="" onPointerDownCapture={press} role="log" aria-label={`${ai}'s latest messages`} fontSize={textPx(14)} lineHeight={textPx(22)}>
        {next.bubbles.map((b) =>
          items[b.index] ? (
            <Row key={b.key} leaving={b.leaving}>
              <Bubble b={b} items={items} leave={() => change(b.key, (x) => ({ ...x, leaving: true }))} gone={() => change(b.key, () => undefined)} />
            </Row>
          ) : null,
        )}
        <Slot>{asking && <Question key={question.item.id} q={question} close={() => setClosed(question.item.id)} />}</Slot>
        <Slot>
          {background && !looping && !question && (
            <Chip role="status" onContextMenu={menu}>
              <Text as="span" truncate title={background.join("\n")}>
                In the background: {background[0]}
                {background.length > 1 && ` and ${background.length - 1} more`}
              </Text>
              <Button size="2xs" variant="ghost" color="accent.fg" onClick={() => void useAgent.getState().stop()}>
                Stop it
              </Button>
            </Chip>
          )}
        </Slot>
        <Slot>
          {busy && (!background || looping) && !question && (
            <Chip role="status" onContextMenu={menu}>
              <Spinner size="xs" />
              <Changing text={checking ?? (step ? stepText(step, true) : "Working…")} />
            </Chip>
          )}
        </Slot>
        <Slot>
          {question && !asking && (
            <chakra.button type="button" data-menu="" className="pv-lite__item" alignSelf="center" display="flex" alignItems="center" gap="2" px="4" h="36px" rounded="full" bg="diff.changed.subtle" color="diff.changed.fg" borderWidth="1px" borderColor="diff.changed.solid" fontSize={textPx(13)} fontWeight="medium" onClick={() => setClosed(undefined)} onContextMenu={menu}>
              <IconPermission size={15} /> {ai} is waiting for your answer
            </chakra.button>
          )}
        </Slot>
        <Slot>{!!queue?.length && <Queued queue={queue} />}</Slot>
        <Slot>
          {missing && (
            <Chip onContextMenu={menu}>
              {TOOL_NAME[engine]} isn't installed
              <Button size="2xs" variant="ghost" color="accent.fg" onClick={openClassic}>
                Show
              </Button>
            </Chip>
          )}
        </Slot>
      </Box>
      <Box
        className="pv-lite__box"
        data-message-box=""
        data-small={small || undefined}
        {...{ [LITE_ATTR]: "" }}
        // a right-click on the pill at rest opens its menu, not the box
        onMouseDownCapture={(e) => small && e.button === 2 && e.preventDefault()}
        onContextMenu={(e) => (small || !(e.target as HTMLElement).closest("textarea")) && menu(e)}
      >
        <Composer
          lite={{
            small,
            tail: <ActionIconButton label="Open the full conversation" icon={<IconDetailsOpen />} {...BOX_BUTTON} color="fg.subtle" onClick={openClassic} />,
          }}
        />
      </Box>
      <FilePreviewHost />
    </div>
  );
}

/** One line of the log: it opens its place while it fades in and gives it away while it fades out, so the others glide. */
function Row({ leaving, children }: { leaving?: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  // the focus doesn't go with it silently: the box must hear that it's no longer here
  useLayoutEffect(() => {
    const at = document.activeElement;
    if (leaving && at instanceof HTMLElement && ref.current?.contains(at)) at.blur();
  }, [leaving]);
  return (
    <div ref={ref} className="pv-lite__row" data-leaving={leaving || undefined} inert={leaving}>
      <div>{children}</div>
    </div>
  );
}

/** A row for what comes and goes with the state (a step, a question, the queue): what it held last stays drawn while it fades. */
function Slot({ children }: { children: ReactNode }) {
  const [last, setLast] = useState<ReactNode>(children);
  if (children && children !== last) setLast(children);
  const leaving = !children && !!last;
  useEffect(() => {
    if (!leaving) return;
    const t = setTimeout(() => setLast(undefined), LITE_FADE_MS);
    return () => clearTimeout(t);
  }, [leaving]);
  const shown = children || last;
  return shown ? <Row leaving={leaving}>{shown}</Row> : null;
}

/** The step's words: new ones fade in while the chip glides to their width. */
function Changing({ text }: { text: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const glide = useRef<Animation>(undefined);
  const width = useRef<number>(undefined);
  useLayoutEffect(() => {
    const el = ref.current!;
    // where a glide still under way has got to, else the width of the words before
    const from = glide.current?.playState === "running" ? el.offsetWidth : width.current;
    glide.current?.cancel();
    const to = (width.current = el.offsetWidth);
    const duration = motionMs("relayout");
    if (from === undefined || from === to || !duration) return;
    glide.current = el.animate([{ width: `${from}px` }, { width: `${to}px` }], { duration, easing: EASE });
  }, [text]);
  return (
    <span ref={ref} className="pv-lite__step">
      <Text as="span" key={text} display="block" truncate>
        {text}
      </Text>
    </span>
  );
}

function Chip({ children, ...rest }: { children: ReactNode; role?: string; onContextMenu: (e: React.MouseEvent) => void }) {
  return (
    <Flex className="pv-lite__item" alignSelf="flex-start" align="center" gap="2" maxW="full" px="3.5" h="32px" rounded="full" bg="bg.panel" borderWidth="1px" borderColor="border" color="fg.muted" fontSize={textPx(13)} lineHeight={textPx(18)} {...rest}>
      {children}
    </Flex>
  );
}

const SHADOW = "0 8px 28px -10px rgb(0 0 0 / 0.35)";

/** A message over the main area: it fades by itself, Claude's last one once the conversation goes on; pointing at it or being in it holds it. */
function Bubble({ b, items, leave, gone }: { b: LiteBubble; items: AgentItem[]; leave: () => void; gone: () => void }) {
  const it = items[b.index]!;
  const [pointed, setPointed] = useState(false);
  const [inside, setInside] = useState(false);
  const held = pointed || inside;
  // counted from when it came (or was last pointed at or focused): one that stayed longer than that goes as soon as it may
  const [came] = useState(() => Date.now());
  const since = useRef(came);
  const life = bubbleLife("text" in it ? (it.text?.length ?? 0) : 0);
  useEffect(() => {
    if (b.leaving) {
      const t = setTimeout(gone, LITE_FADE_MS);
      return () => clearTimeout(t);
    }
    if (b.sticky || held) return;
    const t = setTimeout(leave, since.current + life - Date.now());
    return () => clearTimeout(t);
  }, [b.leaving, b.sticky, held, life]); // eslint-disable-line react-hooks/exhaustive-deps
  const you = b.side === "you";
  const props = {
    className: `pv-lite__item pv-cut pv-cut--lg${you ? " pv-cut--mirror" : ""}`,
    "data-lite-bubble": b.side,
    "data-sticky": b.sticky || undefined,
    tabIndex: 0,
    "data-menu": "",
    onMouseEnter: () => setPointed(true),
    onMouseLeave: () => {
      since.current = Date.now();
      setPointed(false);
    },
    onFocus: () => setInside(true),
    onBlur: (e: React.FocusEvent) => {
      if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
      since.current = Date.now();
      setInside(false);
    },
    onContextMenu: (e: React.MouseEvent) => openMenu(e, () => liteBubbleMenu(it, leave), you ? "Your message" : aiName()),
  };
  if (it.kind === "plan")
    return (
      <Box {...props} position="relative" boxShadow={SHADOW}>
        <PlanCard item={it} active={!items.slice(b.index + 1).some((x) => x.kind === "user")} />
        <CloseButton onClick={leave} />
      </Box>
    );
  if (you)
    return (
      <Box {...props} alignSelf="flex-end" maxW="80%" maxH="160px" overflowY="auto" px="4" py="11px" bg="filled.solid" color="filled.contrast" boxShadow={SHADOW} whiteSpace="pre-wrap" css={{ overflowWrap: "anywhere" }}>
        {(it.kind === "user" && it.text) || (it.kind === "user" && it.files?.map((f) => f.name).join(", "))}
      </Box>
    );
  const bad = it.kind === "error" || (it.kind === "end" && !it.ok && !it.stopped);
  return (
    <Box {...props} alignSelf={b.sticky ? "stretch" : "flex-start"} position="relative" maxW={b.sticky ? "full" : "86%"} px="4" py="11px" pr={b.sticky ? "11" : "4"} bg="bg.panel" borderWidth="1px" borderColor={bad ? "diff.removed.solid" : "border.emphasized"} color={bad ? "diff.removed.fg" : undefined} boxShadow={SHADOW}>
      <Said it={it} index={b.index} items={items} last={b.sticky} />
      {b.sticky && <CloseButton onClick={leave} />}
    </Box>
  );
}

const CloseButton = ({ onClick }: { onClick: () => void }) => <ActionIconButton label="Close" icon={<IconClose />} size="2xs" position="absolute" top="2.5" right="2.5" color="fg.subtle" onClick={onClick} />;

/** What a bubble of Claude's says: a message's start; the last one's with where to go from it. */
function Said({ it, index, items, last }: { it: AgentItem; index: number; items: AgentItem[]; last: boolean }) {
  const remote = useProjectRemote();
  const short = useMemo(() => (it.kind === "text" ? shortAnswer(it.text) : undefined), [it]);
  const requests = useMemo(() => (last ? [...requestCards(items, remote)].filter(([i]) => i <= index && !items.slice(i, index).some((x) => x.kind === "user")).flatMap(([, rs]) => rs) : []), [items, remote, index, last]);
  const paths = useMemo(() => {
    const end = last ? conversationEntries(items).find((e) => e.type === "files" && e.end && e.end.index >= index) : undefined;
    return end?.type === "files" ? end.paths : [];
  }, [items, index, last]);
  const pending = useGitStatus((s) => !!s.status?.files.some((g) => paths.includes(g.path)));
  if (it.kind === "contracts") return <ContractsCard item={it} plain />;
  if (!short) {
    const text = it.kind === "end" ? (it.stopped ? "Stopped" : it.ok ? "Done" : `Didn't finish: ${it.text ?? "unknown error"}`) : "text" in it ? it.text : "";
    return (
      <Text whiteSpace="pre-wrap" css={{ overflowWrap: "anywhere" }}>
        {text}
      </Text>
    );
  }
  return (
    <>
      <Box maxH="240px" overflowY="auto">
        <Blocks blocks={short.blocks} remote={remote} airy />
      </Box>
      {last && (short.cut || requests.length > 0 || pending) && (
        <Flex gap="2" mt="3" wrap="wrap">
          {requests.map((r) => (
            <Button key={r.url} size="xs" px="3.5" colorPalette="accent" onClick={() => void openChatRequest(r)}>
              Open {requestMark(r)}
            </Button>
          ))}
          {pending && (
            <Button size="xs" px="3.5" variant="subtle" onClick={openAllChanges}>
              Review {paths.length} {paths.length === 1 ? "file" : "files"}
            </Button>
          )}
          {short.cut && (
            <Button size="xs" px="3.5" variant="subtle" onClick={openClassic}>
              Read the full answer
            </Button>
          )}
        </Flex>
      )}
    </>
  );
}

/** Claude's question: stays until it's answered, or closed (then a pill brings it back). */
function Question({ q, close }: { q: LiteQuestion; close: () => void }) {
  return (
    <Box className="pv-lite__item pv-cut pv-cut--lg" position="relative" boxShadow={SHADOW} data-lite-question="" tabIndex={0} data-menu="" onContextMenu={(e) => openMenu(e, () => liteBubbleMenu(q.item, close), `${aiName()}'s question`)}>
      {q.item.kind === "permission" ? <PermissionCard item={q.item} who={q.who} /> : <CheckpointCard item={q.item} />}
      <CloseButton onClick={close} />
    </Box>
  );
}

/** Messages waiting for Claude to finish: the next one, and how many more. */
function Queued({ queue }: { queue: QueuedMessage[] }) {
  const q = queue[0]!;
  const { sendQueuedNow, unqueue } = useAgent.getState();
  return (
    <Flex className="pv-lite__item" role="group" aria-label="Queued messages" alignSelf="flex-end" align="center" gap="1" maxW="80%" h="34px" pl="3.5" pr="1" rounded="full" bg="bg.panel" borderWidth="1.5px" borderStyle="dashed" borderColor="accent.solid" fontSize={textPx(13)} title={`${q.text}\n\nSent when ${aiName()} finishes`} tabIndex={0} data-menu="" onContextMenu={(e) => openMenu(e, () => queuedMenu(q), "Queued message")}>
      <IconQueued size={13} />
      <Text as="span" truncate minW="0" ml="1">
        {q.text || q.files?.map((f) => f.name).join(", ")}
      </Text>
      {queue.length > 1 && (
        <Text as="span" color="fg.subtle" flexShrink={0}>
          +{queue.length - 1}
        </Text>
      )}
      <Button size="2xs" variant="ghost" color="accent.fg" flexShrink={0} onClick={() => void sendQueuedNow(q.id)}>
        Send now
      </Button>
      <ActionIconButton label="Remove from the queue" icon={<IconClose />} size="2xs" color="fg.subtle" onClick={() => void unqueue(q.id)} />
    </Flex>
  );
}

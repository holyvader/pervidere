import { Box, chakra, Flex, Text, textPx } from "@rae/design-system";
import { IconCheck, IconChevronDown, IconChevronRight, IconError, IconInProgress, IconPending, IconPermission, IconStop, IconUndo, IconWarning } from "@rae/design-system/icons";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { AgentItem, Lane } from "../../lib/agent.ts";
import { laneActivity, laneStatus, outsideText } from "../../lib/agentLoop.ts";
import { followEnd } from "../../lib/followClaude.ts";

/*
 * A loop graph's parallel group in the conversation (design §1.5, D10–D16): one bordered list, a row per
 * branch (status icon and word, label, role · model, time, cost, chevron; then the activity line), each
 * row opening that branch's own transcript. A branch with a waiting question opens itself. The A8 line
 * is the last row. Design-system primitives only.
 */

type Block = Extract<AgentItem, { kind: "parallel" }>;
type RenderItems = (items: AgentItem[], who: string) => ReactNode;

const ICON: Record<ReturnType<typeof laneStatus>["key"], ReactNode> = {
  "needs-you": <IconPermission size={14} />,
  queued: <IconPending size={14} />,
  working: <IconInProgress size={14} />,
  approved: <IconCheck size={14} />,
  changes: <IconUndo size={14} />,
  finished: <IconCheck size={14} />,
  failed: <IconError size={14} />,
  stopped: <IconStop size={14} />,
};

const clock = (ms: number) => `${Math.floor(ms / 60_000)}:${String(Math.floor((ms % 60_000) / 1000)).padStart(2, "0")}`;

/** A value that changes at most once per `ms` and holds a new one at least that long (D16: the activity line). */
function useCalm(value: string, ms = 1000): string {
  const [shown, setShown] = useState(value);
  const last = useRef(0);
  useEffect(() => {
    if (value === shown) return;
    const wait = Math.max(0, last.current + ms - Date.now());
    const t = setTimeout(() => {
      last.current = Date.now();
      setShown(value);
    }, wait);
    return () => clearTimeout(t);
  }, [value, shown, ms]);
  return shown;
}

function Row({ id, lane, open, now, onToggle, renderItems }: { id: string; lane: Lane; open: boolean; now: number; onToggle: () => void; renderItems: RenderItems }) {
  const st = laneStatus(lane);
  const activity = useCalm(laneActivity(lane));
  const box = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  useLayoutEffect(() => {
    const el = box.current;
    if (el) followEnd(el, atEnd.current);
  }, [lane.items, lane.draft, open]);
  const elapsed = lane.startedAt ? clock((lane.endedAt ?? now) - lane.startedAt) : "—";
  const role = [lane.agent || "Default", lane.model].filter(Boolean).join(" · ");
  return (
    <Box role="listitem" borderTopWidth="1px" borderColor="border.muted" _first={{ borderTopWidth: 0 }} borderLeftWidth={st.needsYou ? "3px" : 0} borderLeftColor="diff.changed.solid" bg={st.needsYou ? "diff.changed.subtle" : undefined}>
      <chakra.button
        type="button"
        w="full"
        textAlign="left"
        px="3"
        py="2"
        minH="44px"
        cursor="pointer"
        aria-expanded={open}
        aria-controls={`${id}-t`}
        aria-describedby={`${id}-a`}
        aria-label={`${lane.label}: ${st.word}`}
        data-lane={lane.label}
        data-state={st.needsYou ? "needs-you" : lane.state}
        onClick={onToggle}
        _hover={{ bg: st.needsYou ? undefined : "bg.muted" }}
      >
        <Flex align="center" gap="2" minW="0">
          <Box color={st.color} display="inline-flex" flexShrink={0}>
            {ICON[st.key]}
          </Box>
          <Text as="span" fontWeight="semibold" fontSize={textPx(13)} truncate flexShrink={1} minW="0">
            {lane.label}
          </Text>
          <Text as="span" fontFamily="mono" fontSize={textPx(11.5)} color="fg.muted" truncate flex="1" minW="0" css={{ "@container (max-width: 360px)": { display: "none" } }}>
            {role}
          </Text>
          <Text as="span" fontFamily="mono" fontSize={textPx(11.5)} color="fg.muted" flexShrink={0} css={{ fontVariantNumeric: "tabular-nums" }}>
            {elapsed}
            {lane.costUsd ? ` · $${lane.costUsd.toFixed(2)}` : ""}
          </Text>
          <Box color="fg.muted" display="inline-flex" flexShrink={0}>
            {open ? <IconChevronDown size={14} /> : <IconChevronRight size={14} />}
          </Box>
        </Flex>
        <Text id={`${id}-a`} fontSize={textPx(12)} truncate mt="0.5">
          <Text as="span" color={st.color === "fg.subtle" ? "fg.subtle" : "fg"} fontWeight="medium">
            {st.word}
          </Text>
          {activity && (
            <Text as="span" color="fg.muted">
              {" "}
              · {activity}
            </Text>
          )}
        </Text>
      </chakra.button>
      {open && (
        <Box
          ref={box}
          id={`${id}-t`}
          ml="3"
          mr="3"
          mb="2"
          pl="3"
          borderLeftWidth="2px"
          borderColor="border"
          maxH="min(420px, 50vh)"
          overflowY="auto"
          display="flex"
          flexDirection="column"
          gap="2"
          onScroll={(e) => {
            const el = e.currentTarget;
            atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 32;
          }}
        >
          {lane.items.length || lane.draft ? renderItems(lane.draft ? [...lane.items, { kind: "text", text: lane.draft }] : lane.items, lane.label) : <Text color="fg.subtle" fontSize={textPx(12)}>{lane.state === "queued" ? "Not started yet." : "Nothing yet."}</Text>}
        </Box>
      )}
    </Box>
  );
}

/** The block: rows in branch order; open rows show their transcripts. */
export function ParallelBlock({ item, lanes, renderItems }: { item: Block; lanes: Record<string, Lane> | undefined; renderItems: RenderItems }) {
  // the user's own toggles win; a row that was ever asked a question is open by default (D11)
  const [toggled, setToggled] = useState<Record<string, boolean>>({});
  const rows = item.lanes.map((b) => [b, lanes?.[`${item.id}/${b}`]] as const).filter((r): r is readonly [string, Lane] => !!r[1]);
  const ticking = rows.some(([, l]) => l.state === "working");
  const [now, setNow] = useState(() => Date.now());
  // one timer per block, only while a branch works (D16)
  useEffect(() => {
    if (!ticking) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [ticking]);
  return (
    <Box role="list" aria-label={`${item.step}, round ${item.round}`} bg="bg.subtle" borderWidth="1px" borderColor="border" rounded="l3" overflow="hidden" data-parallel={item.step} css={{ containerType: "inline-size" }}>
      {rows.map(([b, lane]) => {
        const asked = lane.items.some((it) => it.kind === "permission");
        const open = toggled[b] ?? asked;
        return <Row key={b} id={`${item.id}-${b}`} lane={lane} open={open} now={now} onToggle={() => setToggled((t) => ({ ...t, [b]: !open }))} renderItems={renderItems} />;
      })}
      {!!item.outside?.length && (
        <Box borderTopWidth="1px" borderColor="border.muted" px="3" py="2" data-outside="">
          <Flex align="flex-start" gap="2" color="diff.changed.fg" fontSize={textPx(12)}>
            <Box pt="0.5" flexShrink={0}>
              <IconWarning size={13} />
            </Box>
            <Text>{outsideText(item.outside)}</Text>
          </Flex>
          <Text color="fg.muted" fontSize={textPx(11.5)} mt="0.5" pl="5">
            Steps in a group should change no project file. Check these changes in Changes.
          </Text>
        </Box>
      )}
    </Box>
  );
}

import { Alert, Box, Button, chakra, Flex, Text, textPx } from "@pervidere/design-system";
import { IconBranch, IconCheck, IconChevronDown, IconChevronRight, IconError, IconInProgress, IconPending, IconPermission, IconStop, IconUndo, IconWarning } from "@pervidere/design-system/icons";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { type AgentItem, type Lane, laneKey, threadHooks } from "../../lib/agent.ts";
import { landMerged, laneActivity, laneStatus, outsideText } from "../../lib/agentLoop.ts";
import { followEnd } from "../../lib/followClaude.ts";
import { discardText, type ForkAction, finishFork, forkOpen, mergeWord, useForks } from "../../lib/forks.ts";
import { DiscardConfirm } from "./DiscardConfirm.tsx";
import { copyText } from "../menus/elementMenu.tsx";
import { openMenu } from "../../lib/menuHost.ts";
import { conversationText } from "./conversationMenu.tsx";

/*
 * A loop graph's parallel group in the conversation (design §1.5, D10–D16): one bordered list, a row per
 * branch (status icon and word, label, role · model, time, cost, chevron; then the activity line), each
 * row opening that branch's own transcript. A branch with a waiting question opens itself. The A8 line
 * is the last row. Writers (parallel writers design D5–D11): a copy mark, a merge word after the status,
 * a detail box for a conflict or a kept branch, and a footer: "Merging into the project…" or the finish
 * card while the server holds the fork open. Design-system primitives only.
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
  const elapsed = lane.startedAt ? clock(Math.max(0, (lane.endedAt ?? now) - lane.startedAt)) : "—";
  const role = [lane.agent || "Default", lane.model].filter(Boolean).join(" · ");
  const merge = lane.merge ? mergeWord(lane.merge) : undefined;
  const copy = useCalm(lane.copyFiles ? `${lane.copyFiles} ${lane.copyFiles === 1 ? "file" : "files"} in its copy` : "own copy");
  const detail = lane.merge && (lane.merge.outcome === "conflict" || lane.merge.outcome === "kept") ? lane.merge : undefined;
  return (
    <Box
      role="listitem"
      onContextMenu={(e) => {
        if ((e.target as HTMLElement).closest(`#${CSS.escape(`${id}-t`)}`)) return;
        openMenu(
          e,
          [
            { type: "item", value: "fold", label: open ? "Hide its transcript" : "Show its transcript", onSelect: onToggle },
            { type: "separator" },
            { type: "item", value: "copy-name", label: "Copy step name", onSelect: () => copyText(lane.label, "the name") },
            { type: "item", value: "copy-log", label: "Copy its transcript", onSelect: () => copyText(conversationText(lane.items), "the transcript") },
          ],
          lane.label,
        );
      }}
      borderTopWidth="1px"
      borderColor="border.muted"
      _first={{ borderTopWidth: 0 }} borderLeftWidth={st.needsYou ? "3px" : 0} borderLeftColor="diff.changed.solid" bg={st.needsYou ? "diff.changed.subtle" : undefined}>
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
        aria-label={`${lane.label}: ${st.word}${merge ? `, ${merge.word}` : ""}`}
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
          {lane.tree && (
            <Flex as="span" align="center" gap="1" color="fg.subtle" flexShrink={0} title="Edits its own copy: changes are merged when the group ends" data-copy="">
              <Box as="span" display="inline-flex" aria-hidden>
                <IconBranch size={12} />
              </Box>
              <Text as="span" fontSize={textPx(11)} color="fg.muted" css={{ "@container (max-width: 360px)": { display: "none" } }}>
                {copy}
              </Text>
            </Flex>
          )}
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
          {merge && (
            <Text as="span" color={merge.color} fontWeight="medium" data-merge={lane.merge?.outcome}>
              {" "}
              · {merge.word}
            </Text>
          )}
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
          {detail && <DetailBox label={lane.label} m={detail} />}
          {lane.items.length || lane.draft ? renderItems(lane.draft ? [...lane.items, { kind: "text", text: lane.draft }] : lane.items, lane.label) : <Text color="fg.subtle" fontSize={textPx(12)}>{lane.state === "queued" ? "Not started yet." : "Nothing yet."}</Text>}
        </Box>
      )}
    </Box>
  );
}

/** Why a writer wasn't merged, or where its kept work is (D8): files, branch, base, the diff to run, the snapshot warning. */
function DetailBox({ label, m }: { label: string; m: NonNullable<Lane["merge"]> }) {
  const b12 = m.base.slice(0, 12);
  const files = m.conflicts ?? [];
  return (
    <Box role="note" aria-label={m.outcome === "conflict" ? `Why ${label} wasn't merged` : `Where ${label}'s work is`} bg="bg.muted" rounded="l2" px="2.5" py="2" fontSize={textPx(12)} flexShrink={0} data-detail="">
      {m.outcome === "conflict" && (
        <>
          <Text>Not merged: these files clash with {m.with ?? "another step"}</Text>
          <Text fontFamily="mono" pl="2" userSelect="text">
            {files.slice(0, 5).join("  ·  ")}
            {files.length > 5 ? ` and ${files.length - 5} more` : ""}
          </Text>
          <Text>
            Its work is on branch <chakra.span fontFamily="mono">{m.branch}</chakra.span>, from base <chakra.span fontFamily="mono">{b12}</chakra.span>.
          </Text>
        </>
      )}
      {m.outcome === "kept" && (
        <Text>
          Kept on branch <chakra.span fontFamily="mono">{m.branch}</chakra.span>, from base <chakra.span fontFamily="mono">{b12}</chakra.span>.
        </Text>
      )}
      <Text userSelect="text">
        Compare with: <chakra.span fontFamily="mono">{`git diff ${b12} ${m.branch}`}</chakra.span>
      </Text>
      <Text color="diff.changed.fg">This branch includes a snapshot of your uncommitted files: don't push or merge it as is.</Text>
    </Box>
  );
}

/** "Merging into the project…" only after 400 ms, then for at least 600 ms (§5): a fast merge never flashes. */
function useMergingShown(merging: boolean): boolean {
  const [shown, setShown] = useState(false);
  const since = useRef(0);
  useEffect(() => {
    if (merging) {
      const t = setTimeout(() => {
        since.current = Date.now();
        setShown(true);
      }, 400);
      return () => clearTimeout(t);
    }
    if (!shown) return;
    const t = setTimeout(() => setShown(false), Math.max(0, since.current + 600 - Date.now()));
    return () => clearTimeout(t);
  }, [merging, shown]);
  return shown;
}

/** The finish card (D10): the block's footer while the server holds its fork open and no step runs. */
function FinishCard({ item, lanes, root, onAnswered }: { item: Block; lanes: Record<string, Lane> | undefined; root: string; onAnswered: (first?: string) => void }) {
  const fork = useForks((s) => (s.byRoot[root] ?? []).find((f) => f.id === item.fork));
  const [busy, setBusy] = useState<ForkAction>();
  const [error, setError] = useState<string>();
  const [confirm, setConfirm] = useState(false);
  const writers = (fork?.lanes ?? []).map((l) => ({ ...l, label: lanes?.[laneKey(item.id, l.lane)]?.label ?? l.label ?? l.lane }));
  const one = writers.length === 1;
  const act = async (action: ForkAction) => {
    if (!item.fork) return;
    setBusy(action);
    setError(undefined);
    try {
      const r = await finishFork(root, item.fork, action);
      const key = threadHooks.of(item.id);
      // the rows' merge words, the card gone, the note: one commit (D11)
      if (key)
        threadHooks.update(key.root, key.thread, (s) => ({
          lanes: Object.fromEntries(Object.entries(s.lanes ?? {}).map(([k, l]) => {
            const fl = r.fork.lanes.find((x) => laneKey(item.id, x.lane) === k);
            return [k, fl ? { ...l, merge: { outcome: fl.outcome ?? "unchanged", ...(fl.files ? { files: fl.files } : {}), ...(fl.conflicts ? { conflicts: fl.conflicts } : {}), ...(fl.with ? { with: fl.with } : {}), branch: fl.branch, base: r.fork.base } } : l];
          })),
          items: s.items.map((it) => (it.kind === "parallel" && it.id === item.id ? { ...it, forkReason: undefined, ...(r.note ? { forkNote: r.note } : {}) } : it)),
        }));
      // what the card applied is the thread's change, as the runner's merge is (A9, D12)
      if (key && action === "merge") landMerged(key, r.fork);
      onAnswered(r.fork.lanes[0]?.lane);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(undefined);
    }
  };
  const d = discardText(writers);
  return (
    <Box role="group" aria-label={`Finish the parallel steps in ${item.step}`} bg="bg.panel" borderTopWidth="1px" borderColor="border.muted" px="3" py="2.5" data-finish="">
      <Flex align="center" gap="2">
        <Box color="fg.subtle" display="inline-flex" aria-hidden>
          <IconBranch size={13} />
        </Box>
        <Text fontSize={textPx(13)} fontWeight="medium">
          {one ? "This step's changes are still in its own copy." : "These steps' changes are still in their own copies."}
        </Text>
      </Flex>
      {error ? (
        <Box mt="1.5" role="alert">
          <Alert status="warning">{error}</Alert>
        </Box>
      ) : (
        <Text fontSize={textPx(12)} color="fg.muted" mt="0.5" pl="5">
          {item.forkReason ?? "The page was reloaded while they ran."}
        </Text>
      )}
      <Flex gap="2" mt="2" wrap="wrap" pl="5">
        <Button size="2xs" colorPalette="accent" loading={busy === "keep"} disabled={!!busy && busy !== "keep"} onClick={() => void act("keep")}>
          {one ? "Keep as branch" : "Keep as branches"}
        </Button>
        <Button size="2xs" variant="outline" loading={busy === "merge"} disabled={!!busy && busy !== "merge"} onClick={() => void act("merge")}>
          Apply to my working tree
        </Button>
        <Button size="2xs" variant="ghost" color="diff.removed.fg" disabled={!!busy} onClick={() => setConfirm(true)}>
          Discard…
        </Button>
      </Flex>
      <DiscardConfirm open={confirm} title={d.title} body={d.body} onCancel={() => setConfirm(false)} onConfirm={() => (setConfirm(false), void act("discard"))} />
    </Box>
  );
}

/** The block: rows in branch order; open rows show their transcripts. */
export function ParallelBlock({ item, lanes, renderItems }: { item: Block; lanes: Record<string, Lane> | undefined; renderItems: RenderItems }) {
  // the user's own toggles win; a row that was ever asked a question is open by default (D11)
  const [toggled, setToggled] = useState<Record<string, boolean>>({});
  const rows = item.lanes.map((b) => [b, lanes?.[`${item.id}/${b}`]] as const).filter((r): r is readonly [string, Lane] => !!r[1]);
  const ticking = rows.some(([, l]) => l.state === "working");
  const root = threadHooks.key()?.root ?? "";
  const known = useForks((s) => !!s.byRoot[root]);
  const open = useForks((s) => forkOpen(s, root, item.fork));
  // the server's forks once per project (a reload: the card comes back for a fork still open, F4.6)
  useEffect(() => {
    if (item.fork && root && !known) void useForks.getState().load(root);
  }, [item.fork, root, known]);
  const merging = useMergingShown(!!item.merging);
  const card = open && !item.merging && item.state === "done" && !rows.some(([, l]) => l.state === "working" || l.state === "queued");
  const list = useRef<HTMLDivElement>(null);
  const focusRow = (lane?: string) => requestAnimationFrame(() => (list.current?.querySelector<HTMLElement>(lane ? `[data-lane="${lanes?.[`${item.id}/${lane}`]?.label ?? lane}"]` : "[data-lane]") ?? list.current?.querySelector<HTMLElement>("[data-lane]"))?.focus());
  const [now, setNow] = useState(() => Date.now());
  // one timer per block, only while a branch works (D16)
  useEffect(() => {
    if (!ticking) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [ticking]);
  return (
    <Box ref={list} role="list" aria-label={`${item.step}, round ${item.round}`} bg="bg.subtle" borderWidth="1px" borderColor="border" rounded="l3" overflow="hidden" data-parallel={item.step} css={{ containerType: "inline-size" }}>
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
      {merging ? (
        <Flex borderTopWidth="1px" borderColor="border.muted" px="3" py="2" align="center" gap="2" fontSize={textPx(12)} data-merging="">
          <IconInProgress size={13} />
          <Text>Merging into the project…</Text>
        </Flex>
      ) : (
        card && <FinishCard item={item} lanes={lanes} root={root} onAnswered={focusRow} />
      )}
      {item.forkNote && !card && (
        <Text borderTopWidth="1px" borderColor="border.muted" px="3" py="1.5" fontSize={textPx(11.5)} color="fg.muted" data-fork-note="">
          {item.forkNote}
        </Text>
      )}
    </Box>
  );
}

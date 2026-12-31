import { Box, Button, chakra, Flex, Select, SettingLine, Stepper, Text } from "@pervidere/design-system";
import { IconForward, IconPlus, IconRelations, IconTrash } from "@pervidere/design-system/icons";
import type { LoopEdge, LoopGraph, LoopNode, LoopWhen } from "@pervidere/schema";
import { reverseProblem, targetProblem, useLoopEditor, whensOf } from "../../lib/loopEditor.ts";
import { caseWords, groupOf, LOOP_MAX } from "../../lib/loopGraph.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { edgeEntries, stepEntries } from "./loopMenu.tsx";
import { PanelHeading } from "./PanelHeading.tsx";
import { StepIcon } from "./StepIcon.tsx";

/*
 * Where a step leads (A10, the keyboard way to connect): a card for each case, in words, and what can
 * be set on it only in the open one. Under them the cases that lead nowhere yet, one press each.
 */

const TINT: Record<LoopWhen, string> = { always: "fg.muted", pass: "diff.added.fg", fail: "diff.removed.fg" };
const ORDER: LoopWhen[] = ["pass", "fail", "always"];

/** The step a new connection leads to first: one nothing leads to yet, else any it may. */
const nextFor = (g: LoopGraph, from: string) => {
  const free = g.nodes.filter((n) => n.id !== from && !groupOf(g, n.id) && n.id !== g.start && n.kind !== "event" && !g.edges.some((e) => e.from === from && e.to === n.id));
  const waits = g.nodes.filter((n) => n.kind === "event" && n.id !== from && n.id !== g.start && !g.edges.some((e) => e.from === n.id && !g.edges.some((x) => x.to === n.id)) && !g.edges.some((e) => e.from === from && e.to === n.id));
  return free.find((n) => !g.edges.some((e) => e.to === n.id)) ?? free[0] ?? waits[0] ?? g.nodes.find((n) => n.id !== from && n.id === g.start && n.kind !== "event" && !g.edges.some((e) => e.from === from && e.to === n.id));
};

export function GoesTo({ graph, node }: { graph: LoopGraph; node: LoopNode }) {
  const ed = useLoopEditor.getState();
  const mine = graph.edges.filter((e) => e.from === node.id).sort((a, b) => ORDER.indexOf(a.when) - ORDER.indexOf(b.when));
  const next = nextFor(graph, node.id);
  const more = next ? ORDER.filter((w) => whensOf(node).includes(w) && !mine.some((e) => e.when === w)) : [];
  const from = graph.nodes.filter((n) => graph.edges.some((e) => e.to === node.id && e.from === n.id));
  const add = (when: LoopWhen) => {
    if (!next || !ed.connect(node.id, next.id, when)) return;
    const made = useLoopEditor.getState();
    const g = made.current ? made.drafts[made.current]?.graph : undefined;
    ed.openEdge(g?.edges.find((e) => e.from === node.id && e.to === next.id)?.id);
  };
  return (
    <>
      <Box role="group" aria-label="Goes to">
        <PanelHeading>Goes to</PanelHeading>
        <Flex direction="column" gap="1.5">
          {mine.map((e) => (
            <Case key={e.id} graph={graph} node={node} edge={e} mine={mine} />
          ))}
        </Flex>
        <Box pt="1">
          {more.map((w) => (
            <chakra.button key={w} type="button" display="flex" alignItems="center" gap="2" w="full" h="var(--pv-row-h)" px="3" rounded="l2" color="fg.muted" cursor="pointer" _hover={{ bg: "bg.subtle", color: "fg" }} _focusVisible={{ outline: "1.5px solid var(--chakra-colors-selection-solid)", outlineOffset: "-1.5px" }} onClick={() => add(w)}>
              <IconPlus size={13} /> {caseWords(node.kind, w, !mine.length)}
            </chakra.button>
          ))}
        </Box>
      </Box>
      {from.length > 0 && (
        <Box role="group" aria-label="Comes from">
          <PanelHeading>Comes from</PanelHeading>
          <Flex wrap="wrap" gap="1.5">
            {from.map((n) => (
              <Button key={n.id} size="2xs" variant="outline" fontWeight="normal" maxW="full" data-menu="" onClick={() => ed.select(n.id)} onContextMenu={(e) => openMenu(e, () => stepEntries(n.id), n.label)}>
                <Text as="span" truncate>
                  {n.label}
                </Text>
              </Button>
            ))}
          </Flex>
        </Box>
      )}
    </>
  );
}

function Case({ graph, node, edge: e, mine }: { graph: LoopGraph; node: LoopNode; edge: LoopEdge; mine: LoopEdge[] }) {
  const open = useLoopEditor((s) => s.edge === e.id);
  const ed = useLoopEditor.getState();
  const to = graph.nodes.find((n) => n.id === e.to);
  const why = reverseProblem(graph, e.id);
  const said = caseWords(node.kind, e.when, mine.length === 1);
  const name = to?.label ?? e.to;
  return (
    <Box borderWidth="1px" borderColor={open ? "border.emphasized" : "border"} rounded="l2" bg={open ? "bg.subtle" : undefined} data-goes-to={e.to} onContextMenu={(x) => openMenu(x, () => edgeEntries(e.id), `${node.label} → ${name}`)}>
      <chakra.button type="button" aria-expanded={open} aria-label={`${said}: ${name}${e.max ? `, up to ${e.max}×` : ""}`} data-menu="" display="block" w="full" textAlign="start" px="3" py="2" rounded="l2" cursor="pointer" _hover={{ bg: "bg.subtle" }} _focusVisible={{ outline: "1.5px solid var(--chakra-colors-selection-solid)", outlineOffset: "-1.5px" }} onClick={() => ed.openEdge(open ? undefined : e.id)}>
        <Text fontSize="note" color={TINT[e.when]}>
          {said}
        </Text>
        <Flex align="center" gap="2" mt="1">
          <Box color="fg.muted" flexShrink={0}>
            <IconForward size={14} />
          </Box>
          <Box color={to?.kind === "human" ? "diff.changed.fg" : "fg.muted"} flexShrink={0}>
            {to && <StepIcon step={to} size={14} />}
          </Box>
          <Text flex="1" minW="0" truncate fontWeight="medium">
            {name}
          </Text>
          {e.max && (
            <Text flexShrink={0} fontSize="note" color="fg.muted">
              up to {e.max}×
            </Text>
          )}
        </Flex>
      </chakra.button>
      {open && (
        <Box px="3" pb="2.5">
          <SettingLine label="When">
            <Select variant="plain" fit label="When" value={e.when} onValueChange={(v) => ed.setWhen(e.id, v as LoopWhen)} options={[...new Set([...whensOf(node), e.when])].map((w) => ({ value: w, label: caseWords(node.kind, w, mine.length === 1), disabled: w !== e.when && mine.some((x) => x.when === w) }))} />
          </SettingLine>
          <SettingLine label="Go to">
            <Select variant="plain" fit label="Go to" value={e.to} onValueChange={(v) => ed.setTo(e.id, v)} options={graph.nodes.filter((n) => n.id === e.to || !targetProblem(graph, e.id, n.id)).map((n) => ({ value: n.id, label: n.label }))} />
          </SettingLine>
          <SettingLine label="At most" hint="How many times a run may go this way.">
            <Stepper label="At most" unit="times" none="No limit" max={LOOP_MAX} value={e.max} onValueChange={(v) => ed.setLimit(e.id, v)} />
          </SettingLine>
          <Flex gap="2" pt="1.5">
            <span title={why}>
              <Button size="xs" variant="outline" disabled={!!why} onClick={() => ed.reverse(e.id)}>
                <IconRelations size={13} /> Reverse
              </Button>
            </span>
            <Button size="xs" variant="outline" color="diff.removed.fg" aria-label={`Remove connection to ${name}`} onClick={() => ed.removeConnection(e.id)}>
              <IconTrash size={13} /> Remove
            </Button>
          </Flex>
        </Box>
      )}
    </Box>
  );
}

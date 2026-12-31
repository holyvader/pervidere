import { Box, Flex, Text } from "@pervidere/design-system";
import { IconWarning } from "@pervidere/design-system/icons";
import type { LoopGraph } from "@pervidere/schema";
import { useMemo, useRef, useState } from "react";
import type { FlowChange } from "../../lib/flowDraft.ts";
import { runOrder } from "../../lib/loopEdits.ts";
import { useLoopEditor } from "../../lib/loopEditor.ts";
import { branchesOf, groupOf, secondLine, startIds } from "../../lib/loopGraph.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { focusName, stepEntries } from "./loopMenu.tsx";
import { StepIcon } from "./StepIcon.tsx";

const KIND = { agent: "step", script: "check", human: "checkpoint", end: "end", parallel: "group", contracts: "built in", event: "event", action: "action" };

/** The steps in the order they run (the keyboard path, A10): one tab stop, ↑ / ↓ / Home / End move, Enter opens a step, Space or a click with ⇧ / ⌘ marks it to select several. */
export function StepList({ graph, problems, roles, changes = [] }: { graph: LoopGraph; problems: Map<string, string>; roles: Record<string, string>; changes?: readonly FlowChange[] }) {
  const marked = useLoopEditor((s) => s.several);
  const [at, setAt] = useState<string>();
  const box = useRef<HTMLDivElement>(null);
  const rows = useMemo(() => runOrder(graph), [graph]);
  const starts = startIds(graph);
  const current = Math.max(0, rows.findIndex((n) => n.id === at));
  const go = (i: number) => box.current?.querySelector<HTMLElement>(`[data-step="${CSS.escape(rows[Math.max(0, Math.min(rows.length - 1, i))]?.id ?? "")}"]`)?.focus();
  const { select, toggle } = useLoopEditor.getState();
  return (
    <Box
      ref={box}
      role="list"
      aria-label="Steps"
      data-loop-steps=""
      tabIndex={rows.length ? undefined : -1}
      onKeyDown={(e) => {
        const keys: Record<string, number> = { ArrowDown: current + 1, ArrowUp: current - 1, Home: 0, End: rows.length - 1 };
        const id = rows[current]?.id;
        if (e.key in keys) go(keys[e.key]!);
        else if (e.key === "Enter" && id) {
          select(id);
          focusName();
        } else if (e.key === " " && id) toggle(id, true);
        else return;
        e.preventDefault();
      }}
    >
      {rows.map((n, i) => {
        const grp = groupOf(graph, n.id);
        const change = changes.find((c) => c.step === n.id)?.kind;
        const on = marked.includes(n.id);
        const said = change ? (change === "added" ? "New" : "Changed") : starts.has(n.id) ? "Start" : n.kind === "parallel" ? `${branchesOf(graph, n.id).length} in parallel` : n.kind === "end" ? "" : secondLine(n, undefined, n.kind === "agent" ? roles[n.agent] : undefined);
        return (
          <Flex
            key={n.id}
            role="listitem"
            data-step={n.id}
            data-menu=""
            onContextMenu={(e) => openMenu(e, () => stepEntries(n.id), n.label)}
            tabIndex={i === current ? 0 : -1}
            aria-current={on ? "true" : undefined}
            aria-label={`${n.label}, ${grp ? `step in parallel group ${grp.label}` : KIND[n.kind]}${starts.has(n.id) ? ", start" : ""}${change ? `, ${change === "added" ? "new" : "changed"}` : ""}${problems.has(n.id) ? `, problem: ${problems.get(n.id)}` : ""}${on ? ", selected" : ""}`}
            aria-expanded={n.kind === "parallel" ? true : undefined}
            align="center"
            gap="2"
            ps={grp ? "9" : "4"}
            pe="3.5"
            h="var(--pv-row-h)"
            cursor="pointer"
            bg={on ? "selection.rowBg" : undefined}
            _hover={{ bg: on ? "selection.rowBg" : "bg.subtle" }}
            _focusVisible={{ outline: "1.5px solid var(--chakra-colors-selection-solid)", outlineOffset: "-1.5px" }}
            onFocus={() => setAt(n.id)}
            onClick={(e) => (e.shiftKey || e.metaKey || e.ctrlKey ? toggle(n.id, true) : select(n.id))}
          >
            <Box flexShrink={0} color={n.kind === "human" ? "diff.changed.fg" : "fg.muted"}>
              <StepIcon step={n} size={14} />
            </Box>
            <Text truncate flex="1 1 auto" minW="0">
              {n.label}
            </Text>
            <Text truncate flex="0 1 auto" minW="0" maxW="50%" fontSize="note" color={change ? `diff.${change}.fg` : "fg.subtle"}>
              {said}
            </Text>
            {problems.has(n.id) && (
              <Box as="span" flexShrink={0} color="diff.removed.fg" title={problems.get(n.id)}>
                <IconWarning size={12} />
              </Box>
            )}
          </Flex>
        );
      })}
    </Box>
  );
}

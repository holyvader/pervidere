import { Box, Flex, Text, textPx } from "@pervidere/design-system";
import { IconWarning } from "@pervidere/design-system/icons";
import type { LoopGraph } from "@pervidere/schema";
import { useMemo, useRef } from "react";
import type { FlowChange } from "../../lib/flowDraft.ts";
import { stepRows, useLoopEditor } from "../../lib/loopEditor.ts";
import { branchesOf, groupOf, secondLine, startIds } from "../../lib/loopGraph.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { stepEntries } from "./loopMenu.tsx";

const KIND = { agent: "step", script: "check", human: "checkpoint", end: "end", parallel: "group", contracts: "built in", event: "event", action: "action" };

/** The steps as a list (the keyboard path, A10): one tab stop, ↑ / ↓ / Home / End select, Enter goes to the Name field. */
export function StepList({ graph, problems, roles, changes = [] }: { graph: LoopGraph; problems: Map<string, string>; roles: Record<string, string>; changes?: readonly FlowChange[] }) {
  const selected = useLoopEditor((s) => s.selected);
  const box = useRef<HTMLDivElement>(null);
  const rows = useMemo(() => stepRows(graph), [graph]);
  const starts = startIds(graph);
  const current = rows.findIndex((n) => n.id === selected);
  const go = (i: number) => {
    const n = rows[Math.max(0, Math.min(rows.length - 1, i))];
    if (!n) return;
    useLoopEditor.getState().select(n.id);
    requestAnimationFrame(() => box.current?.querySelector<HTMLElement>(`[data-step="${CSS.escape(n.id)}"]`)?.focus());
  };
  return (
    <Box
      ref={box}
      role="list"
      aria-label="Steps"
      data-loop-steps=""
      tabIndex={rows.length ? undefined : -1}
      overflowY="auto"
      maxH="40%"
      flexShrink={0}
      onKeyDown={(e) => {
        const keys: Record<string, number> = { ArrowDown: current + 1, ArrowUp: current - 1, Home: 0, End: rows.length - 1 };
        if (e.key in keys) {
          e.preventDefault();
          go(keys[e.key]!);
        } else if (e.key === "Enter" && selected) {
          e.preventDefault();
          document.querySelector<HTMLInputElement>("[data-loop-step-name]")?.focus();
        }
      }}
    >
      {rows.map((n, i) => {
        const grp = groupOf(graph, n.id);
        const change = changes.find((c) => c.step === n.id)?.kind;
        return (
        <Flex
          key={n.id}
          role="listitem"
          data-step={n.id}
          onContextMenu={(e) => (useLoopEditor.getState().select(n.id), openMenu(e, () => stepEntries(n.id), n.label))}
          tabIndex={i === Math.max(0, current) ? 0 : -1}
          aria-current={n.id === selected ? "true" : undefined}
          aria-label={`${n.label}, ${grp ? `step in parallel group ${grp.label}` : KIND[n.kind]}${starts.has(n.id) ? ", start" : ""}${change ? `, ${change === "added" ? "new" : "changed"}` : ""}${problems.has(n.id) ? `, problem: ${problems.get(n.id)}` : ""}`}
          aria-expanded={n.kind === "parallel" ? true : undefined}
          align="center"
          gap="2"
          px="3"
          ml={grp ? "16px" : undefined}
          borderLeftWidth={grp ? "1px" : undefined}
          borderColor="border"
          h="28px"
          cursor="pointer"
          fontSize={textPx(12)}
          bg={n.id === selected ? "selection.rowBg" : undefined}
          _hover={{ bg: n.id === selected ? "selection.rowBg" : "bg.subtle" }}
          onClick={() => go(i)}
        >
          <Text truncate flex="1" minW="0">
            {n.label}{" "}
            <Text as="span" color="fg.muted" fontSize={textPx(11)}>
              {KIND[n.kind]} · {n.kind === "parallel" ? `${branchesOf(graph, n.id).length} in parallel` : secondLine(n, undefined, n.kind === "agent" ? roles[n.agent] : undefined)}
            </Text>
          </Text>
          {change && <Text fontSize={textPx(10.5)} color={`diff.${change}.fg`}>{change === "added" ? "New" : "Changed"}</Text>}
          {starts.has(n.id) && <Text fontSize={textPx(10.5)} color="fg.muted">Start</Text>}
          {problems.has(n.id) && <IconWarning size={12} color="var(--chakra-colors-diff-removed-fg)" />}
        </Flex>
        );
      })}
    </Box>
  );
}

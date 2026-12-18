import { Box, chakra, Flex, Popover, Text, textPx } from "@rae/design-system";
import type { AgentLimit } from "@rae/schema";
import { useState } from "react";
import { useAgent } from "../../lib/agent.ts";
import { headlineLimit, limitGroups, limitsText, resetText } from "../../lib/planLimits.ts";
import { openMenu } from "../menus/menuHost.ts";
import { limitsMenu } from "./conversationMenu.tsx";

/*
 * The claude.ai plan's limits in the Claude panel's bar (Bart, 2026-12-18): a ring with how much of
 * the session is left; a click lists every meter by group (session, weekly…) with when it resets.
 * Nothing shows with an API key (Claude Code reports no plan limits then).
 */

/** The theme colour for a meter: the server's grading, else by what's left. */
const toneOf = (l: AgentLimit) => (l.severity === "critical" || l.percent >= 90 ? "diff.removed.fg" : l.severity === "warning" || l.percent >= 75 ? "diff.changed.fg" : "fg.muted");

/** A ring filled by what's left, the number inside (compact: the bar has little room). */
function Ring({ left, tone, size = 20 }: { left: number; tone: string; size?: number }) {
  const r = size / 2 - 1.5;
  const c = 2 * Math.PI * r;
  return (
    <Box as="span" position="relative" display="inline-flex" alignItems="center" justifyContent="center" w={`${size}px`} h={`${size}px`} color={tone} aria-hidden>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} style={{ position: "absolute", inset: 0 }}>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--chakra-colors-border-emphasized)" strokeWidth="1.5" />
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeDasharray={`${(c * left) / 100} ${c}`} transform={`rotate(-90 ${size / 2} ${size / 2})`} />
      </svg>
      <Text as="span" fontFamily="mono" fontSize={textPx(8.5)} fontWeight="semibold" lineHeight="1" color={tone === "fg.muted" ? "fg.subtle" : tone}>
        {left}
      </Text>
    </Box>
  );
}

export function LimitsRing() {
  const limits = useAgent((s) => s.limits);
  const [open, setOpen] = useState(false);
  const head = limits ? headlineLimit(limits.rows) : undefined;
  if (!limits || !head) return null;
  const left = 100 - head.percent;
  const label = `${head.label}: ${left}% left${head.resetsAt ? `, ${resetText(head.resetsAt)}` : ""}`;
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      label="Plan limits"
      placement="bottom-end"
      width="260px"
      trigger={
        <chakra.button
          type="button"
          data-menu=""
          aria-label={`Plan limits. ${label}`}
          title={label}
          display="inline-flex"
          alignItems="center"
          h="22px"
          px="0.5"
          rounded="full"
          _hover={{ bg: "bg.muted" }}
          aria-pressed={open}
          onContextMenu={(e) => openMenu(e, () => limitsMenu(limits.rows, () => setOpen(true)), "Plan limits")}
        >
          <Ring left={left} tone={toneOf(head)} />
        </chakra.button>
      }
    >
      <Box p="3" fontSize={textPx(12)} onContextMenu={(e) => openMenu(e, () => limitsMenu(limits.rows), "Plan limits")}>
        {limitGroups(limits.rows).map(([group, rows]) => (
          <Box key={group} mb="2.5" role="group" aria-label={group}>
            <Text fontSize={textPx(10.5)} fontWeight="semibold" color="fg.subtle" textTransform="uppercase" letterSpacing="0.04em" mb="1">
              {group}
            </Text>
            {rows.map((l) => (
              <Box key={l.kind} mb="1.5" data-limit={l.kind}>
                <Flex align="baseline" gap="2">
                  <Text flex="1" minW="0" truncate>
                    {l.label}
                  </Text>
                  <Text fontFamily="mono" color={toneOf(l)} flexShrink={0}>
                    {100 - l.percent}% left
                  </Text>
                </Flex>
                <Box h="4px" mt="1" rounded="full" bg="bg.muted" overflow="hidden">
                  <Box h="full" rounded="full" bg={toneOf(l)} style={{ width: `${l.percent}%` }} />
                </Box>
                {l.resetsAt && (
                  <Text fontSize={textPx(11)} color="fg.subtle" mt="0.5">
                    {resetText(l.resetsAt)}
                  </Text>
                )}
              </Box>
            ))}
          </Box>
        ))}
        <Text fontSize={textPx(11)} color="fg.subtle" title={limitsText(limits.rows)}>
          Updated {new Date(limits.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}, after Claude's last turn
        </Text>
      </Box>
    </Popover>
  );
}

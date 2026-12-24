import { Box, chakra, Flex, Popover, Text, textPx } from "@pervidere/design-system";
import { IconCost } from "@pervidere/design-system/icons";
import { useState } from "react";
import { useAgent, useAiName, useEngine } from "../../lib/agent.ts";
import { totalCost } from "../../lib/followClaude.ts";
import { headlineLimit, limitGroups, limitsText, limitTone, momentText, resetText, usedPercent, usedText, windowOver } from "../../lib/planLimits.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { usageMenu } from "./conversationMenu.tsx";

/*
 * What the assistant uses, in its panel's bar (Bart, 2026-12-18): a ring that fills with the plan's session
 * (no number in it: Bart, 2026-12-22); a click lists every meter by group (session, weekly…) with when it
 * resets, and what this conversation cost. With an API key (Claude Code reports no plan limits then) or
 * another assistant there's only the cost, behind a coin. Nothing to say: nothing shows.
 */

type Limit = Parameters<typeof limitTone>[0] & { resetsAt?: string };
/** A meter's fill: the accent, until it's amber or red. A window that's over fills nothing: its number is old. */
const fillOf = (l: Limit) => {
  const tone = limitTone(l);
  return tone === "fg.muted" ? "accent.solid" : tone;
};
const filled = (l: Limit) => (windowOver(l) ? 0 : usedPercent(l));

function Ring({ used, tone }: { used: number; tone: string }) {
  const r = 6.5;
  const c = 2 * Math.PI * r;
  return (
    <Box as="span" display="inline-flex" color={tone} aria-hidden>
      <svg width="18" height="18" viewBox="0 0 18 18">
        <circle cx="9" cy="9" r={r} fill="none" stroke="currentColor" strokeOpacity="0.28" strokeWidth="3.5" />
        {used > 0 && <circle cx="9" cy="9" r={r} fill="none" stroke="currentColor" strokeWidth="3.5" strokeDasharray={`${(c * used) / 100} ${c}`} transform="rotate(-90 9 9)" />}
      </svg>
    </Box>
  );
}

export function UsageButton() {
  const engine = useEngine() ?? "claude";
  const ai = useAiName();
  const known = useAgent((s) => s.limits);
  const cost = useAgent((s) => totalCost(s.items));
  const [open, setOpen] = useState(false);
  const limits = engine === "claude" ? known : undefined;
  const rows = limits?.rows ?? [];
  const head = headlineLimit(rows);
  if (!head && !cost) return null;
  const spent = `$${cost.toFixed(2)}`;
  const label = head ? `${head.label}: ${windowOver(head) ? `was ${usedPercent(head)}%` : usedText(head)}${head.resetsAt ? `, ${resetText(head.resetsAt)}` : ""}` : `This conversation: ${spent}`;
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      label="Usage"
      placement="bottom-end"
      width="280px"
      trigger={
        <chakra.button
          type="button"
          data-menu=""
          aria-label={`Usage. ${label}`}
          title={label}
          display="inline-flex"
          alignItems="center"
          justifyContent="center"
          flexShrink={0}
          h="24px"
          w="24px"
          rounded="full"
          color="fg.subtle"
          _hover={{ bg: "bg.muted" }}
          aria-pressed={open}
          onContextMenu={(e) => openMenu(e, () => usageMenu(rows, cost, () => setOpen(true)), "Usage")}
        >
          {head ? <Ring used={filled(head)} tone={fillOf(head)} /> : <IconCost size={15} />}
        </chakra.button>
      }
    >
      <Flex direction="column" gap="3" p="3" fontSize={textPx(12)} onContextMenu={(e) => openMenu(e, () => usageMenu(rows, cost), "Usage")}>
        {limitGroups(rows).map(([group, meters]) => (
          <Flex key={group} direction="column" gap="2" role="group" aria-label={group}>
            <Text fontSize={textPx(10.5)} fontWeight="semibold" color="fg.subtle" textTransform="uppercase" letterSpacing="0.04em">
              {group}
            </Text>
            {meters.map((l) => {
              const over = windowOver(l);
              return (
                <Box key={l.kind} data-limit={l.kind}>
                  <Flex align="baseline" gap="2">
                    <Text flex="1" minW="0" truncate>
                      {l.label}
                    </Text>
                    <Text fontFamily="mono" color={over ? "fg.subtle" : limitTone(l)} flexShrink={0}>
                      {over ? `was ${usedPercent(l)}%` : usedText(l)}
                    </Text>
                  </Flex>
                  <Box h="5px" mt="1" rounded="full" bg="bg.emphasized" overflow="hidden">
                    <Box h="full" rounded="full" bg={fillOf(l)} style={{ width: `${filled(l)}%` }} />
                  </Box>
                  <Text fontSize={textPx(11)} color="fg.muted" mt="1" css={{ "&::first-letter": { textTransform: "uppercase" } }}>
                    {l.resetsAt ? resetText(l.resetsAt) : "No reset time reported"}
                  </Text>
                </Box>
              );
            })}
          </Flex>
        ))}
        {cost > 0 && (
          <Flex align="baseline" gap="2" {...(head ? { pt: "3", borderTopWidth: "1px", borderColor: "border.muted" } : {})}>
            <Text flex="1">This conversation</Text>
            <Text fontFamily="mono">{spent}</Text>
          </Flex>
        )}
        {limits && head && (
          <Text fontSize={textPx(11)} color="fg.subtle" title={limitsText(rows)}>
            Updated {momentText(limits.at)}, after {ai}'s last turn{rows.some((l) => windowOver(l)) ? ". New numbers come with the next one." : ""}
          </Text>
        )}
      </Flex>
    </Popover>
  );
}

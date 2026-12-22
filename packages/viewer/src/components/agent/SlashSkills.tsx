import { Box, chakra, Flex, Text, textPx } from "@pervidere/design-system";
import type { SkillDef } from "@pervidere/schema";
import { useEffect, useRef } from "react";
import { openMenu } from "../menus/menuHost.ts";
import { skillMenu } from "./conversationMenu.tsx";

/*
 * The list "/" opens over the Claude message box: the project's and your skills, filtered as you type.
 * ↑ / ↓ move, Enter or Tab picks, Esc closes (keys handled by the composer); a click picks too.
 */

export function SlashSkills({ skills, active, off, loading, onPick, onHover }: { skills: SkillDef[]; active: number; off: readonly string[]; loading: boolean; onPick: (s: SkillDef) => void; onHover: (i: number) => void }) {
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    list.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);
  return (
    <Box
      position="absolute"
      left="0"
      right="0"
      bottom="calc(100% + 4px)"
      zIndex="2"
      bg="bg.panel"
      borderWidth="1px"
      borderColor="border.emphasized"
      rounded="l2"
      boxShadow="md"
      py="1"
      fontSize={textPx(12)}
      data-testid="slash-skills"
    >
      <Text px="2.5" pb="1" fontSize={textPx(10.5)} fontWeight="semibold" color="fg.subtle" textTransform="uppercase" letterSpacing="0.04em">
        Skills
      </Text>
      <Box ref={list} role="listbox" id="pv-slash-skills" aria-label="Skills" maxH="220px" overflowY="auto">
        {skills.map((s, i) => {
          const isOff = off.includes(s.name);
          return (
            <chakra.div
              key={`${s.source}:${s.name}`}
              role="option"
              id={`pv-slash-${i}`}
              data-index={i}
              aria-selected={i === active}
              display="flex"
              alignItems="baseline"
              gap="2"
              px="2.5"
              py="1"
              cursor="pointer"
              bg={i === active ? "bg.muted" : undefined}
              opacity={isOff ? 0.6 : 1}
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => onHover(i)}
              onClick={() => onPick(s)}
              onContextMenu={(e) => openMenu(e, () => skillMenu(s, () => onPick(s)), `/${s.name}`)}
            >
              <Text as="span" fontFamily="mono" flexShrink={0} color="fg">
                /{s.name}
              </Text>
              <Text as="span" color="fg.subtle" truncate minW="0" flex="1" title={s.description}>
                {s.description}
              </Text>
              <Text as="span" fontSize={textPx(10.5)} color="fg.subtle" flexShrink={0}>
                {isOff ? "off" : s.source === "user" ? "yours" : "project"}
              </Text>
            </chakra.div>
          );
        })}
        {!skills.length && (
          <Flex px="2.5" py="1.5" color="fg.subtle">
            {loading ? "Reading the skills…" : "No skill matches. Agents & skills (the panel's book icon) makes new ones."}
          </Flex>
        )}
      </Box>
    </Box>
  );
}

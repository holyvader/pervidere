import { Box, chakra, Flex, Text, textPx } from "@pervidere/design-system";
import { Fragment, useEffect, useRef } from "react";
import type { SlashItem } from "../../lib/slashCommands.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { commandMenu, skillMenu } from "./conversationMenu.tsx";

/*
 * The list "/" opens over the Claude message box: Claude Code's commands (at the message's start), then
 * the project's and your skills, filtered as you type. ↑ / ↓ move, Enter picks (a command with nothing
 * to add runs), Tab writes it, Esc closes (keys handled by the composer); a click picks too.
 */

interface Props {
  items: SlashItem[];
  active: number;
  off: readonly string[];
  loading: boolean;
  /** `write`: only put it in the box, even when it could run at once. */
  onPick: (it: SlashItem, write?: boolean) => void;
  onHover: (i: number) => void;
}

function Group({ label }: { label: string }) {
  return (
    <Text role="presentation" px="2.5" pt="1" pb="1" fontSize={textPx(10.5)} fontWeight="semibold" color="fg.subtle" textTransform="uppercase" letterSpacing="0.04em">
      {label}
    </Text>
  );
}

export function SlashList({ items, active, off, loading, onPick, onHover }: Props) {
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // the first row brings its group's name along
    if (active === 0) list.current?.scrollTo({ top: 0 });
    else list.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);
  return (
    <Box position="absolute" left="0" right="0" bottom="calc(100% + 4px)" zIndex="2" bg="bg.panel" borderWidth="1px" borderColor="border.emphasized" rounded="l2" boxShadow="md" py="1" fontSize={textPx(12)} data-testid="slash-skills">
      <Box ref={list} role="listbox" id="pv-slash-skills" aria-label="Commands and skills" maxH="260px" overflowY="auto">
        {items.map((it, i) => {
          const c = it.command;
          const name = c?.name ?? it.skill!.name;
          const description = c?.description ?? it.skill!.description;
          const isOff = !c && off.includes(name);
          const pick = () => onPick(it);
          return (
            <Fragment key={c ? `command:${name}` : `${it.skill!.source}:${name}`}>
              {(i === 0 || !items[i - 1]!.command !== !c) && <Group label={c ? "Commands" : "Skills"} />}
              <chakra.div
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
                onClick={pick}
                onContextMenu={(e) => openMenu(e, () => (c ? commandMenu(c, pick, () => onPick(it, true)) : skillMenu(it.skill!, pick)), `/${name}`)}
              >
                <Text as="span" fontFamily="mono" flexShrink={0} color={c ? "accent.fg" : "kind.function.fg"}>
                  /{name}
                </Text>
                {c?.hint && (
                  <Text as="span" fontFamily="mono" fontSize={textPx(11)} flexShrink={0} color="fg.subtle">
                    {c.hint}
                  </Text>
                )}
                <Text as="span" color="fg.muted" truncate minW="0" flex="1" title={description}>
                  {description}
                </Text>
                <Text as="span" fontSize={textPx(10.5)} color="fg.subtle" flexShrink={0}>
                  {c ? c.aliases?.map((a) => `/${a}`).join(" ") : isOff ? "off" : it.skill!.source === "user" ? "yours" : "project"}
                </Text>
              </chakra.div>
            </Fragment>
          );
        })}
        {!items.length && (
          <Flex px="2.5" py="1.5" color="fg.subtle">
            {loading ? "Reading the skills…" : "No command or skill matches. Agents & skills (the panel's book icon) makes new ones."}
          </Flex>
        )}
      </Box>
    </Box>
  );
}

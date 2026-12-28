import { Box, chakra, Flex, Spinner, Text, textPx } from "@pervidere/design-system";
import { Fragment, useEffect, useRef } from "react";
import { slashGroup, type SlashItem, slashName } from "../../lib/slashCommands.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { commandMenu, mcpAskMenu, mcpCommandMenu, skillMenu } from "./conversationMenu.tsx";

/*
 * The list "/" opens over the Claude message box: Claude Code's commands (at the message's start), then
 * the project's and your skills, then what the MCP servers offer, filtered as you type. ↑ / ↓ move, Enter picks (a command with nothing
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
          const name = slashName(it);
          const description = it.ask ? (it.ask === "asking" ? "Starting them…" : "Starts them to ask what they offer") : (c ?? it.skill ?? it.mcp).description;
          const isOff = !!it.skill && off.includes(name);
          const pick = () => onPick(it);
          return (
            <Fragment key={`${slashGroup(it)}:${it.skill?.source ?? ""}:${name}`}>
              {(i === 0 || slashGroup(items[i - 1]!) !== slashGroup(it)) && <Group label={slashGroup(it)} />}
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
                onContextMenu={(e) => openMenu(e, () => (c ? commandMenu(c, pick, () => onPick(it, true)) : it.skill ? skillMenu(it.skill, pick) : it.mcp ? mcpCommandMenu(it.mcp, pick) : mcpAskMenu(pick, it.ask === "asking")), name ? `/${name}` : "MCP servers")}
              >
                {it.ask ? (
                  <Text as="span" flexShrink={0} color="accent.fg">
                    Show the MCP servers' commands
                  </Text>
                ) : (
                  // an MCP command's name can be long: its end is cut before the description goes
                  <Text as="span" fontFamily="mono" flexShrink={it.mcp ? 1 : 0} maxW={it.mcp ? "65%" : undefined} truncate={!!it.mcp} title={it.mcp ? `/${name}` : undefined} color={c ? "accent.fg" : it.mcp ? "kind.hook.fg" : "kind.function.fg"}>
                    /{name}
                  </Text>
                )}
                {c?.hint && (
                  <Text as="span" fontFamily="mono" fontSize={textPx(11)} flexShrink={0} color="fg.subtle">
                    {c.hint}
                  </Text>
                )}
                <Text as="span" color="fg.muted" truncate minW="0" flex="1" title={description}>
                  {it.skill?.title && <Text as="span" color="fg">{it.skill.title} · </Text>}
                  {description}
                </Text>
                <Text as="span" fontSize={textPx(10.5)} color="fg.subtle" flexShrink={0}>
                  {c ? c.aliases?.map((a) => `/${a}`).join(" ") : it.mcp ? it.mcp.server : it.ask ? (it.ask === "asking" ? <Spinner size="xs" /> : null) : isOff ? "off" : it.skill.source === "user" ? "yours" : "project"}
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

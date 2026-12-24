import { Box, chakra, Flex, Text, textPx } from "@pervidere/design-system";
import { IconChevronDown, IconChevronRight, IconDone, IconInProgress, IconPending } from "@pervidere/design-system/icons";
import type { AgentTodo } from "@pervidere/schema";
import { useState } from "react";
import { aiName, useAgent } from "../../lib/agent.ts";
import { copyText } from "../menus/elementMenu.tsx";
import { openMenu } from "../../lib/menuHost.ts";

/**
 * Claude's task list (TodoWrite) above the composer: "Tasks 1/3", collapsible, read-only rows. Folded
 * by the user, it opens again when a new list comes (a turn changing it). Absent with no list.
 */
export function TasksStrip() {
  const todos = useAgent((s) => s.todos);
  // folded for the list it was folded on: a newer list opens it again (derived, no effect)
  const [foldedOn, setFoldedOn] = useState<AgentTodo[] | undefined>();
  if (!todos?.length) return null;
  const open = foldedOn !== todos;
  const done = todos.filter((t) => t.status === "completed").length;
  return (
    <Box mb="2" fontSize={textPx(12)}>
      <chakra.button
        type="button"
        aria-expanded={open}
        display="flex"
        alignItems="center"
        gap="1"
        h="26px"
        w="full"
        color="fg.muted"
        _hover={{ color: "fg" }}
        onClick={() => setFoldedOn(open ? todos : undefined)}
      >
        {open ? <IconChevronDown size={13} /> : <IconChevronRight size={13} />}
        <Text as="span" fontWeight="medium">
          Tasks {done}/{todos.length}
        </Text>
      </chakra.button>
      {open && (
        <Box
          as="ul"
          role="list"
          aria-label={`${aiName()}'s tasks`}
          onContextMenu={(e) => {
            const li = (e.target as HTMLElement).closest("li");
            const t = li ? todos[[...(li.parentElement?.children ?? [])].indexOf(li)] : undefined;
            openMenu(e, [
              ...(t ? [{ type: "item" as const, value: "copy", label: "Copy task", onSelect: () => copyText(t.text, "the task") }] : []),
              { type: "item", value: "copy-all", label: "Copy task list", onSelect: () => copyText(todos.map((x) => `${x.status === "completed" ? "[x]" : "[ ]"} ${x.text}`).join("\n"), "the tasks") },
              { type: "separator" },
              { type: "item", value: "fold", label: "Fold the list", onSelect: () => setFoldedOn(todos) },
            ]);
          }} maxH={`${5 * 22}px`} overflowY="auto" listStyleType="none" m="0" p="0">
          {todos.map((t, i) => (
            <Flex as="li" key={i} align="center" gap="2" h="22px" pl="1" data-status={t.status} title={`${t.text}: ${t.status === "completed" ? "done" : t.status === "in_progress" ? "in progress" : "to do"}`}>
              <Box as="span" display="inline-flex" color={t.status === "completed" ? "diff.added.fg" : t.status === "in_progress" ? "fg" : "fg.subtle"}>
                {t.status === "completed" ? <IconDone size={13} /> : t.status === "in_progress" ? <IconInProgress size={13} /> : <IconPending size={13} />}
              </Box>
              <Text as="span" truncate color={t.status === "completed" ? "fg.muted" : "fg"}>
                {t.text}
              </Text>
            </Flex>
          ))}
        </Box>
      )}
    </Box>
  );
}

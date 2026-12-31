import { Box, Button, chakra, Flex, Text } from "@pervidere/design-system";
import { IconPlan } from "@pervidere/design-system/icons";
import { useState } from "react";
import { type AgentItem, implementPlan, useAgent } from "../../lib/agent.ts";
import { useChatAt } from "./chatAt.ts";
import { type LinkOf, Markdown } from "./Markdown.tsx";


/**
 * A finished plan (plan mode): its Markdown, and on the latest one with no message after it (D7)
 * **Revise** (the composer asks what should change, Mode stays Plan) and **Implement**. Older ones
 * fold to three lines with "Show plan". ⌘Enter on the focused card implements it.
 */
export function PlanCard({ item, active, linkOf }: { item: Extract<AgentItem, { kind: "plan" }>; active: boolean; linkOf?: LinkOf }) {
  // the latest plan has its buttons only once its turn ended; the panel's box may still be starting another
  const at = useChatAt();
  const running = useAgent((s) => s.running) && !at;
  const implement = (mode?: "default") => implementPlan(mode, at);
  const [open, setOpen] = useState(false);
  const folded = !active && !open;
  return (
    <Box
      role="article"
      aria-label="Plan"
      tabIndex={active ? 0 : undefined}
      borderWidth="1px"
      borderColor="border.emphasized"
      w="full"
      className="pv-cut pv-cut--lg"
      bg="bg.panel"
      p="4"
      onKeyDown={(e) => {
        if (active && (e.metaKey || e.ctrlKey) && e.key === "Enter") {
          e.preventDefault();
          implement();
        }
      }}
    >
      <Flex align="center" gap="2" mb="1.5">
        <IconPlan size={14} />
        <Text fontWeight="medium" flex="1">
          Plan
        </Text>
        {active && (
          <Text fontSize="note" color="fg.subtle">
            Ready
          </Text>
        )}
      </Flex>
      <Box maxH={folded ? "3lh" : "320px"} overflowY={folded ? "hidden" : "auto"}>
        <Markdown text={item.text} linkOf={linkOf} />
      </Box>
      {!active && (
        <chakra.button type="button" mt="1" fontSize="note" color="fg.subtle" _hover={{ color: "fg" }} onClick={() => setOpen((o) => !o)}>
          {open ? "Fold plan" : "Show plan"}
        </chakra.button>
      )}
      {active && (
        <Flex gap="2" mt="2.5" justify="flex-end">
          {!at && (
            <Button size="xs" variant="outline" disabled={running} onClick={() => useAgent.getState().revise()}>
              Revise
            </Button>
          )}
          <Button size="xs" variant="outline" disabled={running} title="Implement in Ask before edits: you approve each edit and command" onClick={() => implement("default")}>
            Implement with approvals
          </Button>
          <Button size="xs" colorPalette="accent" disabled={running} title="Implement in Accept edits: project edits go ahead" onClick={() => implement()}>
            Implement
          </Button>
        </Flex>
      )}
    </Box>
  );
}

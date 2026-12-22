import { ActionIconButton, HStack } from "@pervidere/design-system";
import { useStore } from "@xyflow/react";
import { useCallback } from "react";
import { nodeActions } from "../nodes/nodeActionList.tsx";
import type { ElementFlowNode } from "../nodes/types.ts";

/**
 * A drawn node's actions (expand, tidy up, remove only the file…), in the details panel: the same
 * ones the node offered on hover, from its canvas data, so only what would add something shows.
 * Nothing when the element isn't drawn (or nothing is left to add).
 */
export function NodeActionBar({ id }: { id: string }) {
  const flowNode = useStore(useCallback((s) => s.nodeLookup.get(id) as ElementFlowNode | undefined, [id]));
  if (!flowNode?.data) return null;
  const actions = nodeActions(flowNode.data, flowNode.type === "frame", 15);
  if (!actions.length) return null;
  return (
    <HStack gap="0" bg="bg.emphasized" rounded="l2" p="2px" wrap="wrap" role="toolbar" aria-label="Node actions">
      {actions.map((a) => (
        <ActionIconButton key={a.label} label={a.label} icon={a.icon} size="2xs" onClick={a.run} />
      ))}
    </HStack>
  );
}

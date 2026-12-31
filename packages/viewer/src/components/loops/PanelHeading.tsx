import { Flex, Text } from "@pervidere/design-system";
import type { ReactNode } from "react";

/** A part of the flow editor's panel: its name, and a count or a tool at the right. */
export function PanelHeading({ children, aside }: { children: ReactNode; aside?: ReactNode }) {
  return (
    <Flex align="center" justify="space-between" gap="2" minH="var(--pv-row-h)" mt="3">
      <Text as="h3" fontWeight="semibold" truncate>
        {children}
      </Text>
      {aside !== undefined && (
        <Text as="span" fontSize="note" color="fg.subtle" flexShrink={0}>
          {aside}
        </Text>
      )}
    </Flex>
  );
}

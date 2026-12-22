import { Box } from "@pervidere/design-system";
import type { ComponentProps } from "react";

/** A view's body inside its container: the container draws the edge, width and fold (R1). */
export function ViewBody({ children, ...rest }: ComponentProps<typeof Box>) {
  return (
    <Box h="full" minH="0" overflowY="auto" bg="panel.bg" position="relative" {...rest}>
      {children}
    </Box>
  );
}

import { Box } from "@pervidere/design-system";
import { useEffect, useRef } from "react";
import { menuOn } from "../../lib/menuHost.ts";
import { outputEntries } from "./toolOutputMenu.ts";

/** What a tool printed (a git hook that refused a commit), as it is; long output scrolls, from its end. */
export function ToolOutput({ text }: { text: string }) {
  const box = useRef<HTMLPreElement>(null);
  useEffect(() => {
    // braces: scrollTo gives a promise in newer browsers, which isn't a cleanup
    box.current?.scrollTo({ top: box.current.scrollHeight });
  }, []);
  return (
    <Box
      as="pre"
      tabIndex={0}
      data-menu=""
      aria-label="Output"
      ref={box}
      onContextMenu={menuOn(() => outputEntries(text))}
      fontFamily="mono"
      fontSize="note"
      color="fg.muted"
      bg="bg.subtle"
      borderWidth="1px"
      borderColor="border.muted"
      px="3"
      py="2"
      my="2"
      maxH="240px"
      maxW="720px"
      overflow="auto"
      whiteSpace="pre-wrap"
      overflowWrap="anywhere"
    >
      {text}
    </Box>
  );
}

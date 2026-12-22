import { chakra } from "@pervidere/design-system";
import type { ReactNode } from "react";
import { showOnDiagram } from "../../lib/agent.ts";
import { openElementMenu } from "../menus/elementMenuHost.ts";

/** A file or element the panel mentions, as a link: a click shows it on the diagram, centred. */
export function Mention({ id, children }: { id: string; children: ReactNode }) {
  return (
    <chakra.button
      type="button"
      onClick={() => showOnDiagram(id)}
      onContextMenu={(e) => openElementMenu(e, id)}
      title="Show on the diagram"
      display="inline"
      p="0"
      m="0"
      font="inherit"
      color="inherit"
      textAlign="inherit"
      bg="transparent"
      cursor="pointer"
      textDecoration="underline"
      textDecorationStyle="dotted"
      textDecorationColor="fg.subtle"
      textUnderlineOffset="2px"
      css={{ overflowWrap: "anywhere" }}
      _hover={{ textDecorationStyle: "solid", textDecorationColor: "currentColor", color: "fg" }}
      _focusVisible={{ outline: "1.5px solid var(--chakra-colors-selection-solid)", outlineOffset: "1px", rounded: "2px" }}
    >
      {children}
    </chakra.button>
  );
}

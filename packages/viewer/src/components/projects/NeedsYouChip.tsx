import { Box, textPx, Tooltip } from "@pervidere/design-system";
import { openMenu } from "../../lib/menuHost.ts";
import { nameOf, needsYouMenuEntries, showNeedsYou, useNeedsYou } from "./needsYou.tsx";
import { openRow } from "./projectActions.ts";
import "./projects.css";

/**
 * The top bar's "N needs you" (design board 5): Claude waits for an answer in that many open folders.
 * A click shows them in the Projects panel; nothing shows while no one waits.
 */
export function NeedsYouChip() {
  const dirs = useNeedsYou();
  if (!dirs.length) return null;
  const open = (dir: string) => void openRow({ dir, state: "open" });
  return (
    <Tooltip content={dirs.map(nameOf).join("\n")}>
      <Box
        as="button"
        className="pv-proj__needs"
        data-needs-you=""
        data-menu=""
        flexShrink={0}
        fontSize={textPx(12)}
        onClick={showNeedsYou}
        onContextMenu={(e: React.MouseEvent) => openMenu(e, needsYouMenuEntries(dirs, open, showNeedsYou), "Needs you")}
      >
        <span className="pv-proj__needs-dot" />
        {dirs.length} needs you
      </Box>
    </Tooltip>
  );
}

import { IconCollapseAll, IconExpandAll, IconFilter } from "@pervidere/design-system/icons";
import { OPEN_FIND } from "../../lib/findText.ts";
import { isMac } from "../../lib/keymap.ts";
import { ToolButton, ToolDivider, ToolIcon } from "../StatusBar.tsx";

/*
 * The tools the Render tree and the Call tree share, in one order (contract LOOK-R21): Filter, then
 * Expand all and Collapse all with their names. What only one of them has goes before (Locate) or
 * after them (Callees / Callers).
 */

/** Opens the view's filter (ViewFind), as ⌥⌘F does. */
export const openTreeFilter = () => void window.dispatchEvent(new Event(OPEN_FIND));

export function TreeTools({ folds }: { /** Left out where the list has nothing to fold. */ folds?: { expand: () => void; collapse: () => void; /** Why Expand all is off. */ off?: string } }) {
  return (
    <>
      <ToolIcon label={`Filter (${isMac ? "⌥⌘F" : "Ctrl+Alt+F"})`} icon={<IconFilter />} onClick={openTreeFilter} />
      {folds && (
        <>
          <ToolDivider />
          <ToolButton name="Expand all" label={folds.off ? `Expand all: ${folds.off}` : "Expand all"} icon={<IconExpandAll />} disabled={!!folds.off} onClick={folds.expand} />
          <ToolButton name="Collapse all" label="Collapse all" icon={<IconCollapseAll />} onClick={folds.collapse} />
        </>
      )}
    </>
  );
}

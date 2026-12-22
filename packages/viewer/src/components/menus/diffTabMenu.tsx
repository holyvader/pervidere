import type { MenuEntry } from "@pervidere/design-system";
import { IconCode } from "@pervidere/design-system/icons";
import { setTabDiff } from "../../lib/codeEditor.ts";

/**
 * A diff tab (a Changes row opens its file as a diff): the way back to the file's current code (AC3),
 * first in the code's right-click menu and the tab's. Empty when the tab isn't a diff. Esc does the same.
 */
export function currentFileGroup(file: string, diffOn: boolean): MenuEntry[] {
  return diffOn ? [{ type: "item", value: "current", label: "Open current file", icon: <IconCode size={14} />, hint: "Esc", onSelect: () => setTabDiff(file, false) }] : [];
}

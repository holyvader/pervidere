import type { MenuEntry } from "@pervidere/design-system";
import { IconCopy, IconFocus } from "@pervidere/design-system/icons";
import type { Snapshot } from "@pervidere/schema";
import { servedName } from "../../graph/served.ts";
import { copyText, I } from "../menus/elementMenu.tsx";
import { viewMenuEntries } from "./viewMenu.tsx";

/* The right-click menus of the endpoints a file answers (ServedSection.tsx). Tested in test/served.test.ts. */

/** One endpoint: its calls alone, then the element menu of its route. */
export function servedEntries(id: string, act: { picked: boolean; toggle: () => void }): MenuEntry[] {
  return viewMenuEntries(id, [{ type: "item", value: "alone", label: act.picked ? "Show the whole file" : "Show this endpoint alone", icon: <IconFocus size={I} />, onSelect: act.toggle }]);
}

/** The headline: the whole file again, the list as text. */
export function servedHeadEntries(s: Snapshot, routes: string[], act: { picked?: string; showAll: () => void }): MenuEntry[] {
  return [
    { type: "item", value: "all", label: "Show the whole file", icon: <IconFocus size={I} />, disabled: !act.picked, onSelect: act.showAll },
    { type: "separator" },
    { type: "item", value: "copy", label: "Copy as text", icon: <IconCopy size={I} />, onSelect: () => copyText(routes.map((r) => servedName(s.nodes[r], r)).join("\n"), "the endpoints") },
  ];
}

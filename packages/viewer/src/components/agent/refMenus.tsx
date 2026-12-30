import type { MenuEntry } from "@pervidere/design-system";
import { IconClose, IconPlus } from "@pervidere/design-system/icons";
import { useAgent } from "../../lib/agent.ts";
import type { AgentRef } from "../../lib/agentRefs.ts";
import { openCode } from "../../lib/codeEditor.ts";
import { useExplorer } from "../../store.ts";
import { elementMenu } from "../menus/elementMenu.tsx";
import { copyText, groups, I } from "../menus/menuParts.ts";

/** A ref's menu: an element's own while the diagram has it, else its place; `last` after it. */
export function refEntries(r: AgentRef, last: MenuEntry[]): MenuEntry[] {
  const snap = useExplorer.getState().snapshot;
  const live = !!snap && (r.id.startsWith("dir:") || !!snap.nodes[r.id]) && snap.diff?.nodes[r.id] !== "removed";
  const where = whereOf(r);
  return live && !r.lines
    ? elementMenu(r.id, { destructive: last })
    : groups(
        r.path ? [{ type: "item", value: "open", label: "Open in Code", onSelect: () => (useExplorer.getState().setViewMode("code"), openCode({ file: r.path!, line: r.lines?.[0] ?? 1 })) }] : [],
        [{ type: "item", value: "copy", label: "Copy path:lines", onSelect: () => copyText(where ?? r.label, "the place") }],
        last,
      );
}
export const whereOf = (r: AgentRef) => (r.lines ? `${r.path}:${r.lines[0]}${r.lines[1] !== r.lines[0] ? `-${r.lines[1]}` : ""}` : r.path);

/** The chip's menu: on or off, then what it stands for. */
export function pointedEntries(refs: readonly AgentRef[], on: boolean): MenuEntry[] {
  const flip: MenuEntry = { type: "item", value: "include", label: on ? "Don't include it" : "Include it", icon: on ? <IconClose size={I} /> : <IconPlus size={I} />, onSelect: () => useAgent.getState().setIncludePointed(!on) };
  return groups([flip], refs.length === 1 ? refEntries(refs[0]!, []) : [{ type: "item", value: "copy", label: "Copy their paths", onSelect: () => copyText(refs.map((r) => whereOf(r) ?? r.label).join("\n"), "the paths") }]);
}

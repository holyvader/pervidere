import type { MenuEntry } from "@pervidere/design-system";
import { IconAgent, IconCopy, IconOpen } from "@pervidere/design-system/icons";
import type { EditorState } from "@codemirror/state";
import { useAgent } from "../../lib/agent.ts";
import { openCode } from "../../lib/codeEditor.ts";
import { type KeyLevel, keyPathOf } from "../../lib/keyLevels.ts";
import { copyText, groups, I } from "./menuParts.ts";

/*
 * A YAML or JSON file's keys and list items as menus: the right-click of one (the breadcrumb, a pinned
 * line), and the breadcrumb's picker, which lists what stands beside one.
 */

/** The right-click menu of the last of `levels` (the ones around it come first). */
export function keyLevelEntries(file: string, levels: readonly KeyLevel[]): MenuEntry[] {
  const at = levels.at(-1);
  if (!at) return [];
  const path = keyPathOf(levels);
  return groups(
    [{ type: "item", value: "go", label: "Go to it", hint: `:${at.line}`, icon: <IconOpen size={I} />, onSelect: () => openCode({ file, line: at.line, col: at.col }) }],
    [
      {
        type: "submenu",
        value: "copy",
        label: "Copy",
        icon: <IconCopy size={I} />,
        entries: [
          { type: "item", value: "copy:keypath", label: "Key path", hint: path, onSelect: () => copyText(path, "key path") },
          ...(at.item ? [] : [{ type: "item" as const, value: "copy:key", label: "Key", hint: at.label, onSelect: () => copyText(at.label, "key") }]),
          { type: "item", value: "copy:line", label: "Path:line", hint: `:${at.line}`, onSelect: () => copyText(`${file}:${at.line}`, "path and line") },
        ],
      },
    ],
    [{ type: "item", value: "ask", label: `Ask Claude about ${at.label}`, icon: <IconAgent size={I} />, onSelect: () => useAgent.getState().attachLines(file, at.line, at.endLine) }],
  );
}

/** A lockfile's map has thousands of keys: the ones around the caret's. */
const PICKER_MAX = 100;

/** How a list item starts: YAML's first line, without its dash; JSON's first fields, on one line, without its brackets. */
function itemText(state: EditorState, l: KeyLevel): string {
  const text = state.sliceDoc(l.from, Math.min(l.to, l.from + 200));
  if (text.startsWith("- ")) return text.slice(2).split("\n")[0]!.trim();
  const line = text.replace(/\s+/g, " ").trim();
  if (!/^[{[]/.test(line) || /^[{[] ?[}\]]/.test(line)) return line;
  const inside = l.to - l.from > 200 ? line.slice(1) : line.slice(1).replace(/[}\]]$/, "");
  return inside.trim();
}

/** Keys or items to go to; an item is told by how it starts. `at`: the offset of the one the caret is in. */
export function keyPickEntries(file: string, state: EditorState, levels: readonly KeyLevel[], at?: number): MenuEntry[] {
  const here = Math.max(0, levels.findIndex((l) => l.from === at));
  const first = Math.max(0, Math.min(here - PICKER_MAX / 2, levels.length - PICKER_MAX));
  const shown = levels.slice(first, first + PICKER_MAX);
  const more = (n: number, where: string): MenuEntry[] => (n > 0 ? [{ type: "item", value: `more:${where}`, label: `${n} more ${where}`, disabled: true, onSelect: () => {} }] : []);
  return [
    ...more(first, "above"),
    ...shown.map((l): MenuEntry => {
      const text = l.item ? itemText(state, l) : "";
      return { type: "item", value: `level:${l.from}`, label: text ? `${l.label} ${text.length > 48 ? `${text.slice(0, 47)}…` : text}` : l.label, hint: `:${l.line}`, onSelect: () => openCode({ file, line: l.line, col: l.col }) };
    }),
    ...more(levels.length - first - shown.length, "below"),
  ];
}

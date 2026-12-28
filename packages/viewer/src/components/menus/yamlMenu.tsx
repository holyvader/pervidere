import type { MenuEntry } from "@pervidere/design-system";
import { IconAgent, IconCopy, IconOpen } from "@pervidere/design-system/icons";
import type { EditorState } from "@codemirror/state";
import { useAgent } from "../../lib/agent.ts";
import { openCode } from "../../lib/codeEditor.ts";
import { type YamlLevel, yamlPath } from "../../lib/yamlLevels.ts";
import { copyText, groups, I } from "./menuParts.ts";

/*
 * A YAML file's keys and list items as menus: the right-click of one (the breadcrumb, a pinned
 * line), and the breadcrumb's picker, which lists what stands beside one.
 */

/** The right-click menu of the last of `levels` (the ones around it come first). */
export function yamlLevelEntries(file: string, levels: readonly YamlLevel[]): MenuEntry[] {
  const at = levels.at(-1);
  if (!at) return [];
  const path = yamlPath(levels);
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

/** Keys or items to go to; an item is told by its own first line. `at`: the offset of the one the caret is in. */
export function yamlPickEntries(file: string, state: EditorState, levels: readonly YamlLevel[], at?: number): MenuEntry[] {
  const here = Math.max(0, levels.findIndex((l) => l.from === at));
  const first = Math.max(0, Math.min(here - PICKER_MAX / 2, levels.length - PICKER_MAX));
  const shown = levels.slice(first, first + PICKER_MAX);
  const more = (n: number, where: string): MenuEntry[] => (n > 0 ? [{ type: "item", value: `more:${where}`, label: `${n} more ${where}`, disabled: true, onSelect: () => {} }] : []);
  return [
    ...more(first, "above"),
    ...shown.map((l): MenuEntry => {
      const text = l.item ? state.doc.line(l.line).text.slice(l.col).replace(/^-\s*/, "").trim() : "";
      return { type: "item", value: `level:${l.from}`, label: text ? `${l.label} ${text.length > 48 ? `${text.slice(0, 47)}…` : text}` : l.label, hint: `:${l.line}`, onSelect: () => openCode({ file, line: l.line, col: l.col }) };
    }),
    ...more(levels.length - first - shown.length, "below"),
  ];
}

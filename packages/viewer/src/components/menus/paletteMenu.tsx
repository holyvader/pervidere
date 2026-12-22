import type { MenuEntry } from "@pervidere/design-system";
import { IconCopy } from "@pervidere/design-system/icons";
import { keyHint } from "../../lib/keymap.ts";
import { copyText, groups, I, later } from "./elementMenu.tsx";
import { pathCopySubmenu, revealEntries } from "./fileMenu.tsx";

/*
 * The right-click menu of a quick open row (CodePalette: ⌘P files, # / @ symbols, / routes, > commands,
 * : line). Rows that are elements (a scanned file, a symbol, a route) use the shared element menu
 * (`openElementMenu`); this is for the rest: a file the snapshot doesn't hold, a command, a line.
 */
export type PaletteRowTarget =
  | { kind: "file"; path: string; open: () => void }
  | { kind: "command"; label: string; run: () => void }
  | { kind: "line"; label: string; run: () => void };

export function paletteRowEntries(t: PaletteRowTarget): MenuEntry[] {
  if (t.kind === "file")
    return groups([{ type: "item", value: "open", label: "Open", onSelect: t.open }], [pathCopySubmenu(t.path), ...revealEntries(t.path)]);
  if (t.kind === "command")
    return groups(
      [{ type: "item", value: "run", label: "Run command", onSelect: t.run }],
      [{ type: "submenu", value: "copy", label: "Copy", icon: <IconCopy size={I} />, entries: [{ type: "item", value: "copy:name", label: "Command name", onSelect: () => copyText(t.label, "command name") }] }],
    );
  return [{ type: "item", value: "go", label: t.label, onSelect: t.run }];
}

export type PaletteMode = "files" | "project" | "symbols" | "line" | "commands" | "recent";

/** The palette's own menu, on its list's empty space and its "No … matches" line: the other pickers, then Close. */
export function paletteAreaEntries(open: (mode: PaletteMode) => void, close: () => void): MenuEntry[] {
  const go = (value: PaletteMode, label: string, hint?: string): MenuEntry => ({ type: "item", value, label, hint, onSelect: later(() => open(value)) });
  return groups(
    [go("files", "Go to file…"), go("recent", "Recent files…", keyHint("recentFiles")), go("project", "Go to symbol in the project…"), go("symbols", "Go to symbol in this file…", keyHint("symbolInFile")), go("line", "Go to line…", keyHint("line")), go("commands", "Show all commands…")],
    [{ type: "item", value: "close", label: "Close", hint: "Esc", onSelect: close }],
  );
}

import { getThemeState, tokenVar } from "@pervidere/design-system";
import type { ILink, ITheme, Terminal } from "@xterm/xterm";
import { linkPieces } from "./testsView.ts";

/* What a terminal's screen takes from the app: its colours, its font, the keys it leaves alone, links. No React. */

const token = { fg: "fg", bg: "panel.bg", red: "diff.removed.fg", redBright: "diff.removed.solid", green: "diff.added.fg", greenBright: "diff.added.solid", yellow: "syntax.literal", blue: "syntax.function", magenta: "syntax.keyword", cyan: "syntax.operator", grey: "syntax.comment", muted: "fg.muted", line: "border.emphasized", caret: "selection.solid", selection: "editor.selection", selectionInactive: "editor.selectionInactive" } as const;

/** The theme's own colours as the terminal's sixteen: no colour here that a theme can't change. */
export function terminalTheme(resolve: (token: string) => string, dark: boolean): ITheme {
  const c = Object.fromEntries(Object.entries(token).map(([k, t]) => [k, resolve(t)])) as Record<keyof typeof token, string>;
  return {
    foreground: c.fg,
    background: c.bg,
    cursor: c.caret,
    cursorAccent: c.bg,
    selectionBackground: c.selection,
    selectionInactiveBackground: c.selectionInactive,
    black: dark ? c.line : c.fg,
    white: dark ? c.fg : c.muted,
    brightBlack: c.grey,
    brightWhite: c.fg,
    red: c.red,
    brightRed: c.redBright,
    green: c.green,
    brightGreen: c.greenBright,
    yellow: c.yellow,
    brightYellow: c.yellow,
    blue: c.blue,
    brightBlue: c.blue,
    magenta: c.magenta,
    brightMagenta: c.magenta,
    cyan: c.cyan,
    brightCyan: c.cyan,
  };
}

/** The colours and the editor's font as they are now, read from an element inside `host` (the terminal can't read CSS variables). */
export function terminalLook(host: HTMLElement): { theme: ITheme; fontFamily: string; fontSize: number } {
  const probe = document.createElement("span");
  probe.className = "pv-term__probe";
  host.append(probe);
  const style = getComputedStyle(probe);
  const look = {
    fontFamily: style.fontFamily,
    fontSize: Number.parseFloat(style.fontSize) || 12.5,
    theme: terminalTheme((t) => {
      probe.style.color = tokenVar(t);
      return style.color;
    }, getThemeState().active.mode === "dark"),
  };
  probe.remove();
  return look;
}

export type TerminalKey = "app" | "shell" | "copy" | "paste" | "clear" | "selectAll" | "new" | { send: string };
type Keys = Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey">;

/**
 * Whose a key is while the terminal has the keyboard. On the Mac ⌘ is the app's and everything else the
 * shell's; elsewhere Ctrl and a letter is the shell's (⌃C, ⌃R) and Ctrl+Shift the app's. ⌃` leaves.
 */
export function terminalKey(e: Keys, mac: boolean): TerminalKey {
  if (e.code === "Backquote" && e.ctrlKey && !e.metaKey && !e.altKey) return e.shiftKey ? "new" : "app";
  if (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey) || (e.key === "Tab" && e.ctrlKey)) return "app";
  if (mac) {
    if (e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
      if (e.code === "KeyC") return "copy";
      if (e.code === "KeyV") return "paste";
      if (e.code === "KeyK") return "clear";
      if (e.code === "KeyA") return "selectAll";
      // as in the Mac's own terminals: the line's start and end, and all before the caret
      if (e.key === "ArrowLeft") return { send: "\x01" };
      if (e.key === "ArrowRight") return { send: "\x05" };
      if (e.key === "Backspace") return { send: "\x15" };
    }
    if (e.metaKey) return "app";
    if (e.altKey && !e.ctrlKey && !e.shiftKey) {
      if (e.key === "ArrowLeft") return { send: "\x1bb" };
      if (e.key === "ArrowRight") return { send: "\x1bf" };
      if (e.key === "Backspace") return { send: "\x1b\x7f" };
    }
    return "shell";
  }
  if (e.metaKey) return "app";
  if (e.ctrlKey && e.shiftKey && !e.altKey) {
    if (e.code === "KeyC") return "copy";
    if (e.code === "KeyV") return "paste";
    return "app";
  }
  // Alt+9 and Ctrl+Alt+I (Git, Claude), Ctrl+1…5 and Ctrl+, : no shell has them
  if (e.altKey && (e.code === "Digit9" || e.ctrlKey)) return "app";
  if (e.ctrlKey && (/^Digit\d$/.test(e.code) || e.key === ",")) return "app";
  return "shell";
}

export type TerminalLink = { start: number; text: string } & ({ url: string } | { file: string; line: number; col?: number });

/** The links in a line: web addresses, and `path:line` of a file. */
export function linksIn(text: string): TerminalLink[] {
  const out: TerminalLink[] = [];
  for (const m of text.matchAll(/https?:\/\/[^\s"'<>`|\\^{}]+/g)) {
    // the punctuation after an address isn't its own, nor a bracket it doesn't open
    let url = m[0].replace(/[.,;:!?*]+$/, "");
    while (/[)\]]$/.test(url) && !url.includes(url.endsWith(")") ? "(" : "[")) url = url.slice(0, -1);
    out.push({ start: m.index, text: url, url });
  }
  let at = 0;
  for (const p of linkPieces(text)) {
    if ("file" in p && !out.some((l) => at < l.start + l.text.length && at + p.text.length > l.start)) out.push({ start: at, ...p });
    at += p.text.length;
  }
  return out.sort((a, b) => a.start - b.start);
}

/** The links on a row (1-based), a line that wraps read whole. */
export function rowLinks(term: Terminal, row: number, on: { open: (l: TerminalLink) => void; hover: (l: TerminalLink | undefined) => void }): ILink[] {
  const buf = term.buffer.active;
  let first = row - 1;
  while (first > 0 && buf.getLine(first)?.isWrapped) first--;
  let text = "";
  // where each character is on the screen (a wide one takes two columns)
  const cells: { x: number; y: number }[] = [];
  for (let y = first; y === first || buf.getLine(y)?.isWrapped; y++) {
    const line = buf.getLine(y);
    if (!line) break;
    for (let x = 0; x < line.length; x++) {
      const cell = line.getCell(x);
      if (!cell || cell.getWidth() === 0) continue;
      const chars = cell.getChars() || " ";
      text += chars;
      for (let i = 0; i < chars.length; i++) cells.push({ x: x + 1, y: y + 1 });
    }
  }
  return linksIn(text)
    .map((l) => ({ l, start: cells[l.start]!, end: cells[l.start + l.text.length - 1]! }))
    .filter(({ start, end }) => start.y <= row && end.y >= row)
    .map(({ l, start, end }) => ({ range: { start, end }, text: l.text, activate: (e) => e.button === 0 && on.open(l), hover: () => on.hover(l), leave: () => on.hover(undefined) }));
}

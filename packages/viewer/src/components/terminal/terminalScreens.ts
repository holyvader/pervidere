import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { openCode } from "../../lib/codeEditor.ts";
import { isMac } from "../../lib/keymap.ts";
import { openInBrowser } from "../../lib/pluginLinks.ts";
import { scriptLinkFile } from "../../lib/scripts.ts";
import { chatHooks, clearKept, currentRoot, newTerminal, onForget, onOutput, replaceTerminal, resizeTerminal, typeInto, useTerminals } from "../../lib/terminal.ts";
import { rowLinks, type TerminalLink, terminalKey, terminalLook } from "../../lib/terminalView.ts";
import { focusEditor } from "../../lib/sideViews.ts";
import { showCode, useExplorer } from "../../store.ts";
import { copyText } from "../menus/menuParts.ts";

/*
 * The terminals' screens (xterm.js): one per terminal, kept while it lives, so its scrollback, selection
 * and a running program's screen are as they were after a look at another tab. Loaded with the first
 * terminal shown (TerminalPanel.tsx), not with the app.
 */

export interface Screen {
  term: Terminal;
  /** What the panel puts on screen. */
  el: HTMLElement;
  fit: () => void;
  /** The link under the pointer. */
  link?: TerminalLink;
}
const screens = new Map<string, Screen>();
onForget((id) => {
  const s = screens.get(id);
  screens.delete(id);
  s?.term.dispose();
  s?.el.remove();
});

export function openLink(id: string, l: TerminalLink) {
  if ("url" in l) return openInBrowser(l.url);
  const cwd = useTerminals.getState().terminals.find((t) => t.id === id)?.cwd;
  const rel = scriptLinkFile(l.file, cwd, currentRoot());
  if (!rel) return useExplorer.getState().notify(`${l.file} is outside the project: the Code view opens the project's own files`, "warning");
  showCode();
  openCode({ file: rel, line: l.line, ...(l.col ? { col: l.col } : {}) });
  // the work goes on in the file, not at the shell's prompt (once its editor is there)
  let tries = 0;
  const focus = () => {
    focusEditor();
    if (!document.activeElement?.closest(".cm-editor") && ++tries < 120) requestAnimationFrame(focus);
  };
  setTimeout(focus, 50);
}

/** Clears the screen and its scrollback; the line being typed stays. */
export function clearScreen(id: string) {
  screens.get(id)?.term.clear();
  clearKept(id);
}
export function copySelection(id: string) {
  const text = screens.get(id)?.term.getSelection();
  if (text) copyText(text, "the selection");
}
export async function pasteInto(id: string) {
  const s = screens.get(id);
  try {
    const text = await navigator.clipboard.readText();
    if (text) s?.term.paste(text);
  } catch {
    useExplorer.getState().notify(`The clipboard can't be read from a menu here: press ${isMac ? "⌘V" : "Ctrl+Shift+V"} in the terminal`, "warning");
  }
  s?.term.focus();
}

/** A terminal's screen, made on first use; `host` is in the page (the look is read there). */
export function screenOf(id: string, host: HTMLElement): Screen {
  const known = screens.get(id);
  if (known) return known;
  const el = document.createElement("div");
  el.className = "pv-term__screen";
  host.append(el);
  const term = new Terminal({ ...terminalLook(host), lineHeight: 1.25, scrollback: 10_000, cursorBlink: true, minimumContrastRatio: 4.5, macOptionClickForcesSelection: true, rightClickSelectsWord: false, allowProposedApi: false });
  const fitAddon = new FitAddon();
  term.loadAddon(fitAddon);
  const screen: Screen = {
    term,
    el,
    fit: () => {
      // (not laid out: a size of nothing would fold every line)
      if (el.isConnected && el.clientWidth > 40 && el.clientHeight > 20) fitAddon.fit();
    },
  };
  screens.set(id, screen);

  let replaying = 0;
  const ended = () => useTerminals.getState().terminals.find((t) => t.id === id)?.exitCode !== undefined;
  // what an old line asked the terminal was answered then: an answer now would be typed into the shell
  const send = (data: string) => {
    if (replaying) return;
    if (!ended()) {
      if (data === "\r") chatHooks.said(id);
      return typeInto(id, data);
    }
    if (data === "\r") void replaceTerminal(id);
  };
  term.onData(send);
  term.onBinary(send);
  term.onResize(({ cols, rows }) => resizeTerminal(id, cols, rows));
  term.attachCustomKeyEventHandler((e) => {
    // an assistant's program: ⇧↩ is a new line in the message, as in the chat (it hears ⌥↩)
    if (e.key === "Enter" && e.shiftKey && !e.ctrlKey && !e.metaKey && useTerminals.getState().terminals.find((t) => t.id === id)?.assistant) {
      e.preventDefault();
      e.stopPropagation();
      if (e.type === "keydown") send("\x1b\r");
      return false;
    }
    const k = terminalKey(e, isMac);
    if (k === "app") return false;
    // not a shortcut of the app's too
    e.stopPropagation();
    if (k === "shell") return true;
    // (the browser's own paste event brings the text: no permission needed)
    if (k === "paste") return false;
    if (e.type === "keydown") {
      e.preventDefault();
      if (typeof k === "object") send(k.send);
      else if (k === "copy") copySelection(id);
      else if (k === "clear") clearScreen(id);
      else if (k === "selectAll") term.selectAll();
      else if (k === "new") void newTerminal();
    }
    return false;
  });
  term.registerLinkProvider({ provideLinks: (row, done) => done(rowLinks(term, row, { open: (l) => openLink(id, l), hover: (l) => void (screen.link = l) })) });
  term.open(el);
  screen.fit();
  onOutput(id, (text, replay) => {
    if (!replay) return term.write(text);
    replaying++;
    term.reset();
    term.write(text, () => replaying--);
  });
  // a shell opened at another size (or before this page was) hears this one's
  resizeTerminal(id, term.cols, term.rows);
  return screen;
}

/** The colours and the font read again (the theme, the text size or the editor's font changed). */
export function restyle(host: HTMLElement) {
  if (!screens.size) return;
  const { theme, fontFamily, fontSize } = terminalLook(host);
  for (const s of screens.values()) {
    s.term.options.theme = theme;
    s.term.options.fontFamily = fontFamily;
    s.term.options.fontSize = fontSize;
    s.fit();
  }
}

// (as a paste: nothing is sent by it)
chatHooks.paste = (id, text) => screens.get(id)?.term.paste(text);
export const focusScreen = (id: string) => screens.get(id)?.term.focus();
export const selectAll = (id: string) => screens.get(id)?.term.selectAll();
/** What the right-click menu needs to know: the link under the pointer and the selected text. */
export const menuState = (id: string) => ({ link: screens.get(id)?.link, selection: screens.get(id)?.term.getSelection() ?? "" });

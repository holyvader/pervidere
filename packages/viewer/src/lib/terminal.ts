import type { ProposedEdit, TerminalEvent, TerminalInfo } from "@pervidere/schema";
import { create } from "zustand";
import { useExplorer, type NoticeKind } from "../store.ts";
import { readNdjson } from "./api.ts";
import { hidePanel, showPanel, usePanel } from "./panel.ts";
import { onServerBack } from "./serverLink.ts";

/*
 * The Terminal tab's shells (scanner/src/terminal.ts runs them; components/terminal/ draws them). Each
 * belongs to the project it was opened in and outlives a reload of the page. One stream tells what they
 * print; what's typed goes back in POSTs, one after another, so letters never overtake each other.
 *
 * What a shell prints isn't in the store (a build writes thousands of lines a second): it goes straight
 * to who listens (`onOutput`), and is kept here only until something does.
 */

interface TerminalState {
  terminals: TerminalInfo[];
  /** The terminal shown per project (its root). */
  active: Record<string, string>;
  /** The server said what's there: before that, no terminals means nothing yet. */
  known: boolean;
  /** A terminal asked to close while a program runs in it. */
  closing?: { id: string; program: string };
  /** The edits the assistants' own programs ask about, by terminal (chatTerminal.ts). */
  edits: Record<string, ProposedEdit[]>;
  /** Counts the times the keyboard was asked into the terminal (one already on screen takes it again). */
  asked: number;
}
export const useTerminals = create<TerminalState>(() => ({ terminals: [], active: {}, known: false, edits: {}, asked: 0 }));

export const terminalsOf = (list: readonly TerminalInfo[], root: string | undefined): TerminalInfo[] => (root ? list.filter((t) => t.project === root && !t.script && !t.assistant) : []);
/** The project's terminal on screen: the picked one, else its last. */
export const activeOf = (s: Pick<TerminalState, "terminals" | "active">, root: string | undefined): TerminalInfo | undefined => {
  const own = terminalsOf(s.terminals, root);
  return own.find((t) => t.id === s.active[root ?? ""]) ?? own.at(-1);
};

/** A tab's name: the shell and, opened in a folder of the project, that folder; numbered when two are the same. */
export function terminalNames(own: readonly TerminalInfo[]): Map<string, string> {
  const base = (t: TerminalInfo) => (t.cwd === t.project ? t.shell : `${t.shell} · ${t.cwd.split("/").pop()}`);
  const seen = new Map<string, number>();
  return new Map(
    own.map((t) => {
      const n = (seen.get(base(t)) ?? 0) + 1;
      seen.set(base(t), n);
      return [t.id, n > 1 ? `${base(t)} ${n}` : base(t)];
    }),
  );
}

/** What an assistant's program in a chat does beyond a shell's (lib/chatTerminal.ts fills these in). */
export const chatHooks = {
  /** It ended by itself, well (`/exit`): the chat is a chat again. */
  ended: (_t: TerminalInfo) => {},
  again: (_t: TerminalInfo) => {},
  /** Enter was pressed in it. */
  said: (_id: string) => {},
  /** Text put where one types there (terminalScreens.ts, which draws it). */
  paste: (_id: string, _text: string) => {},
};

export const currentRoot = () => useExplorer.getState().snapshot?.rootDir;

// ---- output ------------------------------------------------------------------------------------------

/** `replay`: printed earlier; the screen starts over with it (and answers none of the questions in it). */
export type OutputListener = (text: string, replay: boolean) => void;
const listeners = new Map<string, OutputListener>();
const KEEP = 200_000;
const unread = new Map<string, string>();

/** Who draws a terminal's output; it gets what was printed so far first. */
export function onOutput(id: string, listener: OutputListener) {
  listeners.set(id, listener);
  const kept = unread.get(id);
  unread.delete(id);
  if (kept) listener(kept, true);
}

const spoke = new Map<string, number>();
/** A program that prints is at work (an assistant's spinner turns); one that waits for you is still. */
export const printsNow = (id: string) => Date.now() - (spoke.get(id) ?? 0) < 1200;

function print(id: string, text: string, replay: boolean) {
  if (!replay) spoke.set(id, Date.now());
  const listener = listeners.get(id);
  if (listener) return listener(text, replay);
  unread.set(id, `${replay ? "" : (unread.get(id) ?? "")}${text}`.slice(-KEEP));
}

const forgotten = new Set<(id: string) => void>();
/** Told when a terminal is gone (its screen can go too). */
export const onForget = (fn: (id: string) => void) => void forgotten.add(fn);
function forget(id: string) {
  listeners.delete(id);
  unread.delete(id);
  spoke.delete(id);
  for (const f of forgotten) f(id);
}

// ---- the server --------------------------------------------------------------------------------------

export async function post<T>(op: string, body: object): Promise<T> {
  const res = await fetch(`/api/terminal/${op}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? `The terminal didn't answer (${res.status})`);
  return data as T;
}
const notify = (text: string, kind: NoticeKind) => useExplorer.getState().notify(text, kind);

export function onTerminalEvent(e: TerminalEvent) {
  const { terminals } = useTerminals.getState();
  if (e.type === "hello") {
    const now = new Set(e.terminals.map((t) => t.id));
    for (const t of terminals) if (!now.has(t.id)) forget(t.id);
    useTerminals.setState({ known: true, edits: Object.fromEntries(e.terminals.flatMap((t) => (t.edits?.length ? [[t.id, t.edits]] : []))), terminals: e.terminals.map(({ output, edits: _edits, ...t }) => (print(t.id, output, true), t)) });
  } else if (e.type === "open") {
    if (!terminals.some((t) => t.id === e.terminal.id)) useTerminals.setState({ terminals: [...terminals, e.terminal] });
  } else if (e.type === "edit") useTerminals.setState((s) => ({ edits: { ...s.edits, [e.id]: [...(s.edits[e.id] ?? []).filter((x) => x.id !== e.edit.id), e.edit] } }));
  else if (e.type === "edit-gone") useTerminals.setState((s) => ({ edits: { ...s.edits, [e.id]: (s.edits[e.id] ?? []).filter((x) => x.id !== e.edit) } }));
  else if (e.type === "out") print(e.id, e.text, false);
  else if (e.type === "exit") {
    // (a script's: how it ended is said over its screen, in the Scripts tab)
    if (e.terminal.script) return useTerminals.setState({ terminals: terminals.map((t) => (t.id === e.terminal.id ? e.terminal : t)) });
    if (e.terminal.assistant && e.terminal.exitCode === 0) return chatHooks.ended(e.terminal);
    // `exit` and ⌃D close the tab, as terminal apps do; a shell that failed stays, so its last words can be read
    if (e.terminal.exitCode === 0) return void closeTerminal(e.terminal.id, true);
    useTerminals.setState({ terminals: terminals.map((t) => (t.id === e.terminal.id ? e.terminal : t)) });
    print(e.terminal.id, `\r\n\x1b[2m${e.terminal.assistant ? "It ended. Press Enter to start it again." : `${endedText(e.terminal.exitCode)} Press Enter for a new shell.`}\x1b[0m\r\n`, false);
  } else if (e.type === "gone") {
    const t = terminals.find((x) => x.id === e.id);
    const hadFocus = terminalFocused();
    forget(e.id);
    if (!t) return;
    if (t.script || t.assistant) return useTerminals.setState((s) => ({ terminals: terminals.filter((x) => x.id !== e.id), edits: Object.fromEntries(Object.entries(s.edits).filter(([id]) => id !== e.id)) }));
    const left = terminals.filter((x) => x.id !== e.id);
    const { closing, active } = useTerminals.getState();
    // the one beside the closed one comes on screen
    const own = terminalsOf(terminals, t.project);
    const at = own.findIndex((x) => x.id === e.id);
    const next = own[at + 1] ?? own[at - 1];
    const shown = activeOf({ terminals, active }, t.project)?.id === e.id;
    useTerminals.setState({ terminals: left, ...(closing?.id === e.id ? { closing: undefined } : {}), ...(shown && next ? { active: { ...active, [t.project]: next.id } } : {}) });
    const p = usePanel.getState();
    if (t.project === currentRoot() && p.open && p.tab === "terminal") {
      if (!next) {
        hidePanel();
        if (hadFocus) returnFocus();
      } else if (hadFocus) wishFocus();
    }
  }
}

export const endedText = (code: number | null | undefined) => (typeof code === "number" ? `The shell ended with ${code}.` : "The shell was ended.");

let following: AbortController | undefined;
let retry = 500;
async function follow() {
  const mine = (following = new AbortController());
  try {
    const res = await fetch("/api/terminal/events", { signal: mine.signal });
    if (!res.ok || !res.body) throw new Error(String(res.status));
    retry = 500;
    await readNdjson<TerminalEvent>(res.body, onTerminalEvent);
  } catch {
    /* the server went away: followed again below, and as soon as it's back */
  }
  if (following !== mine) return;
  setTimeout(() => following === mine && void follow(), retry);
  retry = Math.min(retry * 2, 10_000);
}
/** Follows the terminals from the first time they're wanted on. */
export function startTerminals() {
  if (following) return;
  void follow();
  onServerBack(() => {
    following?.abort();
    void follow();
  });
}

const typed = new Map<string, string>();
/** Sends what's typed; letters typed while a request is on its way go together in the next one. */
export function typeInto(id: string, data: string) {
  const waiting = typed.get(id);
  typed.set(id, (waiting ?? "") + data);
  if (waiting === undefined) void sendTyped(id);
}
async function sendTyped(id: string) {
  try {
    for (;;) {
      const data = typed.get(id);
      if (!data) break;
      typed.set(id, "");
      await post("input", { id, data });
    }
  } catch {
    // ended or the server is down: both are said elsewhere (the terminal's last line, the strip on top)
  } finally {
    typed.delete(id);
  }
}

let lastSize = { cols: 100, rows: 14 };
export function resizeTerminal(id: string, cols: number, rows: number) {
  lastSize = { cols, rows };
  void post("resize", { id, cols, rows }).catch(() => {});
}
export const clearKept = (id: string) => void post("clear", { id }).catch(() => {});

/** Set when the terminal should take the keyboard once it is drawn (opened or picked, not a project switched to). */
let focusNext: boolean | string = false;
/** `id`: the terminal on screen that asks (a chat's own is wished for by name). */
export function takeFocusWish(id: string): boolean {
  if (!focusNext || (typeof focusNext === "string" ? focusNext !== id : !!useTerminals.getState().terminals.find((t) => t.id === id)?.assistant)) return false;
  focusNext = false;
  return true;
}
export function wishFocus(id?: string) {
  focusNext = id ?? true;
  useTerminals.setState((s) => ({ asked: s.asked + 1 }));
}

let opening = false;
/** A new shell in the project (`cwd`: in one of its folders), shown and focused. */
export async function newTerminal(cwd?: string): Promise<void> {
  const root = currentRoot();
  if (!root || opening) return;
  opening = true;
  startTerminals();
  try {
    const t = await post<TerminalInfo>("open", { project: root, ...(cwd ? { cwd } : {}), ...lastSize });
    // (the stream may have told of it already)
    useTerminals.setState((s) => ({ terminals: s.terminals.some((x) => x.id === t.id) ? s.terminals : [...s.terminals, t], active: { ...s.active, [root]: t.id } }));
    if (currentRoot() !== root) return;
    showPanel("terminal");
    wishFocus();
  } catch (e) {
    notify((e as Error).message, "failed");
  } finally {
    opening = false;
  }
}

/** A new shell in the project with the command typed in and run. */
export async function runInTerminal(command: string) {
  const root = currentRoot();
  const before = new Set(useTerminals.getState().terminals.map((t) => t.id));
  await newTerminal();
  const id = root ? useTerminals.getState().active[root] : undefined;
  if (id && !before.has(id)) typeInto(id, `${command}\r`);
}

/** The Terminal tab, with the keyboard in it; a first shell opens when the project has none. */
export function showTerminal() {
  showPanel("terminal");
  wishFocus();
}

export function pickTerminal(t: TerminalInfo) {
  useTerminals.setState((s) => ({ active: { ...s.active, [t.project]: t.id } }));
  wishFocus();
}

/** An ended terminal's place taken by a new shell in the same folder. */
export async function replaceTerminal(id: string) {
  const t = useTerminals.getState().terminals.find((x) => x.id === id);
  if (!t || t.script) return;
  if (t.assistant) return chatHooks.again(t);
  await newTerminal(t.cwd === t.project ? undefined : t.cwd);
  await closeTerminal(id, true);
}

/** Closes a terminal; one with a program running asks first (the panel shows the question). */
export async function closeTerminal(id: string, force = false): Promise<void> {
  try {
    const r = await post<{ ok?: true; busy?: string }>("close", { id, force });
    useTerminals.setState({ closing: r.busy ? { id, program: r.busy } : undefined });
  } catch (e) {
    notify((e as Error).message, "failed");
  }
}

// Capture focus before xterm disposes its textarea. A background exit never steals it.
let previous: HTMLElement | undefined;
const terminalFocused = () => typeof document !== "undefined" && !!document.activeElement?.closest(".pv-term");
if (typeof document !== "undefined") {
  document.addEventListener("focusin", (e) => {
    if (e.target instanceof HTMLElement && e.target.closest(".pv-codev__cm .cm-content")) previous = e.target;
  });
  usePanel.subscribe((next, prev) => {
    if (prev.open && prev.tab === "terminal" && !next.open && terminalFocused()) returnFocus();
  });
}
function returnFocus() {
  const target = previous;
  requestAnimationFrame(() => {
    if (usePanel.getState().open || (document.activeElement !== document.body && !terminalFocused())) return;
    if (target?.isConnected && target.getClientRects().length) target.focus({ preventScroll: true });
  });
}

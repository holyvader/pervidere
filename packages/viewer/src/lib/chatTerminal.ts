import type { AgentEngine, ProposedEdit, TerminalInfo } from "@pervidere/schema";
import { create } from "zustand";
import { screenKey, useThreads } from "./threads.ts";
import { showCode, useExplorer, type NoticeKind } from "../store.ts";
import { type AgentItem, chatTerminalHooks, type Conversation, drainQueue, engineOf, ensureHistory, loopHere, sessionOf, threadHooks, turnRunning, useAgent } from "./agent.ts";
import type { AgentRef } from "./agentRefs.ts";
import { nameOf } from "./assistants.ts";
import { useCodeEditor } from "./codeEditor.ts";
import { pointedNow } from "./pointed.ts";
import { chatHooks, currentRoot, post, printsNow, startTerminals, useTerminals, wishFocus } from "./terminal.ts";

/*
 * A chat in its assistant's own program: Claude Code, Codex or Gemini CLI in a terminal in the chat's place
 * (scanner/src/assistantTerminal.ts runs it, components/agent/ChatTerminal.tsx shows it). It's the same
 * conversation: the program goes on with the chat's, and Chat goes on with what was said there. One of the
 * two has it at a time, so going back ends the program. Which one a chat is in isn't kept anywhere: it is in
 * the terminal while a terminal is there, also after a reload.
 *
 * Its edits (`ProposedEdit`) are shown over the editor to accept, change or reject; what's included over the
 * message box (lib/pointed.ts) is told to it as it changes.
 */

const is = (t: TerminalInfo, root: string, thread: string) => t.assistant?.root === root && t.assistant.thread === thread;
export const chatTerminalIn = (terminals: readonly TerminalInfo[], root: string | undefined, thread: string | undefined) => (root && thread ? terminals.find((t) => is(t, root, thread)) : undefined);
const terminalOf = (root: string, thread: string) => chatTerminalIn(useTerminals.getState().terminals, root, thread);
export const useChatTerminal = (key: { root: string; thread: string } | undefined) => useTerminals((s) => chatTerminalIn(s.terminals, key?.root, key?.thread));

/** The chat on screen in the panel. */
export function useShownChat() {
  const root = useExplorer((s) => s.snapshot?.rootDir);
  // (another chat picked, or the project's chats read)
  useThreads((s) => s.byProject);
  return root ? screenKey() : undefined;
}

const notify = (text: string, kind: NoticeKind) => useExplorer.getState().notify(text, kind);

type Kept = Pick<Conversation, "sessionId" | "engine">;
/** Said in the chat about what isn't in it. */
export const awayNote = (engine: AgentEngine, session: string | undefined) =>
  session
    ? `This chat went on in the terminal from here. ${nameOf(engine)} remembers what was said there; it isn't shown here.`
    : `${nameOf(engine)} was used in the terminal here, in a conversation of its own that this chat doesn't know. Its own list of conversations has it.`;

/** What was there before something was said in the terminal, to go back to if nothing came of it. */
const before = new Map<string, Kept & { note?: AgentItem }>();
/**
 * Enter was pressed there: what's said from now on belongs to the chat. Kept at once and not on the way
 * back, so an app that quits meanwhile still knows which conversation it was.
 */
chatHooks.said = (id) => {
  const t = useTerminals.getState().terminals.find((x) => x.id === id);
  if (!t?.assistant || before.has(id)) return;
  const { engine, root, thread, session } = t.assistant;
  const c = threadHooks.get(root, thread);
  const { sessionId } = c ?? {};
  const text = awayNote(engine, session);
  const last = c?.items.at(-1);
  // (left and opened again with nothing said here in between: one note is enough)
  const note: AgentItem | undefined = last?.kind === "note" && last.text === text ? undefined : { kind: "note", text };
  before.set(id, { sessionId, engine: c?.engine, note });
  threadHooks.update(root, thread, (s) => ({ ...(session ? { sessionId: session, engine, pick: undefined } : {}), ...(note ? { startedAt: s.startedAt ?? new Date().toISOString(), items: [...s.items, note] } : {}) }));
};

const FOLLOW = "pervidere.chatTerminals";
/** After a reload of the page the programs are still there: known again when this page had one. */
export function followChats(now = false) {
  try {
    if (now) sessionStorage.setItem(FOLLOW, "1");
    else if (!sessionStorage.getItem(FOLLOW)) return;
  } catch {
    if (!now) return;
  }
  startTerminals();
}

const starting = new Set<string>();
/** The chat goes on in the assistant's program. */
export async function openInTerminal(root: string, thread: string): Promise<void> {
  const key = `${root}\n${thread}`;
  if (terminalOf(root, thread) || starting.has(key)) return;
  if (turnRunning(root, thread) || loopHere(useAgent.getState(), { root, thread })) return notify("It is working in this chat: stop it, or wait until it's done", "warning");
  starting.add(key);
  followChats(true);
  try {
    await ensureHistory(root, thread);
    const c = threadHooks.get(root, thread);
    const engine = engineOf(c);
    if (!engine) return;
    const resume = sessionOf(c, engine);
    const t = await post<TerminalInfo>("open", { project: threadHooks.cwdOf(root, thread), assistant: { engine, root, thread, ...(resume ? { resume } : {}) } });
    useTerminals.setState((s) => ({ terminals: s.terminals.some((x) => x.id === t.id) ? s.terminals : [...s.terminals, t] }));
    useAgent.getState().showHistory(false);
    wishFocus(t.id);
  } catch (e) {
    notify((e as Error).message, "failed");
  } finally {
    starting.delete(key);
  }
}

/** Why going back to the chat asks first: the program is at work, or waits for your answer to an edit. */
export const cutsOff = (t: TerminalInfo): boolean => t.exitCode === undefined && (!!useTerminals.getState().edits[t.id]?.length || printsNow(t.id));

/** The chat goes on from what was said in the terminal; when the tool kept nothing of it, from where it was. */
function back(t: TerminalInfo, kept: boolean) {
  const { root, thread, session } = t.assistant!;
  const was = before.get(t.id);
  before.delete(t.id);
  if (was && session && !kept && was.sessionId !== session) threadHooks.update(root, thread, (s) => ({ sessionId: was.sessionId, engine: was.engine, items: s.items.filter((i) => i !== was.note) }));
  setTimeout(() => drainQueue({ root, thread }), 0);
}

const leaving = new Set<string>();
/** Back to the chat, asking first (ChatTerminal.tsx) when that would cut something off. */
export function backToChat(root: string, thread: string) {
  const t = terminalOf(root, thread);
  if (!t) return;
  if (!cutsOff(t)) return void leaveTerminal(root, thread);
  useTerminals.setState({ closing: { id: t.id, program: nameOf(t.assistant!.engine) } });
}
/** Back to the chat: the program ends, and the chat goes on from there. */
export async function leaveTerminal(root: string, thread: string): Promise<void> {
  const t = terminalOf(root, thread);
  if (!t || leaving.has(t.id)) return;
  leaving.add(t.id);
  try {
    await ensureHistory(root, thread);
    const r = await post<{ kept?: boolean }>("close", { id: t.id, force: true });
    useTerminals.setState((s) => ({ terminals: s.terminals.filter((x) => x.id !== t.id), edits: Object.fromEntries(Object.entries(s.edits).filter(([id]) => id !== t.id)), ...(s.closing?.id === t.id ? { closing: undefined } : {}) }));
    back(t, !!r.kept || !!t.assistant!.kept);
  } catch (e) {
    notify((e as Error).message, "failed");
  } finally {
    leaving.delete(t.id);
  }
}

chatHooks.ended = (t) => void leaveTerminal(t.assistant!.root, t.assistant!.thread);
chatHooks.again = (t) => {
  const { root, thread } = t.assistant!;
  void leaveTerminal(root, thread).then(() => openInTerminal(root, thread));
};
chatTerminalHooks.holds = (root, thread) => !!terminalOf(root, thread);
chatTerminalHooks.leave = leaveTerminal;
chatTerminalHooks.waits = (root, thread) => {
  const t = terminalOf(root, thread);
  return !!t && !!useTerminals.getState().edits[t.id]?.length;
};
chatTerminalHooks.write = (text) => {
  const key = threadHooks.key();
  const t = key && terminalOf(key.root, key.thread);
  if (!t || t.exitCode !== undefined) return;
  // (it waits for a yes or no: what's typed now would be the answer)
  if (useTerminals.getState().edits[t.id]?.length) return notify(`Answer the edit in ${useTerminals.getState().edits[t.id]![0]!.file} first`, "warning");
  chatHooks.paste(t.id, text);
  wishFocus(t.id);
};

/** An assistant turned off: its programs end too. */
export function leaveTerminalsOff(on: readonly AgentEngine[]) {
  for (const { assistant: a } of useTerminals.getState().terminals) if (a && !on.includes(a.engine)) void leaveTerminal(a.root, a.thread);
}

// ---- its edits ---------------------------------------------------------------------------------------

export interface WaitingEdit {
  terminal: TerminalInfo;
  edit: ProposedEdit;
}
/** The edits the project's chats ask about, the longest waiting first. */
export const waitingEdits = (s: Pick<ReturnType<typeof useTerminals.getState>, "terminals" | "edits">, root: string | undefined): WaitingEdit[] =>
  root ? s.terminals.flatMap((terminal) => (terminal.assistant && (terminal.assistant.root === root || terminal.project === root) ? (s.edits[terminal.id] ?? []).map((edit) => ({ terminal, edit })) : [])) : [];

/** The edit shown over the editor; the others wait in their chats. */
export const useEditShown = create<{ id?: string }>(() => ({}));
export function showEdit(id: string | undefined) {
  if (id) showCode();
  useEditShown.setState({ id });
}
const typing = () => typeof document !== "undefined" && !!document.activeElement?.closest(".cm-editor");
/** One that comes while nothing else is shown opens by itself, but never over a file being typed in. */
useTerminals.subscribe((s, prev) => {
  if (s.edits === prev.edits) return;
  // (who needs you, in the top bar, Projects and the status bar, is read with the threads)
  useThreads.setState((t) => ({ byProject: { ...t.byProject } }));
  const own = waitingEdits(s, currentRoot());
  const shown = useEditShown.getState().id;
  if (shown && own.some((w) => w.edit.id === shown)) return;
  const known = new Set(Object.values(prev.edits).flatMap((l) => l.map((e) => e.id)));
  // (the one shown was answered: the next in line; else only a new one, not one put off)
  const next = own.find((w) => shown || !known.has(w.edit.id));
  if (next && (shown || !typing())) showEdit(next.edit.id);
  else if (shown) showEdit(undefined);
});

/** The edit's text as it was left. Untouched: exactly what was proposed; else with its own line ends. */
export const leftText = (after: string, shown: string, now: string) => (now === shown ? after : after.includes("\r\n") ? now.replaceAll("\n", "\r\n") : now);

/** Your answer: the text as you left it, or undefined for no. */
export async function answerEdit(w: WaitingEdit, text: string | undefined) {
  try {
    await post("answer", { id: w.terminal.id, edit: w.edit.id, text: text ?? null });
    wishFocus(w.terminal.id);
  } catch (e) {
    notify((e as Error).message, "failed");
  }
}

// ---- what's included ---------------------------------------------------------------------------------

/** A terminal is told of one place: the first file among what's pointed at. */
export const placeOf = (refs: readonly AgentRef[]): AgentRef | undefined => refs.find((r) => r.kind !== "folder" && r.path && !r.path.endsWith("/"));

const told = new Map<string, string>();
function tell() {
  const linked = useTerminals.getState().terminals.filter((t) => t.assistant?.linked && t.exitCode === undefined);
  for (const id of told.keys()) if (!linked.some((t) => t.id === id)) told.delete(id);
  const root = currentRoot();
  const shown = threadHooks.key();
  for (const t of linked) {
    // (another project's stays as it was: what you look at isn't in it)
    if (t.assistant!.root !== root && t.assistant!.root !== shown?.root) continue;
    const ref = useAgent.getState().includePointed ? placeOf(pointedNow()?.refs ?? []) : undefined;
    const at = ref ? { file: ref.path, ...(ref.lines ? { from: ref.lines[0], to: ref.lines[1] } : {}) } : null;
    const now = JSON.stringify(at);
    if ((told.get(t.id) ?? "null") === now) continue;
    told.set(t.id, now);
    void post("point", { id: t.id, at }).catch(() => told.delete(t.id));
  }
}
let timer: ReturnType<typeof setTimeout> | undefined;
const soon = () => {
  if (!useTerminals.getState().terminals.some((t) => t.assistant?.linked)) return;
  clearTimeout(timer);
  timer = setTimeout(tell, 80);
};
useTerminals.subscribe((s, prev) => s.terminals !== prev.terminals && soon());
useAgent.subscribe((s, prev) => s.includePointed !== prev.includePointed && soon());
useExplorer.subscribe((s, prev) => (s.selection !== prev.selection || s.inspectedId !== prev.inspectedId || s.area !== prev.area || s.viewMode !== prev.viewMode || s.snapshot !== prev.snapshot) && soon());
useCodeEditor.subscribe((s, prev) => (s.active !== prev.active || s.picked !== prev.picked) && soon());

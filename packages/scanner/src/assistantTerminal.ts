import { randomUUID } from "node:crypto";
import { readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { AGENT_ENGINES, type AgentEngine, type TerminalAssistant, type TerminalInfo } from "@pervidere/schema";
import { claudeEnv, engineEnv, findEngine, inFolder } from "./engines.ts";
import { findClaude } from "./assistantRun.ts";
import { fileProblems, openText } from "./codeNav.ts";
import { type EditorLink, type EditorPlace, linksTo, openEditorLink } from "./editorLink.ts";
import { fakeAgentOn } from "./fakeAgent.ts";
import { dropEdit, fullUp, openSession, putEdit, sessionOf, shellEnv, size, terminalsNow } from "./terminal.ts";
import { appSent } from "@pervidere/schema/say";

/*
 * An assistant's chat in its own program: Claude Code, Codex or Gemini CLI as you'd run it yourself, in a
 * terminal of the app (terminal.ts), going on with the chat's conversation and connected to the editor
 * (editorLink.ts). The user's own installed tool, unchanged, with their login and settings: its modes,
 * questions and commands are its own.
 */

/** The chat's program: the tool the turns use. Tests give a stand-in (PERVIDERE_FAKE_CLI, only with the fake agent). */
async function programOf(engine: AgentEngine): Promise<{ path: string | null; error?: string }> {
  if (fakeAgentOn()) return process.env.PERVIDERE_FAKE_CLI ? { path: process.env.PERVIDERE_FAKE_CLI } : { path: null, error: "The fake agent has no program for a terminal" };
  if (engine !== "claude") return findEngine(engine);
  const { claude, error } = findClaude();
  return { path: claude, error };
}

/** A conversation's name as these tools give them: never an option, a path or a list. */
const isSession = (s: unknown): s is string => typeof s === "string" && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(s);

/** How each is told to go on with a conversation, or to begin one that can be gone on with (Codex names its own). */
export function sessionArgs(engine: AgentEngine, resume: string | undefined, fresh: string): { args: string[]; session?: string } {
  if (resume) return { args: engine === "codex" ? ["resume", resume] : ["--resume", resume], session: resume };
  return engine === "codex" ? { args: [] } : { args: ["--session-id", fresh], session: fresh };
}

/** Whether something was said in a conversation: the tool keeps a file of it then. */
export function sessionKept(engine: AgentEngine, session: string, home = homedir()): boolean {
  const [top, below, fits] =
    engine === "claude"
      ? [join(process.env.CLAUDE_CONFIG_DIR || join(home, ".claude"), "projects"), "", (f: string) => f === `${session}.jsonl`]
      : [join(home, ".gemini", "tmp"), "chats", (f: string) => f.startsWith("session-") && new RegExp(`-${session.slice(0, 8)}\\.jsonl?$`).test(f)];
  const list = (dir: string) => {
    try {
      return readdirSync(dir);
    } catch {
      return [];
    }
  };
  return list(top).some((d) => list(join(top, d, below)).some(fits));
}

const chatOf = (a: unknown): (Pick<TerminalAssistant, "engine" | "root" | "thread"> & { resume?: string }) | undefined => {
  const { engine, root, thread, resume } = (a && typeof a === "object" ? a : {}) as Record<string, unknown>;
  if (!AGENT_ENGINES.includes(engine as AgentEngine) || typeof root !== "string" || !isAbsolute(root) || typeof thread !== "string" || !/^[\w-]{1,80}$/.test(thread)) return undefined;
  if (resume !== undefined && !isSession(resume)) return undefined;
  return { engine: engine as AgentEngine, root, thread, ...(resume ? { resume } : {}) };
};

const opening = new Set<string>();

/** The chat's program started in its folder (`project`); a chat has one at a time. */
export async function openAssistant(o: { project: string; assistant: unknown; cols?: unknown; rows?: unknown }): Promise<TerminalInfo | { error: string }> {
  const chat = chatOf(o.assistant);
  if (!chat) return { error: appSent("assistant", "an assistant's chat") };
  const { engine, root, thread, resume } = chat;
  const cwd = resolve(o.project);
  try {
    if (!statSync(cwd).isDirectory()) return { error: `${cwd} isn't a folder` };
  } catch {
    return { error: `There's no folder ${cwd}` };
  }
  const key = `${root}\n${thread}`;
  const there = terminalsNow().find((t) => t.assistant && t.exitCode === undefined && `${t.assistant.root}\n${t.assistant.thread}` === key);
  if (there) return there;
  const full = fullUp();
  if (full) return { error: full };
  if (opening.has(key)) return { error: "It is starting already" };
  opening.add(key);
  let link: EditorLink | undefined;
  try {
    const { path, error } = await programOf(engine);
    if (!path) return { error: error ?? "It isn't installed" };
    const id = `chat-${randomUUID()}`;
    const { args, session } = sessionArgs(engine, resume, randomUUID());
    if (linksTo(engine)) {
      // (without it the program still runs, as in any terminal)
      link = await openEditorLink(engine, cwd, {
        proposed: (e) => putEdit(id, e),
        settled: (e) => dropEdit(id, e),
        // (read as it is now: the program may just have written it)
        problems: async (file) => (inFolder(cwd, file) ? (await fileProblems(cwd, file, `link-${Date.now()}`)).problems.map((p) => ({ ...p, warning: p.severity === "warning" })) : []),
      }).catch(() => undefined);
    }
    const base = engine === "claude" ? await claudeEnv(path) : await engineEnv(path);
    // (an app started from inside one of these tools: its program isn't a part of that run)
    const { CLAUDECODE: _in, CLAUDE_CODE_ENTRYPOINT: _by, ...outside } = base;
    const env = { ...shellEnv(outside, base.PATH ?? ""), ...link?.env };
    const assistant: TerminalAssistant = { engine, root, thread, ...(session ? { session } : {}), ...(link ? { linked: true } : {}) };
    const info: TerminalInfo = { id, project: cwd, cwd, shell: engine, startedAt: Date.now(), assistant };
    await openSession(info, { command: [path, ...args], cwd, env, cols: size(o.cols, 80), rows: size(o.rows, 24) });
    const s = sessionOf(id);
    if (s) s.kept = () => !!session && sessionKept(engine, session);
    if (s && info.exitCode === undefined) s.link = link;
    else link?.close();
    return info;
  } catch (e) {
    link?.close();
    return { error: `It didn't start: ${(e as Error).message}` };
  } finally {
    opening.delete(key);
  }
}

/** What you include now (`null`: nothing): the project's own files only, with the lines' text as the editor has it. */
export function pointAt(id: string, at: unknown): { ok: true } | { error: string } {
  const s = sessionOf(id);
  if (!s?.info.assistant) return { error: "No such terminal" };
  let place: EditorPlace | undefined;
  if (at) {
    const { file, from, to } = at as Record<string, unknown>;
    if (typeof file !== "string" || !inFolder(s.info.cwd, file)) return { error: appSent("file", "a file of the project") };
    place = { file: resolve(s.info.cwd, file) };
    if (Number.isInteger(from) && Number.isInteger(to) && (from as number) >= 1 && (to as number) >= (from as number)) {
      const text = openText(place.file)?.split("\n").slice((from as number) - 1, to as number).join("\n");
      if (text) place.lines = { from: from as number, to: to as number, text };
    }
  }
  s.link?.place(place);
  return { ok: true };
}

/** Your answer to an edit: the text as you left it, or `null` for no. */
export function answerEdit(id: string, edit: unknown, text: unknown): { ok: true } | { error: string } {
  if (typeof edit !== "string" || (text !== null && typeof text !== "string")) return { error: appSent("text", "text") };
  return sessionOf(id)?.link?.answer(edit, text ?? undefined) ? { ok: true } : { error: "This edit isn't waiting for an answer any more" };
}

import type { LibraryScope, LoopGraph } from "@pervidere/schema";
import { create } from "zustand";
import { currentEngine, engineOf, loopHere, threadHooks, useAgent } from "./agent.ts";
import { useLibrary } from "./agentLibrary.ts";
import { nameOf, useAssistants } from "./assistants.ts";
import { useContracts } from "./contracts.ts";
import { drawnFlow, flowBlocks, type DrawnFlow, sameFlow } from "./flowDraft.ts";
import { flowSaved } from "./flowTriggers.ts";
import { type Draft, draftKey, graphKey, heldWords, isUnsaved, useLoopEditor } from "./loopEditor.ts";
import { useLoopFiles } from "./loopFiles.ts";
import { newLoop, validateLoop } from "./loopGraph.ts";
import { shownName } from "./shownName.ts";
import { useScripts } from "./scripts.ts";

/*
 * An assistant draws flows (Bart, 2026-12-25): from words in the flow editor (`drawInEditor`), and in a
 * conversation, whose answer holds the flow (`turnDrew`, wired to turns' ends below; the card in the chat
 * is components/agent/FlowCard.tsx). Either way it ends as a draft in the editor: only the user saves it,
 * turns it on or runs it, and changes to a flow that has steps wait for Keep or Undo.
 */

/** Why the last ask of a draft came to nothing, by `draftKey`. */
export const useFlowDraw = create<{ failed: Record<string, { ask: string; why: string }> }>(() => ({ failed: {} }));
const setFailed = (key: string, f?: { ask: string; why: string }) =>
  useFlowDraw.setState((s) => {
    const { [key]: _old, ...rest } = s.failed;
    return { failed: f ? { ...rest, [key]: f } : rest };
  });
const asks = new Map<string, AbortController>();

const context = () => {
  const agents = (useLibrary.getState().lib?.agents ?? []).filter((a) => !a.invalid);
  const c = useContracts.getState().info;
  const skills = (useLibrary.getState().lib?.skills ?? []).filter((s) => !s.invalid);
  return { agents, skills, scripts: Object.keys(useScripts.getState().info?.scripts ?? {}), contracts: !!c && c.folders.length > 0 };
};
/** What the app itself finds wrong with a graph, in words that name the step. */
const errorsOf = (g: LoopGraph, ctx: ReturnType<typeof context>) =>
  validateLoop(g, { agents: ctx.agents.map((a) => a.name), skills: ctx.skills.map((s) => s.name), scripts: ctx.scripts, contracts: ctx.contracts })
    .filter((p) => p.level === "error")
    .map((p) => `${p.node ? `step "${p.node}": ` : ""}${p.message}`);

/** The open flow drawn, or changed, as asked. An answer that can't be used goes back once with what's wrong. */
export async function drawInEditor(ask: string): Promise<void> {
  const { open: root, current: key, drafts } = useLoopEditor.getState();
  const d = key ? drafts[key] : undefined;
  const engine = currentEngine();
  const words = ask.trim();
  if (!root || !key || !d || d.drawing !== undefined || !words || !engine) return;
  const graph = d.graph;
  const by = nameOf(engine);
  const ctx = context();
  const had = new Set(errorsOf(graph, ctx));
  const model = engine === "claude" ? threadHooks.settings(root).model : useAssistants.getState().model[engine] || undefined;
  const abort = new AbortController();
  asks.set(key, abort);
  setFailed(key);
  useLoopEditor.getState().setDrawing(key, words);
  let again: { text: string; problems: string[] } | undefined;
  let flow: DrawnFlow | undefined;
  let why = "";
  try {
    for (let i = 0; i < 2; i++) {
      const res = await fetch("/api/agent/flow-draft", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: root, ask: words, graph, engine, ...(model ? { model } : {}), roles: ctx.agents.map((a) => `${a.name}: ${a.description ?? ""}`.slice(0, 400)), skills: ctx.skills.map((s) => `${s.name}: ${s.description}`.slice(0, 400)), scripts: ctx.scripts, contracts: ctx.contracts, ...(again ? { again } : {}) }),
        signal: abort.signal,
      });
      const data = (await res.json().catch(() => ({}))) as { text?: string; error?: string };
      if (!res.ok || typeof data.text !== "string") throw new Error(data.error ?? `${by} couldn't draw the flow (${res.status})`);
      const got = drawnFlow(data.text, { base: graph, name: graph.name });
      if (typeof got !== "string") flow = got;
      else why = got;
      const problems = typeof got === "string" ? [got] : errorsOf(got.graph, ctx).filter((p) => !had.has(p));
      if (!problems.length) break;
      again = { text: data.text, problems };
    }
    if (!flow) throw new Error(`${by}'s answer can't be used: ${why}`);
    if (abort.signal.aborted) return;
    const changed = useLoopEditor.getState().putDrawn(flow.graph, { by, asked: words, notes: flow.notes }, key);
    if (!changed) setFailed(key, { ask: words, why: `${by} changed nothing${flow.notes[0] ? `: ${flow.notes[0].text}` : "."}` });
  } catch (e) {
    if (!abort.signal.aborted) setFailed(key, { ask: words, why: (e as Error).message });
  } finally {
    if (asks.get(key) === abort) asks.delete(key);
    if (useLoopEditor.getState().drafts[key]?.drawing !== undefined) useLoopEditor.getState().setDrawing(key, undefined);
  }
}
/** Stops the assistant; the flow stays as it was. */
export function stopDrawing() {
  const key = useLoopEditor.getState().current;
  if (key) asks.get(key)?.abort();
}

// ── In a conversation ────────────────────────────────────────────────────────────────────────────

/** Where a drawn flow belongs: the saved flow of its name (the project's first), else a draft of it. */
export function placeOf(root: string, name: string): { scope: LibraryScope; saved?: LoopGraph; draft?: Draft } {
  const files = useLoopFiles.getState();
  const hits = files.root === root ? (files.loops ?? []).filter((l) => l.name === name && "graph" in l) : [];
  const hit = hits.find((l) => (l.scope ?? "project") === "project") ?? hits[0];
  const { drafts } = useLoopEditor.getState();
  const scope = hit?.scope ?? (!drafts[draftKey(root, name)] && drafts[draftKey(root, name, "user")] ? "user" : "project");
  const draft = drafts[draftKey(root, name, scope)];
  return { scope, ...(hit && "graph" in hit ? { saved: hit.graph } : {}), ...(draft ? { draft } : {}) };
}

/** What the card says about its flow. "differs": a flow of that name is saved, and this isn't it. */
export type DrawnState = "new" | "saved" | "differs";
export function drawnState(flow: DrawnFlow, at: ReturnType<typeof placeOf>, text: string): DrawnState {
  if (!at.saved) return "new";
  return at.draft?.drawn?.from === text && !at.draft.before ? (isUnsaved(at.draft) ? "differs" : "saved") : sameFlow(at.saved, flow.graph) ? "saved" : "differs";
}

/** Opens a conversation's flow in the editor: a new one as its draft, one that is there with the changes to keep or undo. Opened again, it is as you left it. */
export async function openDrawn(root: string, text: string, by: string, asked: string): Promise<void> {
  await useLoopFiles.getState().load(root, true);
  const flow = drawnFlow(text);
  if (typeof flow === "string") return;
  const { name } = flow.graph;
  const at = placeOf(root, name);
  const ed = useLoopEditor.getState();
  ed.openLoop(root, at.saved ?? at.draft?.graph ?? newLoop(name, flow.graph.title), at.saved, at.scope);
  const { current, drafts } = useLoopEditor.getState();
  const d = current ? drafts[current] : undefined;
  if (!d || d.drawn?.from === text) return;
  if (d.drawing !== undefined) return ed.setNotice(heldWords(d));
  const changed = drawnFlow(text, { base: d.graph });
  if (typeof changed !== "string") ed.putDrawn(changed.graph, { by, asked, notes: changed.notes, from: text });
}

/** Saves a conversation's new flow in the project, as its draft is now. Undefined: saved; else why not. */
export async function saveDrawn(root: string, text: string, by: string, asked: string): Promise<string | undefined> {
  const flow = drawnFlow(text);
  if (typeof flow === "string") return flow;
  const files = useLoopFiles.getState();
  await files.load(root, true);
  const at = placeOf(root, flow.graph.name);
  const held = heldWords(at.draft);
  if (held) return held;
  const scope = at.draft?.scope ?? at.scope;
  const graph = at.draft?.graph ?? flow.graph;
  try {
    await files.save(graph, true, scope);
  } catch (e) {
    return (e as Error).message;
  }
  const old = draftKey(root, graph.name, at.scope);
  const { [old]: _old, ...rest } = useLoopEditor.getState().drafts;
  useLoopEditor.setState({ drafts: { ...rest, [draftKey(root, graph.name, scope)]: { graph, saved: graphKey(graph), scope, savedScope: scope, drawn: { by, asked, notes: [], from: text } } } });
  void flowSaved(root, graph, scope);
  return undefined;
}

/** A turn of the conversation on screen ended: the flow its answer drew opens in the editor, unless one you haven't saved is open there. */
export async function turnDrew(root: string, thread: string): Promise<void> {
  const shown = threadHooks.key();
  if (shown?.root !== root || shown.thread !== thread || loopHere(useAgent.getState(), { root, thread })) return;
  const c = threadHooks.get(root, thread);
  const from = c.items.findLastIndex((it) => it.kind === "user");
  const turn = c.items.slice(from + 1);
  if (from < 0 || !turn.some((it) => it.kind === "end" && it.ok)) return;
  const text = turn.flatMap((it) => (it.kind === "text" ? flowBlocks(it.text) : [])).at(-1);
  const flow = text === undefined ? undefined : drawnFlow(text);
  if (text === undefined || !flow || typeof flow === "string") return;
  const user = c.items[from];
  const by = nameOf(engineOf(c));
  const ed = useLoopEditor.getState();
  const open = ed.open && ed.current ? ed.drafts[ed.current] : undefined;
  if (open && (isUnsaved(open) || open.drawing !== undefined)) return ed.setNotice(`${by} drew "${shownName(flow.graph)}": it waits in the chat.`);
  await openDrawn(root, text, by, user?.kind === "user" ? user.text : "");
}

const ended = threadHooks.ended;
threadHooks.ended = (root, thread) => {
  ended(root, thread);
  void turnDrew(root, thread);
};

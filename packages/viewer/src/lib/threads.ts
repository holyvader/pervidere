import type { AgentConversationRecord, AgentEngine, AgentHistory, ThreadRecord, ThreadState } from "@pervidere/schema";
import { create } from "zustand";
import { useExplorer } from "../store.ts";
import { aiName, chatTerminalHooks, type AgentItem, type AgentState, type Conversation, EMPTY_CONVERSATION, ensureHistory, flushSave, HISTORY_KEPT, isWorking, keptHistory, loadedFor, loopHere, loopHooks, skillsOffFor, threadHooks, toRecord, turnRunning, useAgent } from "./agent.ts";
import { applyAiToComposer } from "./aiSettings.ts";
import { busyRoots, goingFolders, hasUnsavedDocuments, useClaudeTabStates, workspaceLabels } from "./openProjects.ts";
import { labelOf } from "./projectLabels.ts";

/*
 * Claude threads in the viewer (F2.2): each project's threads (GET /api/threads), which one the panel
 * shows, and the conversations of the others, kept here while `useAgent` holds the one on screen. A
 * project switch or a thread switch swaps conversations in memory (no history fetch after the first
 * time). Turns stream in the background: lib/agent.ts's `send` sends each event to the thread's own
 * conversation, on screen or not.
 */

/** The conversation fields swapped between `useAgent` and a thread's stash. */
export const CONV_KEYS = [...Object.keys(EMPTY_CONVERSATION), "conversationId", "startedAt", "past", "historyFor", "historyThread", "running", "project"] as const;
export type Stashed = Conversation & { conversationId: string; startedAt?: string; past: AgentHistory["past"]; historyFor?: string; historyThread?: string; running: boolean };

export interface ProjectThreads {
  list: ThreadRecord[];
  active: string;
  conv: Record<string, Stashed>;
  /** Threads whose last turn ended while they weren't shown (done, not seen yet). */
  unseen: Record<string, boolean>;
}
interface ThreadsState {
  byProject: Record<string, ProjectThreads>;
  /** A thread's worktree folder → its project and thread (its workspace tab: A9). */
  self: Record<string, { rootDir: string; id: string }>;
  /** Threads being discarded (`discardKey`): the server deletes their folder, for minutes when packages are installed there. */
  discarding: Record<string, true>;
  /** Which project's thread is on screen in `useAgent`. */
  shown?: { root: string; thread: string };
  /** The New thread dialog is open; a plugin's draft fills it (spec F6: `pervidere.threads.start`). */
  creating: boolean | ThreadDraft;
}
/** A New thread dialog filled in by a plugin: nothing is created until the user presses "Create and send". */
export interface ThreadDraft {
  title: string;
  first: string;
  /** The plugin's name ("From Linear", the A8 warning). */
  from: string;
}
/** Told how a plugin's draft ended (created or not), once. */
export const draftDone: { fn?: (created: boolean) => void } = {};
export const useThreads = create<ThreadsState>(() => ({ byProject: {}, self: {}, discarding: {}, creating: false }));
const discardKey = (root: string, id: string) => `${root}\n${id}`;
/** Whether the thread is being discarded: nothing opens it or starts in it any more. */
export const isDiscarding = (root: string, id: string) => !!useThreads.getState().discarding[discardKey(root, id)];
/** Whether the folder is a thread's own copy that is being discarded. */
export const isDiscardingDir = (dir: string) => {
  const st = useThreads.getState();
  const at = st.self[dir] ?? findSelf(st, dir);
  return !!at && isDiscarding(at.rootDir, at.id);
};
/**
 * Ends the New thread dialog: closed, the plugin's draft (if any) told `created`. Also when the dialog
 * can't be drawn any more (the Claude panel closed or its thread strip went), so a plugin never waits forever.
 */
export function endDraft(created: boolean) {
  if (useThreads.getState().creating) useThreads.setState({ creating: false });
  const done = draftDone.fn;
  draftDone.fn = undefined;
  done?.(created);
}
export const cancelDraft = () => endDraft(false);

const ACTIVE_KEY = "pervidere.threadsActive";

/** The project and thread the screen is about: a workspace tab is its origin project with its thread (A9). */
export function screenKey(): { root: string; thread: string } | undefined {
  const root = useExplorer.getState().snapshot?.rootDir;
  if (!root) return undefined;
  const st = useThreads.getState();
  const self = st.self[root] ?? findSelf(st, root);
  if (self) return { root: self.rootDir, thread: self.id };
  return { root, thread: st.byProject[root]?.active ?? "main" };
}
const findSelf = (st: ThreadsState, dir: string) => {
  for (const p of Object.values(st.byProject)) for (const t of p.list) if (t.dir === dir && !t.archived) return { rootDir: t.rootDir, id: t.id };
  return undefined;
};
const same = (a?: { root: string; thread: string }, b?: { root: string; thread: string }) => !!a && !!b && a.root === b.root && a.thread === b.thread;

/** Whether a parallel step of the conversation waits for a permission answer (D12). */
export const laneWaiting = (lanes: Conversation["lanes"]): boolean => Object.values(lanes ?? {}).some((l) => l.items.some((it) => it.kind === "permission" && it.state === "waiting"));

/** The pure state of a thread (F2.2.a). */
export function threadState(c: Pick<Conversation, "items" | "lanes">, running: boolean): ThreadState {
  const items = c.items;
  if (items.some((it) => (it.kind === "permission" || it.kind === "checkpoint") && it.state === "waiting")) return "needs-input";
  // a parallel step's question counts too (D12)
  if (laneWaiting(c.lanes)) return "needs-input";
  const lastPlan = items.findLastIndex((it) => it.kind === "plan");
  if (!running && lastPlan >= 0 && !items.slice(lastPlan + 1).some((it) => it.kind === "user")) return "needs-input";
  if (running) return "working";
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i]!;
    if (it.kind === "user") return "idle";
    if (it.kind === "error" || (it.kind === "contracts" && it.broken.length)) return "failed";
    if (it.kind === "end") return it.stopped ? "idle" : it.ok ? "done" : "failed";
  }
  return "idle";
}

const pick = (o: Record<string, unknown>) => Object.fromEntries(CONV_KEYS.map((k) => [k, o[k]])) as unknown as Stashed;
const blank = (root: string, thread: string): Stashed => ({ ...EMPTY_CONVERSATION, conversationId: crypto.randomUUID(), startedAt: undefined, past: [], historyFor: undefined, historyThread: thread, running: false, project: root }) as unknown as Stashed;

const patchProject = (root: string, fn: (p: ProjectThreads) => Partial<ProjectThreads>) =>
  useThreads.setState((s) => {
    const p = s.byProject[root] ?? { list: [], active: "main", conv: {}, unseen: {} };
    return { byProject: { ...s.byProject, [root]: { ...p, ...fn(p) } } };
  });

/** A thread's conversation, wherever it is (on screen: useAgent's). */
export function convOf(root: string, thread: string): Stashed | undefined {
  if (same(useThreads.getState().shown, { root, thread })) return pick(useAgent.getState() as unknown as Record<string, unknown>);
  return useThreads.getState().byProject[root]?.conv[thread];
}

/** Changes a thread's conversation (a turn's event): on screen in useAgent, else in its stash. */
export function updateConv(root: string, thread: string, fn: (c: Stashed) => Partial<Stashed>) {
  if (same(useThreads.getState().shown, { root, thread })) return void useAgent.setState((s) => fn(s as unknown as Stashed) as never);
  patchProject(root, (p) => {
    const c = p.conv[thread] ?? blank(root, thread);
    return { conv: { ...p.conv, [thread]: { ...c, ...fn(c) } } };
  });
  scheduleStashSave(root, thread);
}

/** Puts the screen's thread into `useAgent` (stashing the one there): no fetch when it was shown before. */
export function syncShown() {
  const want = screenKey();
  const st = useThreads.getState();
  if (same(st.shown, want)) return;
  const prev = st.shown;
  // what's waiting to be saved is the conversation going away: saved before it does (S7)
  flushSaves();
  if (prev) {
    const cur = pick(useAgent.getState() as unknown as Record<string, unknown>);
    patchProject(prev.root, (p) => ({ conv: { ...p.conv, [prev.thread]: cur } }));
  }
  useThreads.setState({ shown: want });
  if (!want) return;
  const kept = useThreads.getState().byProject[want.root]?.conv[want.thread];
  if (kept) useAgent.setState({ ...kept, skillsOff: skillsOffFor(want.root), historyOpen: false, viewing: undefined } as never);
  else {
    useAgent.setState({ ...blank(want.root, want.thread), historyOpen: false, viewing: undefined } as never);
    void useAgent.getState().loadHistory(want.root, want.thread);
  }
  applyAiToComposer(want.root);
  markSeen(want.root, want.thread);
  void loadThreads(useExplorer.getState().snapshot!.rootDir);
}

/** Shows a thread of the project on screen in the panel. */
export function selectThread(thread: string) {
  const key = screenKey();
  if (!key) return;
  // a workspace tab shows its own thread: another one is shown in the origin project's tab
  if (useThreads.getState().self[useExplorer.getState().snapshot!.rootDir] && thread !== key.thread) return;
  if (isDiscarding(key.root, thread) || isClosed(key.root, thread)) return;
  setActive(key.root, thread);
}
/** A chat put away: a notification or a flow that still names it opens nothing. */
const isClosed = (root: string, id: string) => useThreads.getState().byProject[root]?.list.find((t) => t.id === id)?.archived === "closed";
/** The thread a project shows, on screen or not. */
function setActive(root: string, thread: string) {
  patchProject(root, () => ({ active: thread }));
  try {
    localStorage.setItem(`${ACTIVE_KEY}:${root}`, JSON.stringify(thread));
  } catch {
    /* none */
  }
  syncShown();
}

/** A finished chat was looked at. */
export function markSeen(root: string, thread: string) {
  if (useThreads.getState().byProject[root]?.unseen[thread]) patchProject(root, (p) => ({ unseen: { ...p.unseen, [thread]: false } }));
}
/** A turn ended: "done, not seen yet" unless its conversation is on screen in the open panel. */
function noteTurnEnd(root: string, thread: string) {
  if (same(useThreads.getState().shown, { root, thread }) && useAgent.getState().open) return;
  patchProject(root, (p) => ({ unseen: { ...p.unseen, [thread]: true } }));
}
useAgent.subscribe((s, p) => {
  const k = useThreads.getState().shown;
  if (s.open && !p.open && k) markSeen(k.root, k.thread);
});

threadHooks.key = () => screenKey();
threadHooks.of = (id) => {
  const has = (c: { items: readonly AgentItem[] }) => c.items.some((it) => "id" in it && it.id === id);
  const here = screenKey();
  if (!here || has(useAgent.getState())) return here;
  for (const [root, p] of Object.entries(useThreads.getState().byProject)) for (const [thread, c] of Object.entries(p.conv)) if (has(c)) return { root, thread };
  return here;
};
threadHooks.update = (root, thread, fn) => updateConv(root, thread, fn as unknown as (c: Stashed) => Partial<Stashed>);
threadHooks.get = (root, thread) => (same(useThreads.getState().shown, { root, thread }) ? useAgent.getState() : ({ ...useAgent.getState(), ...(convOf(root, thread) ?? blank(root, thread)) } as AgentState));
threadHooks.ended = noteTurnEnd;
threadHooks.cwdOf = (root, thread) => {
  const rec = useThreads.getState().byProject[root]?.list.find((t) => t.id === thread);
  return rec?.isolated && rec.dir ? rec.dir : root;
};

/** A project's threads, asked again (with `self` when the folder is a thread's worktree). */
export async function loadThreads(dir: string): Promise<void> {
  try {
    const r = (await (await fetch(`/api/threads?path=${encodeURIComponent(dir)}`)).json()) as { threads?: ThreadRecord[]; self?: { rootDir: string; id: string } };
    if (!r.threads) return;
    const root = r.self?.rootDir ?? dir;
    if (r.self) useThreads.setState((s) => ({ self: { ...s.self, [dir]: r.self! } }));
    let saved: string | undefined;
    try {
      saved = JSON.parse(localStorage.getItem(`${ACTIVE_KEY}:${root}`) ?? "null") ?? undefined;
    } catch {
      /* none */
    }
    patchProject(root, (p) => {
      const live = r.threads!.filter((t) => !t.archived);
      const active = live.some((t) => t.id === p.active) ? p.active : saved && live.some((t) => t.id === saved) ? saved : "main";
      return { list: r.threads!, active };
    });
    if (r.self) syncShown();
  } catch {
    /* the server is gone: the list stays */
  }
}

/** Creates a thread (POST /api/threads), another chat in the project's own folder, and shows it. `root`: in that project, whatever is on screen. */
export async function createThread(title: string, root?: string): Promise<ThreadRecord> {
  const key = root ? { root } : screenKey();
  if (!key) throw new Error("Open a project first");
  const res = await fetch("/api/threads", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path: key.root, title, isolated: false }) });
  const data = (await res.json()) as ThreadRecord & { error?: string };
  if (!res.ok || data.error) throw new Error(data.error ?? `Couldn't create the thread (${res.status})`);
  patchProject(key.root, (p) => ({ list: [...p.list, data] }));
  if (!root || screenKey()?.root === root) selectThread(data.id);
  else setActive(root, data.id);
  return data;
}

/** The conversation of a flow's run outside the chat (lib/flowRuns.ts): made without showing it. `uncommitted`: its copy begins with what the project has now, not with the last commit. */
export async function createFlowThread(root: string, title: string, isolated: boolean, uncommitted?: boolean): Promise<ThreadRecord> {
  const res = await fetch("/api/threads", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path: root, title, isolated, flow: true, ...(isolated && uncommitted ? { uncommitted } : {}) }) });
  const data = (await res.json()) as ThreadRecord & { error?: string };
  if (!res.ok || data.error) throw new Error(data.error ?? `Couldn't start the run (${res.status})`);
  patchProject(root, (p) => ({ list: [...p.list, data] }));
  return data;
}

/**
 * Discards a thread. Its folder can take minutes to delete, so it is marked at once (gray in the strip and
 * in Projects, IDE-75) and left: the project shows Main, and its workspace's place is the project's. Refused,
 * it is a thread like before, and a notice says why, as its conversation isn't on screen any more.
 */
async function discardThread(root: string, id: string): Promise<boolean> {
  const k = discardKey(root, id);
  if (useThreads.getState().discarding[k]) return false;
  useThreads.setState((s) => ({ discarding: { ...s.discarding, [k]: true } }));
  const unmark = () => useThreads.setState(({ discarding: { [k]: _, ...rest } }) => ({ discarding: rest }));
  const dir = useThreads.getState().byProject[root]?.list.find((t) => t.id === id)?.dir;
  try {
    if (useThreads.getState().byProject[root]?.active === id) setActive(root, "main");
    // its workspace stays open behind, with its unsaved files, until the thread is really gone
    if (dir && useExplorer.getState().snapshot?.rootDir === dir) await (await import("./openProjects.ts")).switchTo(root);
    const r = await finish(root, id, "discard");
    if (!r.ok) useExplorer.getState().notify(`The thread wasn't discarded: ${r.error}`, "failed");
    // gone: the mark stays, so no list read before that shows it as a thread once more
    if (!r.ok || r.note) unmark();
    if (r.ok && r.note) useExplorer.getState().notify(r.note, "warning");
    return r.ok;
  } catch (e) {
    unmark();
    useExplorer.getState().notify(`The thread wasn't discarded: ${(e as Error).message}`, "failed");
    return false;
  } finally {
    const { refreshProjects, useProjectsPanel } = await import("./projectsPanel.ts");
    if (useProjectsPanel.getState().list) void refreshProjects((await import("./openProjects.ts")).useOpenProjects.getState().order);
  }
}

/** Whether closing the thread cuts something off: a turn, a flow in it, or messages that wait to be sent. */
export const closingStops = (root: string, id: string) => turnRunning(root, id) || loopHere(useAgent.getState(), { root, thread: id }) || !!convOf(root, id)?.queue?.length || chatTerminalHooks.holds(root, id);

/**
 * Closes a chat in the project's folder (IDE-89): what it does is stopped, its tab goes, and its
 * conversations are in Main's History. One with its own copy ends with `finishThread` instead. A flow's run
 * is only put back: the Flows view still has it.
 */
export async function closeThread(root: string, id: string): Promise<boolean> {
  const rec = useThreads.getState().byProject[root]?.list.find((t) => t.id === id);
  if (!rec || id === "main" || rec.archived || isDiscarding(root, id)) return false;
  const toMain = () => useThreads.getState().byProject[root]?.active === id && setActive(root, "main");
  if (rec.flow) {
    toMain();
    return true;
  }
  if (rec.isolated) return false;
  const refused = (why: string) => {
    useExplorer.getState().notify(`The chat wasn't closed: ${why}`, "failed");
    return false;
  };
  try {
    const flowing = () => loopHere(useAgent.getState(), { root, thread: id });
    if (flowing()) await loopHooks.stop?.();
    else if (turnRunning(root, id)) await useAgent.getState().stop({ root, thread: id });
    for (let i = 0; i < 100 && (flowing() || turnRunning(root, id)); i++) await new Promise((ok) => setTimeout(ok, 100));
    if (flowing() || turnRunning(root, id)) return refused("it is still working");
    await chatTerminalHooks.leave(root, id);
    const res = await fetch("/api/threads/finish", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path: root, id, action: "close" }) });
    const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
    if (!res.ok || !data.ok) return refused(data.error ?? `the server answered ${res.status}`);
  } catch (e) {
    return refused((e as Error).message);
  }
  // nothing of it is sent any more, and no tab shows it
  updateConv(root, id, () => ({ queue: undefined }));
  patchProject(root, (p) => ({ list: p.list.map((t) => (t.id === id ? { ...t, archived: "closed" as const } : t)) }));
  toMain();
  await toMainHistory(root, rec);
  return true;
}

/** An ended thread's conversations go on top of Main's History, the last one under the thread's name. */
async function toMainHistory(root: string, rec: ThreadRecord) {
  await Promise.all([ensureHistory(root, rec.id), ensureHistory(root, "main")]);
  const c = convOf(root, rec.id);
  if (!c) return;
  const ended: AgentConversationRecord[] = [...(c.items.some((it) => it.kind === "user" || it.kind === "text") ? [{ ...toRecord(c), title: rec.title, endedAt: new Date().toISOString() }] : []), ...(c.past ?? [])];
  if (!ended.length) return;
  const at = (r: AgentConversationRecord) => Date.parse(r.endedAt ?? r.startedAt) || 0;
  updateConv(root, "main", (m) => {
    const have = new Set(ended.map((r) => r.id));
    return { past: [...ended, ...(m.past ?? []).filter((r) => !have.has(r.id))].sort((a, b) => at(b) - at(a)).slice(0, HISTORY_KEPT) };
  });
}

/** Apply / Keep as branch / Discard (POST /api/threads/finish): said in the thread's conversation. */
export const finishThread = async (root: string, id: string, action: "apply" | "keep" | "discard"): Promise<boolean> => (action === "discard" ? discardThread(root, id) : (await finish(root, id, action)).ok);

async function finish(root: string, id: string, action: "apply" | "keep" | "discard"): Promise<{ ok: true; note?: string } | { ok: false; error: string }> {
  const rec = useThreads.getState().byProject[root]?.list.find((t) => t.id === id);
  // its program in a terminal works in the folder that goes
  await chatTerminalHooks.leave(root, id);
  const res = await fetch("/api/threads/finish", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path: root, id, action }) });
  const data = (await res.json().catch(() => ({}))) as { ok?: boolean; note?: string; error?: string; conflicts?: string[] };
  const n = convOf(root, id)?.changed.length ?? 0;
  // (a thread never shown yet: its conversation first, or the note would be one of its own)
  if (rec && !rec.flow) await ensureHistory(root, id);
  const say = (text: string) => updateConv(root, id, (c) => ({ items: [...c.items, { kind: "note", text } as AgentItem] }));
  if (!res.ok) {
    const error = data.conflicts?.length ? `These files didn't apply: ${data.conflicts.join(", ")}. Keep as branch instead?` : (data.error ?? `Couldn't finish the thread (${res.status})`);
    say(error);
    return { ok: false, error };
  }
  say(action === "apply" ? `Applied ${n} ${n === 1 ? "file" : "files"} to your working tree` : action === "keep" ? `Kept as ${rec?.branch}` : "Discarded");
  if (data.note) say(data.note);
  // its workspace tab closes and its snapshots go (F2.5.c); the project shows Main again
  if (rec?.dir) {
    const { closeProject } = await import("./openProjects.ts");
    const { removeProjects } = await import("./projects.ts");
    await closeProject(rec.dir);
    await removeProjects([rec.dir]).catch(() => {});
    // a read of the tree that was under way when it went may still write one: removed again once it's done
    const dir = rec.dir;
    setTimeout(() => void removeProjects([dir]).catch(() => {}), 4000);
  }
  if (screenKey()?.root === root && useThreads.getState().byProject[root]?.active === id) selectThread("main");
  // its tab goes, so its conversation is in Main's History (a flow's run stays in the Flows view)
  if (rec && !rec.flow) await toMainHistory(root, rec);
  await loadThreads(root);
  if (action === "apply" && useExplorer.getState().snapshot?.rootDir === root) void import("./projects.ts").then(({ read }) => read(root, {}, true));
  return { ok: true, ...(data.note ? { note: data.note } : {}) };
}

/** What removing projects means for their threads (Manage projects → Remove: S9): the live ones, and whether any works. */
export async function threadsOfProjects(dirs: string[]): Promise<{ threads: ThreadRecord[]; running: string[] }> {
  const threads: ThreadRecord[] = [];
  for (const dir of dirs) {
    try {
      const r = (await (await fetch(`/api/threads?path=${encodeURIComponent(dir)}`)).json()) as { threads?: ThreadRecord[] };
      threads.push(...(r.threads ?? []).filter((t) => t.id !== "main" && !t.archived));
    } catch {
      /* none listed */
    }
  }
  let running: string[] = [];
  try {
    const a = (await (await fetch("/api/agent")).json()) as { running?: { root: string; thread: string }[] };
    running = (a.running ?? []).filter((t) => dirs.includes(t.root)).map((t) => t.root);
  } catch {
    /* the server answers again on Remove */
  }
  return { threads, running: [...new Set(running)] };
}

/** Each isolated thread of the projects discarded the safe way (pervidere/ only, compare-and-swap, `git worktree remove`): false at the first refusal. */
export async function discardThreadsOf(threads: ThreadRecord[]): Promise<boolean> {
  for (const t of threads) if (t.isolated && t.dir && !(await finishThread(t.rootDir, t.id, "discard"))) return false;
  return true;
}

/** Opens a thread's worktree as a project tab of its own (F2.5): its scripts and preview run there. */
export async function openWorkspace(root: string, id: string) {
  const rec = useThreads.getState().byProject[root]?.list.find((t) => t.id === id);
  if (!rec?.dir || isDiscarding(root, id)) return;
  useThreads.setState((s) => ({ self: { ...s.self, [rec.dir!]: { rootDir: root, id } } }));
  const [{ read }, { isScanning }] = await Promise.all([import("./projects.ts"), import("./scanJob.ts")]);
  // a background read under way first (a second one at once is refused while the first winds down)
  for (let i = 0; i < 20 && isScanning(useExplorer.getState().scan); i++) await new Promise((ok) => setTimeout(ok, 300));
  await read(rec.dir, {});
}

// ── Saving a background thread's conversation (the one on screen saves through lib/agent.ts) ──────
const stashTimers = new Map<string, ReturnType<typeof setTimeout>>();
function saveStash(root: string, thread: string, keepalive = false) {
  const k = `${root}\n${thread}`;
  clearTimeout(stashTimers.get(k));
  stashTimers.delete(k);
  const c = useThreads.getState().byProject[root]?.conv[thread];
  // never an empty past over a history that hasn't been read yet (B1): send loads it first
  if (!c || (!c.items.length && !c.past?.length) || !loadedFor(c, root, thread)) return;
  const history = keptHistory(c.items.length ? toRecord(c) : undefined, c.past ?? []);
  const body = JSON.stringify({ path: root, thread, history });
  void fetch("/api/agent/history", { method: "PUT", headers: { "Content-Type": "application/json" }, body, keepalive: keepalive && body.length < 60_000 }).catch(() => {});
}
function scheduleStashSave(root: string, thread: string) {
  const k = `${root}\n${thread}`;
  clearTimeout(stashTimers.get(k));
  stashTimers.set(
    k,
    setTimeout(() => saveStash(root, thread), 600),
  );
}
/** Everything waiting to be saved, saved now: the screen's conversation and the background ones (S7). */
export function flushSaves(keepalive = false) {
  flushSave(keepalive);
  for (const k of [...stashTimers.keys()]) {
    const [root, thread] = k.split("\n") as [string, string];
    saveStash(root, thread, keepalive);
  }
}
if (typeof window !== "undefined") for (const ev of ["pagehide", "beforeunload"]) window.addEventListener(ev, () => stashTimers.size && flushSaves(true));

// ── Derived: every thread's state, the tabs' dots, busy roots, leaving with turns running ─────────

/** Each thread of a project with its state (the strip and the summary). A flow's run is among them only while the panel shows it, or with `flows`. */
export function threadsWithState(root: string, flows = false): { rec: ThreadRecord; state: ThreadState; seen: boolean; discarding?: true }[] {
  const p = useThreads.getState().byProject[root];
  const list = (p?.list.length ? p.list : [{ id: "main", rootDir: root, title: "Main", createdAt: "", isolated: false } as ThreadRecord]).filter((t) => (!t.archived || t.archived === "lost" || t.id === p?.active) && (flows || !t.flow || t.id === p?.active));
  return list.map((rec) => {
    // it asks for nothing and does nothing any more
    if (isDiscarding(root, rec.id)) return { rec, state: "idle", seen: true, discarding: true };
    const c = convOf(root, rec.id);
    const state = chatTerminalHooks.waits(root, rec.id) ? "needs-input" : c ? threadState(c, isWorking(c)) : "idle";
    return { rec, state, seen: state === "done" && !p?.unseen[rec.id] };
  });
}

/** Which assistant waits for an answer in a folder, whatever chat it is in. */
export function whoAsks(dir: string, id?: string): AgentEngine | undefined {
  for (const root of Object.keys(useThreads.getState().byProject))
    for (const t of threadsWithState(root, true))
      if (t.state === "needs-input" && (root === dir || t.rec.dir === dir) && (!id || t.rec.id === id)) return convOf(root, t.rec.id)?.engine ?? "claude";
  return undefined;
}

/** Whether any turn runs anywhere (the page asks before going away: O2). */
export function anyRunning(): boolean {
  if (useAgent.getState().running) return true;
  return Object.values(useThreads.getState().byProject).some((p) => Object.values(p.conv).some((c) => c.running));
}
busyRoots.get = () => new Set(Object.entries(useThreads.getState().byProject).filter(([root]) => threadsWithState(root, true).some((t) => t.state === "working" || convOf(root, t.rec.id)?.running)).map(([r]) => r));

goingFolders.has = isDiscardingDir;

/** Since when each thread (`root|id`) has needed the user: the summary's click picks the longest waiting (D11). */
const needsSince = new Map<string, number>();

/** The needs-you thread waiting longest (`since`: when each started waiting); ties keep the strip's creation order. */
export function longestWaiting(threads: { rec: { id: string }; state: ThreadState }[], since: (id: string) => number | undefined): string | undefined {
  const waiting = threads.filter((t) => t.state === "needs-input");
  let best: { id: string; at: number } | undefined;
  for (const t of waiting) {
    const at = since(t.rec.id) ?? Number.MAX_SAFE_INTEGER;
    if (!best || at < best.at) best = { id: t.rec.id, at };
  }
  return best?.id;
}

/**
 * The status bar summary's click (D11): the Claude tab opens (never closes), on the longest-waiting
 * needs-you thread of the project on screen if any, with focus on the thread strip.
 */
export function openFromSummary() {
  useAgent.getState().setOpen(true);
  const key = screenKey();
  if (key) {
    const id = longestWaiting(threadsWithState(key.root), (t) => needsSince.get(`${key.root}|${t}`));
    if (id && id !== key.thread) selectThread(id);
  }
  // the strip renders with the panel: focus its selected tab once it's there
  const focus = (tries: number) => {
    const tab = document.querySelector<HTMLElement>('[data-ai-threads] [role="tab"][aria-selected="true"]');
    if (tab) tab.focus();
    else if (tries > 0) setTimeout(() => focus(tries - 1), 50);
  };
  if (typeof document !== "undefined") focus(10);
}

function tabStates() {
  const out: Record<string, "needs-input" | "working" | undefined> = {};
  const waiting = new Set<string>();
  for (const root of Object.keys(useThreads.getState().byProject)) {
    for (const t of threadsWithState(root, true)) {
      if (t.state !== "needs-input") continue;
      const k = `${root}|${t.rec.id}`;
      waiting.add(k);
      if (!needsSince.has(k)) needsSince.set(k, Date.now());
    }
    const states = threadsWithState(root, true).map((t) => t.state);
    const s = states.includes("needs-input") ? "needs-input" : states.includes("working") ? "working" : undefined;
    out[root] = s;
    for (const t of useThreads.getState().byProject[root]!.list) if (t.dir && !t.flow) out[t.dir] = s;
  }
  for (const k of needsSince.keys()) if (!waiting.has(k)) needsSince.delete(k);
  return out;
}
let tabTimer: ReturnType<typeof setTimeout> | undefined;
const refreshTabs = () => {
  if (tabTimer) return;
  tabTimer = setTimeout(() => {
    tabTimer = undefined;
    useClaudeTabStates.setState(tabStates(), true);
  }, 300);
};
useThreads.subscribe(refreshTabs);
useAgent.subscribe((s, p) => (s.running !== p.running || s.items !== p.items || s.answered !== p.answered || s.background !== p.background) && refreshTabs());

workspaceLabels.of = (dir) => {
  const self = useThreads.getState().self[dir] ?? findSelf(useThreads.getState(), dir);
  const rec = self && useThreads.getState().byProject[self.rootDir]?.list.find((t) => t.id === self.id);
  return rec ? { project: labelOf(rec.rootDir), title: rec.title } : undefined;
};

if (typeof window !== "undefined")
  window.addEventListener("beforeunload", (e) => {
    if (!anyRunning() && !hasUnsavedDocuments()) return;
    e.preventDefault();
    e.returnValue = "";
  });

// the project on screen changed: its threads listed, its thread's conversation swapped in
useExplorer.subscribe((s, p) => {
  const root = s.snapshot?.rootDir;
  if (root === p.snapshot?.rootDir) return;
  if (root) void loadThreads(root);
  syncShown();
});
if (useExplorer.getState().snapshot) {
  void loadThreads(useExplorer.getState().snapshot!.rootDir);
  syncShown();
}

/** The status bar's summary of the threads on screen: "Claude · 1 working · 3 idle" (needs input first). */
export function threadSummary(states: { state: ThreadState; seen: boolean }[], name = aiName()): string {
  return [name, ...summarySegments(states).map((x) => x.text)].join(" · ");
}

/**
 * The summary's segments, in urgency order, zero ones left out (D11): "1 needs you" / "2 need you",
 * working, failed, done (unseen), idle (done-and-seen too). Main alone and idle: "idle".
 */
export function summarySegments(states: { state: ThreadState; seen: boolean }[]): { state: ThreadState; count: number; text: string }[] {
  const n = (s: ThreadState) => states.filter((t) => t.state === s && !(s === "done" && t.seen)).length;
  const idle = states.length - n("needs-input") - n("working") - n("failed") - n("done");
  if (states.length === 1 && idle === 1) return [{ state: "idle", count: 1, text: "idle" }];
  const parts: [ThreadState, number, string][] = [
    ["needs-input", n("needs-input"), "need you"],
    ["working", n("working"), "working"],
    ["failed", n("failed"), "failed"],
    ["done", n("done"), "done"],
    ["idle", idle, "idle"],
  ];
  return parts.filter(([, c]) => c > 0).map(([state, count, w]) => ({ state, count, text: `${count} ${count === 1 && w === "need you" ? "needs you" : w}` }));
}

const RANK: Record<ThreadState, number> = { "needs-input": 0, working: 1, failed: 2, done: 3, idle: 4 };
/** The strip's order: needs you first, then working, failed, done (unseen before seen), idle; ties keep creation order. */
export function stripOrder(threads: { rec: { id: string }; state: ThreadState; seen: boolean }[]): string[] {
  const rank = (t: (typeof threads)[number]) => RANK[t.state] + (t.state === "done" && t.seen ? 0.5 : 0);
  return threads
    .map((t, i) => ({ t, i }))
    .sort((a, b) => rank(a.t) - rank(b.t) || a.i - b.i)
    .map(({ t }) => t.rec.id);
}
/** A reorder waits this long after the last one, and while the pointer is over the strip. */
export const REORDER_LOCK_MS = 4000;

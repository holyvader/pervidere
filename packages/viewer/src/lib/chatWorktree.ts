import { type AgentEngine, type AgentMode, WORKTREE_FENCE } from "@pervidere/schema";
import { pluginBranchError } from "@pervidere/schema/plugins";
import { create } from "zustand";
import { useExplorer } from "../store.ts";
import { type AgentItem, engineOf, modeFor, type QueuedMessage, threadHooks, useAgent, worktreeHooks } from "./agent.ts";
import { nameOf } from "./assistants.ts";
import { trustListeners } from "./formatter.ts";
import { switchTo, useOpenProjects } from "./openProjects.ts";
import { labelOf } from "./projectLabels.ts";
import { createWorktree, refreshProjects, useProjectsPanel } from "./projectsPanel.ts";
import { useThreads } from "./threads.ts";

/*
 * A worktree asked for in a chat (Bart, 2026-12-28). Every chat of a folder works in that folder; asked for a
 * worktree, the assistant ends its answer with a ```pervidere-worktree block (scanner/src/worktreeRule.ts) and
 * the app makes it, the same way as New worktree in the Projects list (which marks it), opens it and goes on
 * there in a new chat: a session belongs to its folder, so what matters is passed on as the block's `task`.
 * A message that waits for another chat of the folder can go to a worktree of its own without an assistant.
 */

export interface WorktreeAsk {
  branch: string;
  base?: string;
  /** What the new chat has to do. */
  task?: string;
}
export const TASK_MAX = 20_000;

/** The block's content, or what's wrong with it. */
export function readWorktreeAsk(json: string): WorktreeAsk | string {
  let v: unknown;
  try {
    v = JSON.parse(json);
  } catch {
    return "It isn't valid JSON.";
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) return "It isn't an object.";
  const { branch, base, task } = v as Record<string, unknown>;
  const bad = pluginBranchError(branch);
  if (bad) return `${bad}.`;
  if (base !== undefined && (typeof base !== "string" || !base || base.length > 200 || base.startsWith("-"))) return "Where it starts from isn't a branch or a commit.";
  if (task !== undefined && typeof task !== "string") return "Its task isn't text.";
  const text = (task as string | undefined)?.trim().slice(0, TASK_MAX);
  return { branch: branch as string, ...(base ? { base: base as string } : {}), ...(text ? { task: text } : {}) };
}

/** The block in an answer: its content as written, or none. The last one counts. */
export const worktreeBlockOf = (text: string): string | undefined => [...text.matchAll(new RegExp(`^[ \\t]*\`\`\`${WORKTREE_FENCE}[^\\n]*\\n([\\s\\S]*?)^[ \\t]*\`\`\``, "gm"))].at(-1)?.[1];

/** A branch name from what a message says: its first words. */
export function branchFromText(text: string): string {
  const slug = text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/ł/g, "l")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+/, "");
  // whole words, up to 40 characters
  const cut = slug.length > 40 ? slug.slice(0, 41).replace(/-[^-]*$/, "") : slug;
  return cut.slice(0, 40).replace(/-+$/, "") || "chat";
}

type Key = { root: string; thread: string };
/** Worktrees being made and what went wrong, by `<project>\n<branch>`. */
export const useChatWorktrees = create<Record<string, { busy?: boolean; error?: string }>>(() => ({}));
export const askKey = (root: string, branch: string) => `${root}\n${branch}`;

/** The folder of the project's worktree on a branch, as the Projects list has it (a package of a monorepo: its folder there). */
export function worktreeOn(root: string, branch: string, list = useProjectsPanel.getState().list): string | undefined {
  const at = list?.folders.find((f) => f.path === root);
  const w = list?.repos.find((r) => r.key === at?.repo)?.worktrees.find((x) => x.branch === branch && x.kind === "worktree" && !x.missing);
  return w && (at?.sub ? `${w.tree}/${at.sub}` : w.dir);
}

const titleOf = ({ root, thread }: Key) => useThreads.getState().byProject[root]?.list.find((t) => t.id === thread)?.title ?? "Main";
const onScreen = (k: Key) => {
  const at = threadHooks.key();
  return at?.root === k.root && at.thread === k.thread;
};
const note = (k: Key, text: string) => threadHooks.update(k.root, k.thread, (s) => ({ items: [...s.items, { kind: "note", text } as AgentItem] }));

export interface TurnAs {
  engine?: AgentEngine;
  mode: AgentMode;
  model?: string;
}

/**
 * Makes the worktree and goes on there: opened when the chat that asked is on screen (else it works behind
 * what you look at), `first` sent, and what waited in the chat's queue after it. An error, or undefined.
 */
async function moveOn(from: Key, ask: WorktreeAsk, as: TurnAs, first?: Pick<QueuedMessage, "text" | "files" | "refs">, another = false): Promise<string | undefined> {
  const k = askKey(from.root, ask.branch);
  if (useChatWorktrees.getState()[k]?.busy) return undefined;
  useChatWorktrees.setState({ [k]: { busy: true } });
  const chat = titleOf(from);
  let branch = ask.branch;
  let made = await createWorktree(from.root, branch, { base: ask.base, chat });
  // a name made from a message may be taken: the next free one
  for (let n = 2; another && made.code === "exists" && n <= 20; n++) made = await createWorktree(from.root, (branch = `${ask.branch}-${n}`), { base: ask.base, chat });
  const { dir } = made;
  if (!dir) {
    const error = made.error ?? "Couldn't create the worktree";
    useChatWorktrees.setState({ [k]: { error } });
    return error;
  }
  const shown = onScreen(from);
  note(from, `${shown ? "Moved to" : "Goes on in"} a new worktree on ${branch}.`);
  const to: Key = { root: dir, thread: "main" };
  const queue = threadHooks.get(from.root, from.thread).queue ?? [];
  if (shown) await switchTo(dir).catch(() => {});
  void refreshProjects(useOpenProjects.getState().order);
  useChatWorktrees.setState({ [k]: {} });
  // its project's composer starts from the settings: the chat goes on as it was
  if (onScreen(to)) useAgent.setState({ mode: as.mode, ...(as.engine === "claude" && as.model ? { modelChoice: as.model } : {}) });
  note(to, `From the chat “${chat}” in ${labelOf(from.root)}.${first && !another ? ` ${nameOf(as.engine)} wrote the task below.` : ""}`);
  if (!first) {
    if (as.engine) threadHooks.update(to.root, to.thread, () => ({ pick: as.engine }));
    return undefined;
  }
  if (!another && queue.length) {
    threadHooks.update(from.root, from.thread, () => ({ queue: undefined }));
    threadHooks.update(to.root, to.thread, () => ({ queue }));
  }
  if (await trustedNow(dir)) {
    sendAs(to, first, as);
    return undefined;
  }
  // not trusted like its project (scanner/src/security.ts), or not open yet: the task waits, first in line
  const id = `trust-${Date.now().toString(36)}`;
  threadHooks.update(to.root, to.thread, (s) => ({ queue: [{ id, text: first.text, ...(first.files?.length ? { files: first.files } : {}), ...(first.refs?.length ? { refs: first.refs } : {}) }, ...(s.queue ?? [])] }));
  useTrustWaits.setState({ [dir]: { id, as } });
  note(to, shown ? "This worktree is in Restricted mode. Review and trust it, and the message below is sent." : "The message below is sent when you open this worktree and it is trusted.");
  return undefined;
}

const sendAs = (to: Key, m: Pick<QueuedMessage, "text" | "files" | "refs">, as: TurnAs) =>
  void useAgent.getState().send(m.text, { target: to, ...(as.engine ? { engine: as.engine } : {}), mode: as.mode, ...(as.model ? { model: as.model } : {}), files: m.files ?? [], refs: m.refs ?? [] });

/** Worktrees whose first message waits for the user's trust, and who it goes to. */
export const useTrustWaits = create<Record<string, { id: string; as: TurnAs } | undefined>>(() => ({}));

/** Whether the server runs assistants in the folder. It decides (scanner/src/security.ts); not knowing is no. */
async function trustedNow(dir: string): Promise<boolean> {
  try {
    const res = await fetch(`/api/workspace/trust?${new URLSearchParams({ path: dir })}`, { cache: "no-store" });
    return res.ok && ((await res.json()) as { trusted?: boolean }).trusted === true;
  } catch {
    return false;
  }
}

trustListeners.add((root) => {
  const w = useTrustWaits.getState()[root];
  if (!w) return;
  useTrustWaits.setState({ [root]: undefined });
  const to: Key = { root, thread: "main" };
  const q = threadHooks.get(root, "main").queue?.find((m) => m.id === w.id);
  // taken out of the queue meanwhile: nothing to send
  if (!q) return;
  threadHooks.update(root, "main", (s) => ({ queue: s.queue?.filter((m) => m.id !== w.id) }));
  sendAs(to, q, w.as);
});

/** An answer's block carried out. What can't be read, or made, is said on its card (WorktreeCard). */
worktreeHooks.asked = async (key, text, turn) => {
  const json = worktreeBlockOf(text);
  const ask = json === undefined ? undefined : readWorktreeAsk(json);
  if (ask && typeof ask !== "string") await moveOn(key, ask, turn, ask.task ? { text: ask.task } : undefined);
};

const asNow = (key: Key): TurnAs => {
  const c = threadHooks.get(key.root, key.thread);
  const engine = engineOf(c);
  const { mode, modelChoice } = useAgent.getState();
  return { ...(engine ? { engine } : {}), mode: modeFor(mode, engine), ...(engine === "claude" && modelChoice ? { model: modelChoice } : {}) };
};

/** The card's Create: the same, for a block that wasn't carried out (the app was closed meanwhile, or it failed). */
export async function makeAsked(ask: WorktreeAsk) {
  const key = threadHooks.key();
  if (key) await moveOn(key, ask, asNow(key), ask.task ? { text: ask.task } : undefined);
}

export const openAsked = (dir: string) => void switchTo(dir);

/** A waiting message done in a worktree of its own, at once. */
export async function queuedToWorktree(id: string) {
  const key = threadHooks.key();
  const q = key && threadHooks.get(key.root, key.thread).queue?.find((m) => m.id === id);
  if (!key || !q) return;
  const as = asNow(key);
  threadHooks.update(key.root, key.thread, (s) => ({ queue: s.queue?.filter((m) => m.id !== id) }));
  const error = await moveOn(key, { branch: branchFromText(q.text) }, as, q, true);
  if (!error) return;
  // back where it was
  threadHooks.update(key.root, key.thread, (s) => ({ queue: [q, ...(s.queue ?? [])] }));
  useExplorer.getState().notify(error, "failed");
}

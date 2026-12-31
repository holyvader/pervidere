import type { AgentEngine, FlowGitAction, GitMoves, GitStatusFile } from "@pervidere/schema";
import { commitFiles, fetchGitStatus, generateCommitMessage, openRequest, planRequest, pushBranch } from "./api.ts";
import { useAssistants } from "./assistants.ts";
import { noteAppGitWrite } from "./appGitWrites.ts";
import { refOf } from "./commitDialog.ts";
import { useCodeEditor } from "./codeEditor.ts";
import { refreshGitStatus } from "./gitStatus.ts";
import { requestRefresh } from "./gitLog.ts";

/*
 * What a flow's action steps do (`runGraph`, lib/agentLoop.ts): commit, push, open a pull / merge
 * request, through the same routes as the Commit dialog. Nothing leaves this computer without a yes: a
 * push and a request always ask. A commit asks as soon as one of its files isn't surely the flow's own
 * (changed before it started, or by something other than its steps).
 */

export interface ActionDone {
  ok: boolean;
  /** One line for the conversation. */
  title: string;
  /** What the next step is told. */
  text: string;
  /** Why it wasn't done, when that takes more than the line (a git hook's output). */
  why?: string;
}
/** The owner's answer; undefined: the flow was stopped. */
export type AskOwner = (words: string, yes: string) => Promise<{ yes: boolean; text: string } | undefined>;
export interface FlowActions {
  run: (kind: FlowGitAction, ask: AskOwner, signal: AbortSignal) => Promise<ActionDone>;
}

const LIST_MAX = 12;
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** What a commit takes: the files, and those that aren't surely the flow's own. */
export function commitPlan(files: readonly GitStatusFile[], before: ReadonlySet<string>, changed: readonly string[]): { files: GitStatusFile[]; others: string[] } {
  const own = new Set(changed);
  return { files: [...files], others: files.filter((f) => before.has(f.path) || !own.has(f.path)).map((f) => f.path) };
}

/** What the owner reads before a commit that isn't only the flow's. */
export function commitQuestion(p: { files: GitStatusFile[]; others: string[] }, message: string, branch?: string): string {
  const others = new Set(p.others);
  const shown = [...p.files].sort((a, b) => Number(others.has(b.path)) - Number(others.has(a.path))).slice(0, LIST_MAX);
  const more = p.files.length - shown.length;
  const moreOthers = p.others.length - shown.filter((f) => others.has(f.path)).length;
  return `Commit ${plural(p.files.length, "file")}${branch ? ` on ${branch}` : ""}?\n${shown.map((f) => `- ${f.path}${others.has(f.path) ? " (not changed by this flow's steps)" : ""}`).join("\n")}${more ? `\n- and ${more} more${moreOthers ? ` (${moreOthers} not changed by this flow's steps)` : ""}` : ""}\n\nMessage:\n${message}`;
}

const RETRY_MS = 2000;
const RETRIES = 10;
/** The project is busy for a moment (a read, the turn that just ended): tried again for a while. */
async function patient<T>(act: () => Promise<T>, signal: AbortSignal): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await act();
    } catch (e) {
      if (i >= RETRIES || signal.aborted || !/try again (in a moment|when it's done)/i.test((e as Error).message)) throw e;
      await new Promise((r) => setTimeout(r, RETRY_MS));
    }
  }
}

const movesIn = async (dir: string) => {
  const res = await fetch(`/api/git/moves?${new URLSearchParams({ path: dir })}`, { cache: "no-store" });
  return res.ok ? ((await res.json()) as GitMoves) : undefined;
};
/** The branch checked out in a folder. */
export const branchIn = (dir: string): Promise<string | undefined> => movesIn(dir).then((m) => m?.branch, () => undefined);

/** Reads what is changed now, before the flow's first step. `changed`: the files the conversation's turns edited; `engine`: who writes the commit messages. */
export async function startActions(dir: string, changed: () => readonly string[], engine: AgentEngine = "claude"): Promise<FlowActions> {
  // unreadable: nothing is surely the flow's own
  let known = true;
  const before = new Set(await fetchGitStatus(dir, "head").then((s) => ((known = !s.error), s.files.map((f) => f.path)), () => ((known = false), [])));
  const branchNow = () => movesIn(dir);
  const no = (what: string, why: string): ActionDone => ({ ok: false, title: `${what}: you said no`, text: `The owner declined: ${what.toLowerCase()} was not done.${why.trim() ? ` They said: ${why.trim()}` : ""}` });
  const halted: ActionDone = { ok: false, title: "stopped", text: "The flow was stopped." };
  const wrote = () => {
    noteAppGitWrite();
    void refreshGitStatus();
    requestRefresh("write");
  };

  const commit = async (ask: AskOwner, signal: AbortSignal): Promise<ActionDone> => {
    const status = await fetchGitStatus(dir, "head");
    if (status.error) throw new Error(status.error);
    if (!status.files.length) return { ok: false, title: "nothing to commit", text: "There was nothing to commit: no file is changed." };
    const unsaved = Object.keys(useCodeEditor.getState().dirty).filter((p) => status.files.some((f) => f.path === p));
    if (unsaved.length) return { ok: false, title: `unsaved changes in ${unsaved[0]}`, text: `Nothing was committed: ${unsaved.join(", ")} has unsaved changes in the editor.` };
    const plan = commitPlan(status.files, before, known ? changed() : []);
    const refs = plan.files.map(refOf);
    const message = await generateCommitMessage(dir, refs, engine === "claude" ? undefined : useAssistants.getState().model[engine] || undefined, engine);
    if (signal.aborted) return halted;
    if (plan.others.length) {
      const a = await ask(commitQuestion(plan, message, status.repo?.branch ?? undefined), "Commit");
      if (!a) return halted;
      if (!a.yes) return no("Commit", a.text);
    }
    if (signal.aborted) return halted;
    try {
      const r = await patient(() => commitFiles(dir, refs, message, true), signal);
      // committed: what changes in them from here on is the flow's
      for (const f of plan.files) before.delete(f.path);
      const subject = message.split("\n")[0]!;
      return { ok: true, title: `${r.sha.slice(0, 7)} “${subject}” (${plural(r.files, "file")})`, text: `Committed ${plural(r.files, "file")}${r.branch ? ` on ${r.branch}` : ""} as ${r.sha.slice(0, 9)}:\n${message}` };
    } finally {
      wrote();
    }
  };

  const push = async (ask: AskOwner, signal: AbortSignal): Promise<ActionDone> => {
    const now = await branchNow();
    if (!now?.branch) return { ok: false, title: "not on a branch", text: "Nothing was pushed: no branch is checked out." };
    if (now.head[0] && now.remote[0]?.sha === now.head[0].sha) return { ok: true, title: `${now.branch} is already on ${now.remoteName}`, text: `Branch ${now.branch} was on ${now.remoteName} already; there was nothing to push.` };
    const a = await ask(`Push ${now.branch} to ${now.remoteName ?? "the remote"}?${now.head[0] ? `\nIts newest commit: ${now.head[0].subject}` : ""}`, "Push");
    if (!a) return halted;
    if (!a.yes) return no("Push", a.text);
    // the branch that was agreed to, not one checked out meanwhile
    const still = await branchNow();
    if (still?.branch !== now.branch) return { ok: false, title: "another branch is checked out now", text: `Nothing was pushed: ${still?.branch ?? "no branch"} was checked out while the question was open.` };
    try {
      const r = await patient(() => pushBranch(dir, true), signal);
      return { ok: true, title: `pushed to ${r.upstream}`, text: `Branch ${r.branch} was pushed to ${r.upstream}${r.created ? " (new there)" : ""}.` };
    } finally {
      wrote();
    }
  };

  const request = async (ask: AskOwner): Promise<ActionDone> => {
    const p = await planRequest(dir);
    const name = p.provider === "gitlab" ? "merge request" : "pull request";
    const mark = p.provider === "gitlab" ? "!" : "#";
    const said = (n: number, url: string | undefined, how: string): ActionDone => ({ ok: true, title: `${name} ${mark}${n} ${how}`, text: `The ${name} ${mark}${n} from ${p.head} to ${p.base} ${how === "opened" ? "was opened" : "was open already"}.${url ? `\n${url}` : ""}` });
    if (p.open) return said(p.open.number, p.open.url, "is open already");
    const a = await ask(`Open a ${name}: ${p.title}\n${p.head} → ${p.base}, ${plural(p.commits, "commit")}${p.body ? `\n\n${p.body.slice(0, 1500)}` : ""}`, `Open ${p.provider === "gitlab" ? "MR" : "PR"}`);
    if (!a) return halted;
    if (!a.yes) return no(`Open the ${name}`, a.text);
    const r = await openRequest(dir, p);
    return said(r.number, r.url, r.existed ? "is open already" : "opened");
  };

  return {
    run: async (kind, ask, signal) => {
      try {
        return await (kind === "commit" ? commit(ask, signal) : kind === "push" ? push(ask, signal) : request(ask));
      } catch (e) {
        const why = (e as Error).message;
        const [first, ...rest] = why.split("\n");
        const more = rest.join("\n").trim();
        const text = `It wasn't done: ${why}`;
        if (!more) return { ok: false, title: why.slice(0, 200), text };
        // "Couldn't commit: <the output's first line>": the output stays whole
        const lead = /^(Couldn't [a-z]+): (.+)$/.exec(first!);
        return { ok: false, title: (lead?.[1] ?? first!).replace(/:$/, "").slice(0, 200), text, why: lead ? `${lead[2]}\n${more}` : more };
      }
    },
  };
}

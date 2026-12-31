import type { GitSwitchCheck } from "@pervidere/schema";
import { type BranchIssue, branchNameProblem } from "@pervidere/schema/plugins";
import { create } from "zustand";
import { useExplorer } from "../store.ts";
import { useCodeEditor } from "./codeEditor.ts";
import { requestRefresh, useGitLog } from "./gitLog.ts";
import { refreshGitStatus, useGitStatus } from "./gitStatus.ts";
import { usePluginUi } from "./pluginUi.ts";
import { isAway } from "./workspace.ts";
import { leaveWorkspace } from "./leaveWorkspace.ts";

/*
 * The Git panel's safe writes (spec F11, review A21–A23, design §3 "F11 confirm dialogs"): New branch
 * from a commit (not switched to unless asked) and Switch to a local branch, always behind a dialog.
 * The dialogs (components/gitlog/{NewBranchDialog,SwitchBranchDialog}.tsx) read this store. A switch
 * is refused here, before any request, with unsaved Code buffers or while a comparison is shown;
 * the server refuses the rest (ignored files in the way, busy, a thread's copy). Uncommitted changes
 * aren't a refusal: the dialog warns and offers "Stash and switch" (the server stashes, then switches).
 *
 * The top bar's branch picker checks out through the same dialog (`askSwitch(branch, { dir, from,
 * leave })`): a remote branch (`origin/main`) checks out its local twin, made when missing; shown over
 * a branch's read-only view, the view is left once the checkout is done.
 */

/** `dir`: the panel's folder when the dialog opened; the check and the write go there (impl review S2). */
export type WriteAsk =
  | { kind: "new"; dir: string; sha: string; label: string }
  /** `from`: what's checked out, when the asker knows it; `leave`: the top bar's picker, which may be over a read-only view (left after the checkout). */
  | { kind: "switch"; dir: string; branch: string; from?: string; leave?: boolean };

/** A refusal as the dialog shows it: a line, maybe a list, maybe a line after it. */
export interface Refusal {
  code: string;
  text: string;
  files?: string[];
  after?: string;
}

interface GitWriteState {
  ask?: WriteAsk;
  /** /switch-check for the target (Switch, or New branch with "Switch to it"). */
  check?: GitSwitchCheck | "loading";
  busy?: boolean;
  /** The server's (or the client's) refusal of the last try. */
  refusal?: Refusal;
}

export const useGitWrite = create<GitWriteState>(() => ({}));
let back: HTMLElement | null = null;

/** Writes may be offered: the home project is shown (never a comparison's read-only workspace, F11.12). */
export function writesAllowed(): boolean {
  const snap = useExplorer.getState().snapshot;
  return !!useGitLog.getState().dir && !(snap && isAway(snap));
}

const remember = () => {
  const a = typeof document === "undefined" ? null : (document.activeElement as HTMLElement | null);
  back = a && !a.closest("[role=menu]") ? a : null;
};

export function askNewBranch(sha: string, label: string) {
  const dir = useGitLog.getState().dir;
  if (!dir) return;
  remember();
  useGitWrite.setState({ ask: { kind: "new", dir, sha, label }, check: undefined, busy: false, refusal: undefined });
}

export function askSwitch(branch: string, opts: { dir?: string; from?: string; leave?: boolean } = {}) {
  const dir = opts.dir ?? useGitLog.getState().dir;
  if (!dir) return;
  remember();
  // the client's refusal (unsaved buffers…) is computed live by the dialog: saving lifts it (code review N11)
  useGitWrite.setState({ ask: { kind: "switch", dir, branch, ...(opts.from ? { from: opts.from } : {}), ...(opts.leave ? { leave: true } : {}) }, check: undefined, busy: false, refusal: undefined });
  void loadSwitchCheck({ branch });
}

/** The top bar's checkout (branch picker, branch view): the same dialog, for `dir`, leaving a read-only view once done. */
export function askCheckout(dir: string, branch: string, from?: string) {
  const st = useGitStatus.getState();
  const known = from ?? (st.dir === dir ? (st.status?.repo?.branch ?? undefined) : undefined);
  askSwitch(branch, { dir, ...(known ? { from: known } : {}), leave: true });
}

// the panel shows another folder (openGitLog): a dialog asked for the old one closes (impl review S2)
useGitLog.subscribe((s, prev) => {
  const ask = useGitWrite.getState().ask;
  // (only a move away from the dialog's folder: the top bar's picker asks with the panel never opened)
  if (ask && s.dir !== prev.dir && prev.dir === ask.dir) closeGitWrite();
});

/** Closes the dialog; focus goes back where it was (the row), else to the log (F11.11). */
export function closeGitWrite() {
  useGitWrite.setState({ ask: undefined, check: undefined, busy: false, refusal: undefined });
  const to = back;
  back = null;
  if (typeof document === "undefined") return;
  setTimeout(() => {
    if (to?.isConnected) to.focus();
    else document.querySelector<HTMLElement>(".pv-gitlog__grid")?.focus();
  }, 0);
}

/** Code tabs with unsaved edits (relative paths). */
export const unsavedFiles = (): string[] => Object.keys(useCodeEditor.getState().dirty).sort();

/** What the client refuses before asking the server: a comparison shown, unsaved buffers. */
function client(): Refusal | undefined {
  const snap = useExplorer.getState().snapshot;
  const ask = useGitWrite.getState().ask;
  const leaves = ask?.kind === "switch" && ask.leave;
  if (snap && isAway(snap) && !leaves) return { code: "comparison", text: "Exit the comparison first." };
  const unsaved = unsavedFiles();
  if (unsaved.length) return { code: "unsaved", text: "Save or close these files first:", files: unsaved };
  return undefined;
}

/** What the Switch dialog shows now: the last try's refusal, else the client's (live), else the check's. */
export function switchRefusalNow(): Refusal | undefined {
  const s = useGitWrite.getState();
  return s.refusal ?? client() ?? checkRefusal(s.check);
}

/** The dialog's words for a server refusal (design §3). */
export function refusalOf(code: string | undefined, error: string, files?: string[]): Refusal {
  switch (code) {
    case "dirty":
      return { code, text: "There are uncommitted changes: commit or stash them first.", files };
    case "clobber":
      return { code, text: "Switching would overwrite files that aren't tracked here:", files, after: "Move them away first." };
    case "thread":
      return { code, text: "This is a thread's copy: branches are made in the project." };
    case "thread_branch":
      return { code, text: "Branches under pervidere/ belong to assistant threads: switching to one isn't offered." };
    case "exists":
      return { code, text: "That name is taken" };
    default:
      return { code: code ?? "error", text: error };
  }
}

/** At most `max` names, and how many more (the dialog's "+N more"). */
export function listShown(files: readonly string[], max = 8): { shown: string[]; more: number } {
  return { shown: files.slice(0, max), more: Math.max(0, files.length - max) };
}

/** The refusal the switch check implies (ignored files in the way), if any. Uncommitted changes aren't one: the dialog offers to stash them. */
export function checkRefusal(c: GitSwitchCheck | "loading" | undefined): Refusal | undefined {
  if (!c || c === "loading") return undefined;
  if (c.error) return { code: "error", text: c.error };
  if (c.clobber.length) return refusalOf("clobber", "", c.clobber);
  return undefined;
}

/** The uncommitted changes a switch would stash (the check's, else the last refusal's), [] for none. */
export function changesToStash(): string[] {
  const s = useGitWrite.getState();
  if (s.refusal?.code === "dirty") return s.refusal.files ?? [];
  return s.check && s.check !== "loading" ? s.check.dirty : [];
}

/** What the dialog says will be checked out: a remote branch's local twin (made, or behind by N). */
export function switchTargetLine(branch: string, c: GitSwitchCheck | "loading" | undefined): string | undefined {
  if (!c || c === "loading" || !c.local) return undefined;
  if (c.create) return `Creates the local branch ${c.local}, tracking ${branch}.`;
  if (c.behind) return `Checks out your local ${c.local}, ${c.behind} commit${c.behind === 1 ? "" : "s"} behind ${branch} (Update project brings it up to date).`;
  return `Checks out your local ${c.local}.`;
}

/** Live checks of a New branch name: git's rules, then the local branches (design §3 copy). */
export function nameProblem(name: string): string | undefined {
  if (!name) return undefined; // nothing typed yet: the button waits, no error shown
  const bad = branchNameProblem(name);
  if (bad) return bad;
  return useGitLog.getState().refs?.local.some((b) => b.name === name) ? "That name is taken" : undefined;
}

export async function loadSwitchCheck(target: { branch: string } | { sha: string }) {
  const asked = useGitWrite.getState().ask;
  if (!asked) return;
  useGitWrite.setState({ check: "loading" });
  const sp = new URLSearchParams({ path: asked.dir, ...target });
  let check: GitSwitchCheck;
  try {
    const res = await fetch(`/api/git/switch-check?${sp}`, { cache: "no-store" });
    const body = (await res.json().catch(() => ({}))) as GitSwitchCheck & { error?: string };
    check = res.ok ? body : { files: 0, dirty: [], clobber: [], error: body.error ?? `HTTP ${res.status}` };
  } catch (e) {
    check = { files: 0, dirty: [], clobber: [], error: (e as Error).message };
  }
  if (useGitWrite.getState().ask === asked) useGitWrite.setState({ check });
}

async function post(route: string, body: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
  try {
    const res = await fetch(`/api/git/${route}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    return { status: res.status, body: ((await res.json().catch(() => ({}))) ?? {}) as Record<string, unknown> };
  } catch (e) {
    return { status: 0, body: { error: (e as Error).message, code: "network" } };
  }
}

/** The panel, the Changes poll and the top bar's chip catch up after a write. */
function after(text: string) {
  useExplorer.getState().notify(text, "done");
  requestRefresh("write");
  void refreshGitStatus();
  usePluginUi.setState((s) => ({ gitTick: s.gitTick + 1 }));
}

const failed = (r: { status: number; body: Record<string, unknown> }) =>
  refusalOf(typeof r.body.code === "string" ? r.body.code : undefined, typeof r.body.error === "string" ? r.body.error : `HTTP ${r.status}`, Array.isArray(r.body.files) ? (r.body.files as string[]) : undefined);

/** Switch (the confirmed dialog): client guards, then POST /api/git/switch; `stash`: the uncommitted changes are stashed first. */
export async function confirmSwitch(stash = false): Promise<boolean> {
  const s = useGitWrite.getState();
  if (s.ask?.kind !== "switch" || s.busy) return false;
  const no = client();
  if (no) return void useGitWrite.setState({ refusal: no }), false;
  useGitWrite.setState({ busy: true, refusal: undefined });
  const r = await post("switch", { path: s.ask.dir, branch: s.ask.branch, ...(stash ? { stash: true } : {}) });
  // the dialog may have been closed (Esc) and another opened meanwhile: only this one is touched (code review N12)
  const same = useGitWrite.getState().ask === s.ask;
  if (r.status !== 200) return void (same && useGitWrite.setState({ busy: false, refusal: failed(r) })), false;
  const to = typeof r.body.branch === "string" ? r.body.branch : s.ask.branch;
  // the top bar's picker over a branch's read-only view: back to the project, now on that branch
  if (s.ask.leave) {
    const snap = useExplorer.getState().snapshot;
    if (snap && isAway(snap)) leaveWorkspace();
  }
  after(switchedText(to, r.body));
  if (same) closeGitWrite();
  return true;
}

/** The toast after a switch: made from a remote branch, changes stashed. */
export function switchedText(to: string, body: Record<string, unknown>): string {
  const made = body.created && typeof body.tracking === "string" ? ` (a new local branch tracking ${body.tracking})` : "";
  const stashed = typeof body.stashed === "string" ? `. Your changes are in the stash: “${body.stashed}”` : "";
  return `Checked out ${to}${made}${stashed}`;
}

/** Create (and maybe switch to) the branch: POST /api/git/branch-at. */
export async function confirmNewBranch(name: string, doSwitch: boolean, issue?: BranchIssue): Promise<boolean> {
  const s = useGitWrite.getState();
  if (s.ask?.kind !== "new" || s.busy || nameProblem(name) || !name) return false;
  if (doSwitch) {
    const no = client();
    if (no) return void useGitWrite.setState({ refusal: no }), false;
  }
  useGitWrite.setState({ busy: true, refusal: undefined });
  const r = await post("branch-at", { path: s.ask.dir, name, sha: s.ask.sha, switch: doSwitch, ...(issue ? { issue } : {}) });
  const same = useGitWrite.getState().ask === s.ask;
  if (r.status !== 200) {
    if (r.body.created) requestRefresh("write");
    return void (same && useGitWrite.setState({ busy: false, refusal: failed(r) })), false;
  }
  if (issue) usePluginUi.setState((u) => ({ gitTick: u.gitTick + 1 }));
  after(doSwitch ? `Switched to a new branch ${name}` : `Created ${name}`);
  if (same) closeGitWrite();
  return true;
}

/** The client's own refusal for a switch, for the dialog to show at once (unsaved, comparison). */
export const clientRefusal = client;

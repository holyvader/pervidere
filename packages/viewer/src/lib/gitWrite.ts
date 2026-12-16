import type { GitSwitchCheck } from "@rae/schema";
import { branchNameProblem } from "@rae/schema/plugins";
import { create } from "zustand";
import { useExplorer } from "../store.ts";
import { useCodeEditor } from "./codeEditor.ts";
import { requestRefresh, useGitLog } from "./gitLog.ts";
import { refreshGitStatus } from "./gitStatus.ts";
import { usePluginUi } from "./pluginBridge.ts";
import { isAway } from "./workspace.ts";

/*
 * The Git panel's safe writes (spec F11, review A21–A23, design §3 "F11 confirm dialogs"): New branch
 * from a commit (not switched to unless asked) and Switch to a local branch, always behind a dialog.
 * The dialogs (components/gitlog/{NewBranchDialog,SwitchBranchDialog}.tsx) read this store. A switch
 * is refused here, before any request, with unsaved Code buffers or while a comparison is shown;
 * the server refuses the rest (dirty tree, ignored files in the way, busy, a thread's copy).
 */

/** `dir`: the panel's folder when the dialog opened; the check and the write go there (impl review S2). */
export type WriteAsk = { kind: "new"; dir: string; sha: string; label: string } | { kind: "switch"; dir: string; branch: string };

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

export function askSwitch(branch: string) {
  const dir = useGitLog.getState().dir;
  if (!dir) return;
  remember();
  // the client's refusal (unsaved buffers…) is computed live by the dialog: saving lifts it (code review N11)
  useGitWrite.setState({ ask: { kind: "switch", dir, branch }, check: undefined, busy: false, refusal: undefined });
  void loadSwitchCheck({ branch });
}

// the panel shows another folder (openGitLog): a dialog asked for the old one closes (impl review S2)
useGitLog.subscribe((s) => {
  const ask = useGitWrite.getState().ask;
  if (ask && s.dir !== ask.dir) closeGitWrite();
});

/** Closes the dialog; focus goes back where it was (the row), else to the log (F11.11). */
export function closeGitWrite() {
  useGitWrite.setState({ ask: undefined, check: undefined, busy: false, refusal: undefined });
  const to = back;
  back = null;
  if (typeof document === "undefined") return;
  setTimeout(() => {
    if (to?.isConnected) to.focus();
    else document.querySelector<HTMLElement>(".rae-gitlog__grid")?.focus();
  }, 0);
}

/** Code tabs with unsaved edits (relative paths). */
export const unsavedFiles = (): string[] => Object.keys(useCodeEditor.getState().dirty).sort();

/** What the client refuses before asking the server: a comparison shown, unsaved buffers. */
function client(): Refusal | undefined {
  const snap = useExplorer.getState().snapshot;
  if (snap && isAway(snap)) return { code: "comparison", text: "Exit the comparison first." };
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
      return { code, text: "Branches under rae/ belong to Claude threads: switching to one isn't offered." };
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

/** The refusal the switch check implies (dirty first, then clobber), if any. */
export function checkRefusal(c: GitSwitchCheck | "loading" | undefined): Refusal | undefined {
  if (!c || c === "loading") return undefined;
  if (c.error) return { code: "error", text: c.error };
  if (c.dirty.length) return refusalOf("dirty", "", c.dirty);
  if (c.clobber.length) return refusalOf("clobber", "", c.clobber);
  return undefined;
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
  useExplorer.getState().notify(text);
  requestRefresh("write");
  void refreshGitStatus();
  usePluginUi.setState((s) => ({ gitTick: s.gitTick + 1 }));
}

const failed = (r: { status: number; body: Record<string, unknown> }) =>
  refusalOf(typeof r.body.code === "string" ? r.body.code : undefined, typeof r.body.error === "string" ? r.body.error : `HTTP ${r.status}`, Array.isArray(r.body.files) ? (r.body.files as string[]) : undefined);

/** Switch (the confirmed dialog): client guards, then POST /api/git/switch. */
export async function confirmSwitch(): Promise<boolean> {
  const s = useGitWrite.getState();
  if (s.ask?.kind !== "switch" || s.busy) return false;
  const no = client();
  if (no) return void useGitWrite.setState({ refusal: no }), false;
  useGitWrite.setState({ busy: true, refusal: undefined });
  const r = await post("switch", { path: s.ask.dir, branch: s.ask.branch });
  // the dialog may have been closed (Esc) and another opened meanwhile: only this one is touched (code review N12)
  const same = useGitWrite.getState().ask === s.ask;
  if (r.status !== 200) return void (same && useGitWrite.setState({ busy: false, refusal: failed(r) })), false;
  after(`Switched to ${s.ask.branch}`);
  if (same) closeGitWrite();
  return true;
}

/** Create (and maybe switch to) the branch: POST /api/git/branch-at. */
export async function confirmNewBranch(name: string, doSwitch: boolean): Promise<boolean> {
  const s = useGitWrite.getState();
  if (s.ask?.kind !== "new" || s.busy || nameProblem(name) || !name) return false;
  if (doSwitch) {
    const no = client();
    if (no) return void useGitWrite.setState({ refusal: no }), false;
  }
  useGitWrite.setState({ busy: true, refusal: undefined });
  const r = await post("branch-at", { path: s.ask.dir, name, sha: s.ask.sha, switch: doSwitch });
  const same = useGitWrite.getState().ask === s.ask;
  if (r.status !== 200) {
    if (r.body.created) requestRefresh("write");
    return void (same && useGitWrite.setState({ busy: false, refusal: failed(r) })), false;
  }
  after(doSwitch ? `Switched to a new branch ${name}` : `Created ${name}`);
  if (same) closeGitWrite();
  return true;
}

/** The client's own refusal for a switch, for the dialog to show at once (unsaved, comparison). */
export const clientRefusal = client;

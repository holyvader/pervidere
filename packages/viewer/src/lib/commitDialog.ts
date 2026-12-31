import type { GitStatusFile } from "@pervidere/schema";
import { create } from "zustand";
import { type CommitFileRef, commitFiles, fetchGitStatus, generateCommitMessage, pushBranch } from "./api.ts";
import { aiName, currentEngine } from "./agent.ts";
import { readAi } from "./aiSettings.ts";
import { useAssistants } from "./assistants.ts";
import { useCodeEditor } from "./codeEditor.ts";
import { refreshGitStatus } from "./gitStatus.ts";
import { goToCommit, openGitLog, refresh as refreshGitLog, requestRefresh } from "./gitLog.ts";
import { showGitLog } from "./gitSpace.ts";
import { readSetting, writeSetting } from "./settings.ts";
import { useExplorer } from "../store.ts";

/*
 * The Changes panel's Commit dialog (Bart 2026-12-18): the working tree's changes against HEAD (never
 * the base branch: a commit takes uncommitted changes), ticked files, a message (typed, or written by
 * Claude), Commit or Commit and push. While it runs the dialog says what it's doing in one short line;
 * when it's done the dialog closes and a notice says so (a system notification too while the window
 * is in the background). A failure stays in the dialog, in words, with what to do next.
 * Components: components/git/CommitDialog.tsx; server: scanner/src/gitCommit.ts.
 */

export type CommitPhase = "idle" | "loading" | "generating" | "committing" | "pushing";

export interface CommitDialogState {
  open: boolean;
  /** Which button is the dialog's main one (⌘Enter): opened from Commit or from Commit and push. */
  push: boolean;
  /** The project folder it commits in. */
  dir?: string;
  /** The working tree against HEAD, read when the dialog opens (and after a commit that didn't push). */
  files: GitStatusFile[];
  branch?: string;
  /** HEAD's sha (what the diffs are against; git's empty tree before the first commit). */
  base?: string;
  /** No commit yet: this one is the repository's first (review #3). */
  first: boolean;
  /** Unticked files (everything starts ticked, or only `only` when opened from a file's menu). */
  unticked: ReadonlySet<string>;
  /** The file whose diff is in sight. */
  picked?: string;
  message: string;
  hooks: boolean;
  phase: CommitPhase;
  /** What went wrong, in words (stays until the next action). */
  error?: string;
  /** A commit that went in when its push then failed: Push again pushes without committing. */
  committed?: { sha: string; subject: string };
  /** Bumped on each open: the dialog remounts its parts. */
  n: number;
}

const HOOKS_KEY = "pervidere.commit.hooks";
/** The message being written, kept per project until it's committed (closing the dialog keeps it). */
const draftKey = (dir: string) => `pervidere.commit.draft:${dir}`;

/** Every field (undefined too): a zustand `set` merges, so one left out would carry over to the next open. */
const closed = (): Omit<CommitDialogState, "n" | "hooks"> => ({ open: false, push: false, dir: undefined, files: [], branch: undefined, base: undefined, first: false, unticked: new Set(), picked: undefined, message: "", phase: "idle", error: undefined, committed: undefined });
export const useCommitDialog = create<CommitDialogState>(() => ({ ...closed(), hooks: readSetting<boolean>(HOOKS_KEY, true), n: 0 }));
const get = useCommitDialog.getState;
const set = useCommitDialog.setState;

/* ------------------------------------------------------------------ pure helpers (tested) */

/** The ticked files, in list order. */
export const tickedFiles = (files: GitStatusFile[], unticked: ReadonlySet<string>) => files.filter((f) => !unticked.has(f.path));

/** What the server is sent for a file: a rename names its old path too. */
export const refOf = (f: GitStatusFile): CommitFileRef => (f.status === "renamed" && f.from ? { file: f.path, from: f.from } : { file: f.path });

/** The commit's first line (what the notice quotes), cut at 60 characters. */
export function subjectOf(message: string): string {
  const line = message.trim().split("\n")[0]!.trim();
  return line.length > 60 ? `${line.slice(0, 59)}…` : line;
}

/** The short status line under the buttons while something runs. */
export function phaseText(phase: CommitPhase, o: { count: number; remote?: string; branch?: string }): string {
  const files = o.count === 1 ? "1 file" : `${o.count} files`;
  switch (phase) {
    case "loading":
      return "Reading the changes…";
    case "generating":
      return `${aiName()} is writing a message for ${files}…`;
    case "committing":
      return `Committing ${files}…`;
    case "pushing":
      return `Pushing${o.branch ? ` ${o.branch}` : ""}${o.remote ? ` to ${o.remote}` : ""}…`;
    default:
      return "";
  }
}

/** Why the main button can't run now, or undefined. */
export function blocker(o: { ticked: number; message: string; phase: CommitPhase; dirty: string[] }): string | undefined {
  if (o.phase !== "idle") return phaseText(o.phase, { count: o.ticked });
  if (!o.ticked) return "Tick the files to commit";
  if (!o.message.trim()) return "Write a commit message";
  if (o.dirty.length) return `${o.dirty.length === 1 ? o.dirty[0] : `${o.dirty.length} files`} ${o.dirty.length === 1 ? "has" : "have"} unsaved changes in the editor: save first`;
  return undefined;
}

/** The notice when it's done. */
export function doneText(o: { sha: string; subject: string; count: number; pushed?: { upstream: string; created: boolean } }): string {
  const what = `Committed ${o.sha.slice(0, 7)} “${o.subject}” (${o.count === 1 ? "1 file" : `${o.count} files`})`;
  if (!o.pushed) return what;
  return `${what} and pushed to ${o.pushed.upstream}${o.pushed.created ? " (new on the remote)" : ""}`;
}

/* ------------------------------------------------------------------ actions */

const projectDir = () => {
  const s = useExplorer.getState().snapshot;
  return s?.rootDir;
};

/** Opens the dialog: `push` picks the main button; `only` ticks just those files (a file's menu). */
/** Reads the changes again (the dialog's Refresh). */
export const refreshCommitDialog = () => {
  if (get().phase !== "idle") return;
  set({ phase: "loading", error: undefined });
  return reload();
};

export async function openCommitDialog(opts: { push?: boolean; only?: string[] } = {}) {
  const dir = projectDir();
  if (!dir) return;
  set({ ...closed(), open: true, push: !!opts.push, dir, phase: "loading", message: readSetting<string>(draftKey(dir), ""), n: get().n + 1 });
  await reload(opts.only);
}

/** Reads the working tree against HEAD again (keeps what was unticked). */
async function reload(only?: string[]) {
  const dir = get().dir;
  if (!dir) return;
  try {
    const status = await fetchGitStatus(dir, "head");
    if (get().dir !== dir || !get().open) return;
    if (status.error) return set({ phase: "idle", files: [], error: status.error });
    if (!status.repo) return set({ phase: "idle", files: [], error: "This project isn't in git: there's nothing to commit to." });
    const files = status.files;
    const unticked = only ? new Set(files.filter((f) => !only.includes(f.path)).map((f) => f.path)) : new Set([...get().unticked].filter((p) => files.some((f) => f.path === p)));
    const picked = get().picked && files.some((f) => f.path === get().picked) ? get().picked : (only?.find((p) => files.some((f) => f.path === p)) ?? files[0]?.path);
    set({ phase: "idle", files, branch: status.repo.branch, base: status.compared?.sha ?? status.repo.head, first: !!status.compared?.unborn, unticked, picked });
  } catch (e) {
    if (get().dir === dir) set({ phase: "idle", error: (e as Error).message });
  }
}

export function closeCommitDialog() {
  // a running commit finishes on its own (its notice still comes); the dialog just goes
  set({ open: false });
}

export function setMessage(message: string) {
  set({ message, error: undefined });
  const dir = get().dir;
  if (dir) writeSetting(draftKey(dir), message || undefined);
}

export function setHooks(hooks: boolean) {
  writeSetting(HOOKS_KEY, hooks);
  set({ hooks });
}

export const pickFile = (path: string) => set({ picked: path });

export function toggleFile(path: string) {
  const u = get().unticked;
  set({ unticked: u.has(path) ? new Set([...u].filter((p) => p !== path)) : new Set([...u, path]), error: undefined });
}

/** Ticks (true) or unticks every file, or only `paths`. */
export function tickAll(on: boolean, paths?: string[]) {
  const of = paths ?? get().files.map((f) => f.path);
  const u = new Set(get().unticked);
  for (const p of of) {
    if (on) u.delete(p);
    else u.add(p);
  }
  set({ unticked: u, error: undefined });
}

/** Claude writes the message from the ticked files' changes (replacing what's typed). */
export async function generateMessage() {
  const { dir, files, unticked, phase } = get();
  const ticked = tickedFiles(files, unticked);
  const engine = currentEngine();
  if (!dir || phase !== "idle" || !engine) return;
  if (!ticked.length) return set({ error: `Tick the files ${aiName()} should describe` });
  set({ phase: "generating", error: undefined });
  try {
    const message = await generateCommitMessage(dir, ticked.map(refOf), (engine === "claude" ? readAi(dir).model : useAssistants.getState().model[engine]) || undefined, engine);
    if (get().dir !== dir) return;
    setMessage(message);
    set({ phase: "idle" });
  } catch (e) {
    if (get().dir === dir) set({ phase: "idle", error: (e as Error).message });
  }
}

const unsaved = (files: GitStatusFile[]) => {
  const dirty = useCodeEditor.getState().dirty;
  return files.filter((f) => dirty[f.path]).map((f) => f.path.slice(f.path.lastIndexOf("/") + 1));
};
export const unsavedOf = unsaved;

/** Commit (and push when `push`); closes and notifies when everything went through. */
export async function submitCommit(push: boolean) {
  const s = get();
  const dir = s.dir;
  if (!dir || s.phase !== "idle") return;
  // a commit that went in already (its push failed): only the push again
  if (s.committed) return pushOnly(dir, s.committed, push);
  const ticked = tickedFiles(s.files, s.unticked);
  const why = blocker({ ticked: ticked.length, message: s.message, phase: s.phase, dirty: unsaved(ticked) });
  if (why) return set({ error: why });
  set({ phase: "committing", error: undefined });
  let sha: string;
  try {
    sha = (await commitFiles(dir, ticked.map(refOf), s.message, s.hooks)).sha;
  } catch (e) {
    return set({ phase: "idle", error: (e as Error).message });
  } finally {
    void refreshGitStatus();
    requestRefresh("write");
  }
  const subject = subjectOf(s.message);
  // the message is used: the draft goes
  writeSetting(draftKey(dir), undefined);
  if (!push) return finish(dir, doneText({ sha, subject, count: ticked.length }), sha);
  set({ committed: { sha, subject }, message: "" });
  await pushOnly(dir, { sha, subject }, true, ticked.length);
}

async function pushOnly(dir: string, committed: { sha: string; subject: string }, push: boolean, count?: number) {
  if (!push) return finish(dir, `Committed ${committed.sha.slice(0, 7)} “${committed.subject}” (not pushed)`, committed.sha);
  set({ phase: "pushing", error: undefined });
  try {
    const r = await pushBranch(dir, get().hooks);
    requestRefresh("write");
    finish(dir, count !== undefined ? doneText({ ...committed, count, pushed: r }) : `Pushed ${committed.sha.slice(0, 7)} “${committed.subject}” to ${r.upstream}`, committed.sha);
  } catch (e) {
    // the commit is in; the dialog stays with the reason and Push again
    set({ phase: "idle", error: `Committed ${committed.sha.slice(0, 7)}, but the push failed. ${(e as Error).message}` });
    void reload();
  }
}

/** Closes the dialog and says it's done: the app's notice (Show in Git log), and the system's while the window is in the background. */
function finish(dir: string, text: string, sha: string) {
  set({ ...closed(), n: get().n });
  useExplorer.getState().notify(text, "done", { label: "Show in Git log", run: () => void showCommitInLog(dir, sha) });
  systemNotice("Commit done", text);
}

export async function showCommitInLog(dir: string, sha: string) {
  showGitLog();
  openGitLog(dir);
  await refreshGitLog("write");
  await goToCommit(sha);
}

/** A system notification, only while the window isn't in front and only when they're already allowed (never asks). */
export function systemNotice(title: string, body: string) {
  try {
    if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
    if (typeof document !== "undefined" && document.hasFocus()) return;
    new Notification(title, { body, silent: true });
  } catch {
    /* not available here */
  }
}

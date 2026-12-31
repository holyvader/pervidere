import { create } from "zustand";
import { gitInit } from "./api.ts";
import { isComparison } from "./diff.ts";
import { refresh as refreshGitLog, useGitLog } from "./gitLog.ts";
import { refreshGitStatus, useGitStatus } from "./gitStatus.ts";
import { useExplorer } from "../store.ts";
import { usePluginUi } from "./pluginUi.ts";

/*
 * Whether the open project is in a git repository, and Initialize Git Repository (owner feedback
 * OF2): the menu bar's Git menu, the palette, and the Changes view's and Git panel's "no repository"
 * states. The answer comes from what the app already reads: git status (the Changes view, polled),
 * else the top bar's overview (GET /api/git per snapshot), else the Git panel's refs.
 */

export type RepoState = "repo" | "none" | "unknown";

/** The project folder on screen while it's the working tree (not a comparison, not a branch's commit). */
export function workingTreeRoot(): string | undefined {
  const s = useExplorer.getState().snapshot;
  return s?.rootDir && !isComparison(s) && !s.commit ? s.rootDir : undefined;
}

/** The open project's repository: there, none (git answered "not a repository"), or not known yet / git missing. */
export function projectRepoState(): RepoState {
  const root = useExplorer.getState().snapshot?.rootDir;
  if (!root) return "unknown";
  const st = useGitStatus.getState();
  if (st.dir === root && st.status) return st.status.repo ? "repo" : st.status.error ? "unknown" : "none";
  const git = usePluginUi.getState().git;
  if (git?.dir === root) return git.overview.repo ? "repo" : git.overview.error ? "unknown" : "none";
  const gl = useGitLog.getState();
  if (gl.dir === root && gl.phase === "norepo") return "none";
  if (gl.dir === root && gl.refs?.repo) return "repo";
  return "unknown";
}

export const useGitInit = create<{ busy: boolean }>(() => ({ busy: false }));

/** Initialize is offered: a working tree known not to be in a repository, nothing running. */
export const canInitRepository = () => !!workingTreeRoot() && projectRepoState() === "none" && !useGitInit.getState().busy;

/** `git init` in the open project; then every git reader asks again (the menu flips to the repository's items). */
export async function initRepository(): Promise<boolean> {
  const dir = workingTreeRoot();
  if (!dir || useGitInit.getState().busy) return false;
  const notify = useExplorer.getState().notify;
  useGitInit.setState({ busy: true });
  try {
    const r = await gitInit(dir);
    notify(`Initialized a git repository in ${dir.split(/[\\/]/).filter(Boolean).pop() ?? dir}${r.branch ? ` (branch ${r.branch})` : ""}`, "done");
    return true;
  } catch (e) {
    notify(`Couldn't initialize a git repository: ${(e as Error).message}`, "failed");
    return false;
  } finally {
    useGitInit.setState({ busy: false });
    // the top bar's overview, the Changes view's status and the Git panel read git again
    usePluginUi.setState((s) => ({ gitTick: s.gitTick + 1 }));
    void refreshGitStatus();
    if (useGitLog.getState().dir === dir) void refreshGitLog("button");
  }
}

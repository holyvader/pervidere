import type { MenuEntry } from "@pervidere/design-system";
import { IconHistory } from "@pervidere/design-system/icons";
import { showHistory, useGitLog } from "../../lib/gitLog.ts";
import { useGitStatus } from "../../lib/gitStatus.ts";
import { useExplorer } from "../../store.ts";
import { I, later } from "./elementMenu.tsx";

/*
 * "Show history" (spec F10): the Git panel's log filtered to a project-relative path, following
 * renames for a file. Offered by the element menu (files, folders), the Project tree, the Code tab
 * and editor menus and the Changes view; absent when the project isn't in a git repository.
 */

/** Whether the open project is in a git repository (as the Changes view or the Git panel last read it). */
export function projectInRepo(): boolean {
  const root = useExplorer.getState().snapshot?.rootDir;
  if (!root) return false;
  const st = useGitStatus.getState();
  if (st.dir === root && st.status) return !!st.status.repo;
  const gl = useGitLog.getState();
  return gl.dir === root && !!gl.refs?.repo;
}

/** The entry for a file or folder (project-relative); none outside a repository or for the project's root. */
export function historyEntries(path: string, opts: { folder?: boolean } = {}): MenuEntry[] {
  const p = path.replace(/^\.\/?/, "").replace(/\/$/, "");
  if (!p || !projectInRepo()) return [];
  const dir = useExplorer.getState().snapshot?.rootDir;
  return [{ type: "item", value: "git-history", label: opts.folder ? "Show history of this folder" : "Show history", icon: <IconHistory size={I} />, onSelect: later(() => showHistory(p, { folder: opts.folder, dir })) }];
}

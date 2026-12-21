import type { GitSyncedCommit } from "@rae/schema";
import { openCompare } from "../../lib/compareDialog.ts";
import { commitLabel, commitRequest } from "../../lib/gitCompare.ts";
import { goToCommit, openGitLog } from "../../lib/gitLog.ts";
import { toggleGitPanel } from "../../lib/panel.ts";
import { chipLabel, closeSyncNews, type SyncRecord } from "../../lib/syncNews.ts";
import { useExplorer } from "../../store.ts";

/* What changed's ways out (the dialog, its menus, the status bar chip): each closes the dialog first. */

export const openSettings = () => {
  closeSyncNews();
  useExplorer.getState().setSettingsOpen(true, "Updates");
};

export function showCommitOnDiagram(dir: string, c: GitSyncedCommit) {
  const r = commitRequest(c);
  if (!r) return;
  closeSyncNews();
  void openCompare(dir, r, { label: commitLabel(c.sha, c.subject) });
}

export function showSyncOnDiagram(r: SyncRecord) {
  closeSyncNews();
  void openCompare(r.dir, { base: r.from, head: r.to, against: "base" }, { label: `What changed: ${chipLabel(r)}` });
}

export function showInGitLog(dir: string, sha?: string) {
  closeSyncNews();
  toggleGitPanel(true);
  openGitLog(dir);
  if (sha) void goToCommit(sha);
}

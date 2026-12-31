import type { HostRequestDetail, HostRequestRow } from "@pervidere/schema";
import { currentEngine, pickAssistant, useAgent } from "../../lib/agent.ts";
import { openCompare } from "../../lib/compareDialog.ts";
import { branchBase, requestForm } from "../../lib/gitCompare.ts";
import { useGitLog } from "../../lib/gitLog.ts";
import { askSwitch, writesAllowed } from "../../lib/gitWrite.ts";
import { checkoutTarget, loadMergeRequests, loadMrDetail, mrMark, reviewPrompt, useMergeRequests } from "../../lib/mergeRequests.ts";
import { createThread } from "../../lib/threads.ts";
import { useExplorer, type NoticeKind } from "../../store.ts";

/* What the Merge requests tab's buttons and menus do (GT3): the existing Compare dialog, the switch dialog, a Claude thread. */

const notify = (text: string, kind: NoticeKind) => useExplorer.getState().notify(text, kind);

/** The request in the Compare dialog (its diff and review threads), against the branch it merges into. */
export function openMr(r: HostRequestRow, scope?: { kind: "file"; path: string }) {
  const s = useGitLog.getState();
  const dir = s.dir;
  if (!dir || !s.refs) return notify("The repository isn't read yet", "warning");
  void openCompare(dir, requestForm(r, branchBase(s.refs, r)), scope ? { scope } : {});
}
export const openMrFile = (r: HostRequestRow, path: string) => openMr(r, { kind: "file", path });

/** Check out branch: the switch dialog (confirmed there; refused with uncommitted changes, as every switch). */
export function checkOut(r: HostRequestRow) {
  if (!writesAllowed()) return notify("Not while a comparison is shown: go back to your project first", "warning");
  const t = checkoutTarget(r, useGitLog.getState().refs);
  if ("reason" in t) return notify(t.reason, "warning");
  if (t.current) return notify(`\`${t.branch}\` is already checked out`, "info");
  askSwitch(t.branch);
}

export const refreshMrs = () => void loadMergeRequests(useMergeRequests.getState().dir ?? useGitLog.getState().dir, true);

/** Ask Claude to review: a new thread, Ask mode (read only), with the request and its files as context. `by`: who reviews. */
export async function askReview(r: HostRequestRow, by = currentEngine()) {
  await loadMrDetail(r.number);
  const d = useMergeRequests.getState().details[r.number];
  const detail = d && d !== "loading" && !d.error ? (d as HostRequestDetail) : undefined;
  const title = `Review ${mrMark(r)}${r.title ? `: ${r.title.slice(0, 40)}` : ""}`;
  try {
    await createThread(title);
    if (by) pickAssistant(by);
  } catch (e) {
    return notify(`Couldn't start a thread: ${(e as Error).message}`, "failed");
  }
  const a = useAgent.getState();
  a.setOpen(true);
  void a.send(reviewPrompt(r, detail), { mode: "ask" });
}

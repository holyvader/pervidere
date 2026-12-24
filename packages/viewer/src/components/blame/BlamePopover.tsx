import { ActionIconButton, Button, Popover, Spinner } from "@pervidere/design-system";
import { IconCopy, IconPullRequest } from "@pervidere/design-system/icons";
import type { GitBlameCommit, GitRequest } from "@pervidere/schema";
import { type MouseEvent, useEffect, useMemo } from "react";
import { closeCommitDiff, closeCommitPopover, fullDate, loadOrigin, relativeDate, showCommitDiff, showCommitInGit, useBlame } from "../../lib/blame.ts";
import { useAiName } from "../../lib/agent.ts";
import { openCommitDialog } from "../../lib/commitDialog.ts";
import { CommitChangesModal } from "../gitlog/CommitChangesModal.tsx";
import { openMenu } from "../../lib/menuHost.ts";
import { copyText } from "../menus/elementMenu.tsx";
import { askAboutCommit, openBlameRequest, popoverMenu } from "./blameMenus.tsx";
import "./blame.css";

/*
 * Git blame's commit popover (GT2): opened from an annotation block or "Show commit for line N".
 * The subject and body, author and date, the sha (copy), the files changed, the pull / merge request
 * it came with (opens in the Compare dialog), and Show Commit in Git Log · Show Diff (the Commit
 * changes dialog) · Ask Claude. Mounted once in App, with the Commit changes dialog it opens.
 */

export function BlameHost() {
  const pop = useBlame((s) => s.popover);
  const changes = useBlame((s) => s.changes);
  return (
    <>
      {pop && <BlamePopover key={`${pop.root}|${pop.sha}|${pop.line}`} />}
      {changes && <BlameChanges root={changes.root} sha={changes.sha} />}
    </>
  );
}

function BlamePopover() {
  const pop = useBlame((s) => s.popover)!;
  const details = useBlame((s) => s.details[`${pop.root}|${pop.sha}`]);
  const origin = useBlame((s) => s.origins[`${pop.root}|${pop.sha}`]);
  const load = useBlame((s) => s.data[`${pop.root}|${pop.file}`]);
  const commit: GitBlameCommit | undefined = useMemo(() => (load && load.phase !== "error" ? load.blame : undefined)?.commits.find((c) => c.sha === pop.sha), [load, pop.sha]);
  const ai = useAiName();
  const uncommitted = /^0+$/.test(pop.sha);
  const full = details && "commit" in details ? details : undefined;
  const request: GitRequest | undefined = origin?.phase === "done" ? origin.requests[0] : undefined;
  const menu = (e: MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    openMenu(e, () => popoverMenu({ file: pop.file, line: pop.line, commit, request }), commit?.summary);
  };
  useEffect(() => {
    if (!uncommitted && !origin) void loadOrigin(pop.root, pop.sha);
  }, [origin, pop.root, pop.sha, uncommitted]);

  return (
    <Popover open onOpenChange={(o) => !o && Date.now() - pop.openedAt > 400 && closeCommitPopover()} at={pop.at} placement="bottom-start" label={uncommitted ? "Not committed yet" : `Commit ${pop.sha.slice(0, 8)}`} width="440px">
      <div className="pv-blame-pop" data-blame-popover={pop.sha} data-menu="" tabIndex={-1} onContextMenu={menu}>
        {uncommitted ? (
          <>
            <div className="pv-blame-pop__subject">Not committed yet</div>
            <div className="pv-blame-pop__meta">Line {pop.line} has changes in your working tree that aren't in any commit yet.</div>
            <div className="pv-blame-pop__actions">
              <Button size="xs" variant="outline" data-action="blame-commit" onClick={() => (closeCommitPopover(), void openCommitDialog({ only: [pop.file] }))}>
                Commit this file…
              </Button>
            </div>
          </>
        ) : (
          <>
            <div className="pv-blame-pop__subject" data-blame-subject="">{full?.commit?.subject ?? commit?.summary ?? pop.sha.slice(0, 8)}</div>
            <div className="pv-blame-pop__meta">
              <span data-blame-author="">{full?.commit?.author ?? commit?.author}</span>
              {(full?.commit?.authorDate ?? commit?.date) && (
                <span title={fullDate(full?.commit?.authorDate ?? commit!.date)}>
                  {fullDate(full?.commit?.authorDate ?? commit!.date)} · {relativeDate(full?.commit?.authorDate ?? commit!.date)}
                </span>
              )}
            </div>
            <div className="pv-blame-pop__sha">
              <code data-blame-sha={pop.sha}>{pop.sha.slice(0, 10)}</code>
              <ActionIconButton label="Copy hash" size="2xs" icon={<IconCopy size={12} />} onClick={() => copyText(pop.sha, "the hash")} />
              {full && <span data-blame-files={full.files.length}>{(full.filesTruncated ?? full.files.length) === 1 ? "1 file changed" : `${full.filesTruncated ?? full.files.length} files changed`}</span>}
              {!details && <Spinner size="xs" />}
            </div>
            {full?.commit?.body && <pre className="pv-blame-pop__body">{full.commit.body}</pre>}
            {details && "error" in details && details.error && <div className="pv-blame-pop__note">Couldn't read the commit: {details.error}</div>}
            <div className="pv-blame-pop__request" data-blame-request={origin?.phase === "done" ? (request ? request.number : "none") : "asking"}>
              {origin?.phase !== "done" ? (
                <span className="pv-blame-pop__note">
                  <Spinner size="xs" /> Looking for the request that brought it…
                </span>
              ) : request ? (
                <button type="button" className="pv-blame-pop__req" data-request-open={request.number} title={request.url ?? ""} onClick={() => openBlameRequest(request)}>
                  <IconPullRequest size={12} />
                  <span className="pv-blame-pop__reqnum">{request.provider === "gitlab" ? `!${request.number}` : `#${request.number}`}</span>
                  <span className="pv-blame-pop__reqtitle">{request.title ?? (request.provider === "gitlab" ? "Merge request" : "Pull request")}</span>
                  {request.state && <span className="pv-blame-pop__note">{request.state}</span>}
                </button>
              ) : (
                <span className="pv-blame-pop__note" title={origin.note ?? origin.error ?? ""}>
                  {origin.error ? `Couldn't tell which request brought it: ${origin.error}` : "Committed straight to the branch: no request found"}
                </span>
              )}
            </div>
            <div className="pv-blame-pop__actions">
              <Button size="xs" variant="outline" data-action="blame-show-commit" onClick={() => showCommitInGit(pop.root, pop.sha)}>
                Show commit
              </Button>
              <Button size="xs" variant="ghost" data-action="blame-show-diff" onClick={() => showCommitDiff(pop.root, pop.sha)}>
                Show diff
              </Button>
              {commit && ai && (
                <Button size="xs" variant="ghost" data-action="blame-ask" onClick={() => (closeCommitPopover(), askAboutCommit(commit, pop.file, pop.line, request))}>
                  Ask {ai}
                </Button>
              )}
            </div>
          </>
        )}
      </div>
    </Popover>
  );
}

/** The Commit changes dialog of the popover's "Show diff" (once the commit's files are read). */
function BlameChanges({ root, sha }: { root: string; sha: string }) {
  const d = useBlame((s) => s.details[`${root}|${sha}`]);
  const failed = !!d && (!("commit" in d) || !d.commit);
  useEffect(() => {
    if (failed) closeCommitDiff();
  }, [failed]);
  if (!d || !("commit" in d) || !d.commit) return null;
  const c = d.commit;
  return (
    <CommitChangesModal
      sha={sha}
      base={d.against ?? `${sha}~1`}
      subject={c.subject}
      byline={`${c.author} · ${fullDate(c.authorDate)}`}
      files={d.files}
      total={d.filesTruncated}
      path={d.files[0]?.path}
      root={!c.parents.length}
      onClose={closeCommitDiff}
      returnFocus={() => document.querySelector<HTMLElement>(".cm-content")}
    />
  );
}

import { Button, Modal, Tooltip } from "@pervidere/design-system";
import type { GitCommitFile } from "@pervidere/schema";
import { type MouseEvent, useMemo, useRef, useState } from "react";
import { fileNodeOf } from "../../lib/changedElements.ts";
import { ROOT_REASON } from "../../lib/gitCompare.ts";
import { useGitLog } from "../../lib/gitLog.ts";
import { showCommitChanges } from "../../lib/gitLogActions.ts";
import { shortSha } from "../../lib/gitLogModel.ts";
import { isAway } from "../../lib/workspace.ts";
import { useExplorer } from "../../store.ts";
import { ChangesCode } from "../git/ChangesCode.tsx";
import { openMenu } from "../../lib/menuHost.ts";
import { CommitFiles } from "./CommitFiles.tsx";
import { commitChangesMenu, commitFileMenu, diffRowMenu } from "./gitLogMenus.tsx";

/*
 * The Commit changes dialog (round 2, Bart 2026-12-16: "remove the right side and instead … open
 * modal with these 2 columns"): the commit's files on the left (CommitFiles, tree / flat, A/M/D,
 * + / −) and the picked file's diff on the right (ChangesCode, against the parent the pane's list
 * is against), opened at the file clicked in the Commit pane. ↑ ↓ in the list go from file to file;
 * Esc closes and the focus goes back to the row it came from. Every place has a right-click menu,
 * rendered inside the dialog (menuHost's `dialogOf`); the dialog stops right-clicks at its edge.
 */

export function CommitChangesModal({
  sha,
  base,
  subject,
  byline,
  files,
  total,
  path,
  root,
  onClose,
  returnFocus,
}: {
  sha: string;
  /** What the diff is against: the first parent (or the one the pane's merge switch picked). */
  base: string;
  subject: string;
  /** "Alice Example · 4 January 2026, 10:00" under the title. */
  byline: string;
  files: GitCommitFile[];
  total?: number;
  /** The file to open at. */
  path?: string;
  root: boolean;
  onClose: () => void;
  returnFocus: () => HTMLElement | null;
}) {
  const [picked, setPicked] = useState(path);
  const dir = useGitLog((s) => s.dir);
  const snapshot = useExplorer((s) => s.snapshot);
  const file = picked ? files.find((f) => f.path === picked) : undefined;
  const elementOf = (p: string) => (snapshot && dir && snapshot.rootDir === dir && !isAway(snapshot) ? fileNodeOf(snapshot, p)?.id : undefined);
  const inAllChanges = () => {
    onClose();
    // after the dialog has gone (its focus return), the All changes dialog opens
    setTimeout(() => showCommitChanges(sha, picked), 0);
  };
  const actions = { path: picked, root, close: onClose, inAllChanges };
  const ownMenu = (e: MouseEvent | globalThis.MouseEvent) => openMenu(e, commitChangesMenu(sha, actions));
  const title = `${shortSha(sha)} ${subject || "(no subject)"}`;
  // the dialog opens with the focus on the files list (↑ ↓ at once), not its first button
  const filesBox = useRef<HTMLDivElement>(null);
  const listFocus = useMemo(() => ({ get current() { return filesBox.current?.querySelector<HTMLElement>(".pv-gitlog__flist") ?? null; } }), []);

  return (
    <Modal
      open
      onOpenChange={(o) => !o && onClose()}
      size="cover" resizeId="commit-changes"
      height="min(860px, calc(100dvh - 80px))"
      flush
      title={
        <span className="pv-gitlog-cm__title" data-commit-title={sha} title={subject}>
          <span className="pv-gitlog-cm__sha">{shortSha(sha)}</span> {subject || "(no subject)"}
        </span>
      }
      description={`${byline}${root ? " · the first commit" : ""}`}
      headerActions={
        <Tooltip content={ROOT_REASON} disabled={!root}>
          <span>
            <Button size="xs" variant="outline" disabled={root} data-action="cm-all-changes" onClick={inAllChanges}>
              Show in All changes
            </Button>
          </span>
        </Tooltip>
      }
      initialFocusEl={listFocus}
      finalFocusEl={returnFocus}
      onContextMenu={ownMenu}
    >
      <div className="pv-gitlog-cm" data-commit-changes={sha} aria-label={`Changes of ${title}`} onContextMenu={ownMenu}>
        <div ref={filesBox} className="pv-gitlog-cm__files">
          <CommitFiles sha={sha} files={files} total={total} picked={picked} onOpen={(p) => setPicked(p)} follow autoFocus />
        </div>
        <div
          className="pv-gitlog-cm__diff"
          data-diff={file?.path ?? ""}
          tabIndex={-1}
          data-menu=""
          onContextMenu={(e) => {
            const row = (e.target as HTMLElement).closest<HTMLElement>("tr[data-type]");
            if (row && file) return openMenu(e, diffRowMenu(row, file.path, e.target));
            if (file) return openMenu(e, commitFileMenu(file, { sha, showDiff: () => {}, elementId: elementOf(file.path) }));
            ownMenu(e);
          }}
        >
          {file && dir ? (
            <ChangesCode key={`${sha}:${base}:${file.path}`} rootDir={dir} sha={base} head={sha} files={[file]} focus={{ kind: "file", path: file.path }} onPickFile={() => {}} />
          ) : (
            <p className="pv-gitlog__empty">{files.length ? "Pick a file to see its diff." : "No files changed (an empty commit)."}</p>
          )}
        </div>
      </div>
    </Modal>
  );
}

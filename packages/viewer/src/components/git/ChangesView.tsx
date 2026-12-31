import { ActionIconButton, type MenuEntry, SegmentedControl, Spinner } from "@pervidere/design-system";
import { commitEntries, plural, revertWords } from "../menus/panelMenus.tsx";
import { copyText, groups, I, later } from "../menus/menuParts.ts";
import { InitRepoButton, NoRepoState } from "./NoRepoState.tsx";
import { IconAgent, IconChevronDown, IconChevronRight, IconCodeDiff, IconCommit, IconCopy, IconFile, IconOpen, IconPlay, IconPush, IconRescan, IconUndo, IconViewDiagram } from "@pervidere/design-system/icons";
import type { GitStatusFile, Snapshot } from "@pervidere/schema";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { revertFile, revertFiles } from "../../lib/api.ts";
import { type ChangedElement, type ChangedLines, changedDeclarations, fileNodeOf, loadFileLines } from "../../lib/changedElements.ts";
import { openCode, setTabDiff, useCodeEditor } from "../../lib/codeEditor.ts";
import { type Against, openDiff, refreshGitStatus, setAgainst, useGitStatus } from "../../lib/gitStatus.ts";
import { useExplorer, showCode } from "../../store.ts";
import { ExplorerSection } from "../explorer/ExplorerSection.tsx";
import { NodeIcon } from "../NodeIcon.tsx";
import { openAllChanges, openChangesOf } from "../../lib/compareDialog.ts";
import { openCommitDialog } from "../../lib/commitDialog.ts";
import { runChangedTests } from "../../lib/testsChanged.ts";
import { CompareSideView } from "./GitControls.tsx";
import { useAgent } from "../../lib/agent.ts";
import { elementMenu, showInSubmenu } from "../menus/elementMenu.tsx";
import { pathCopySubmenu, revealEntries } from "../menus/fileMenu.tsx";
import { historyEntries } from "../menus/historyMenu.tsx";
import { menuOn, openMenu, openMenuBelow } from "../../lib/menuHost.ts";
import { useInsideFiles } from "../../lib/insideFiles.ts";
import { CHANGE_GROUPS, fileExpandable, filesWithDeclarations, FILE_TONE as TONE } from "../../lib/changesList.ts";
import { FolderLabel } from "./FolderLabel.tsx";
import "./git.css";

/*
 * The Changes side view (an editor's Source Control) while nothing is compared: the project
 * folder's working tree against HEAD (or the base branch, from the merge-base), grouped as Changes
 * (tracked) and Untracked, each row with its letter. Under each file, the components, hooks and functions its changes touch.
 * A row opens the file in the Code view as a diff (editable, F7 / ⇧F7 between changes); Revert puts
 * one file back as committed (a backup commit first). Checkboxes pick files for Commit and
 * Revert, whose names say so; with none ticked both take every listed file (Revert: one backup commit). Below, Compare: a branch or
 * pull request. All changes opens every change in one read-only window (ChangesModal.tsx).
 */

type Change = "added" | "changed" | "removed";
const LETTER: Record<GitStatusFile["status"], string> = { modified: "M", added: "A", untracked: "U", deleted: "D", renamed: "R" };
const WORD: Record<GitStatusFile["status"], string> = { modified: "Modified", added: "Added", untracked: "New, not yet added to git", deleted: "Deleted", renamed: "Renamed" };
/** Files listed with their elements open at first (more: closed, opened by their chevron). */
const OPEN_UP_TO = 12;

const baseName = (p: string) => p.slice(p.lastIndexOf("/") + 1);
const dirName = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");

export function ChangesView() {
  const snapshot = useExplorer((s) => s.snapshot);
  const { status, loading, error, against, dir } = useGitStatus();
  const mine = !!snapshot && dir === snapshot.rootDir;
  const files = useMemo(() => (mine ? (status?.files ?? []) : []), [mine, status]);
  useEffect(() => void refreshGitStatus(), []);
  // the project is a folder of the repository: what changed elsewhere in it is only in All changes (IDE-207)
  const elsewhere = mine ? (status?.outside?.length ?? 0) : 0;
  const elsewhereNote = elsewhere > 0 && (
    <button type="button" className="pv-scm__note pv-scm__elsewhere" data-menu="" onClick={openAllChanges} title="Changed files of this repository that aren't in the open folder. Commit and Revert leave them alone.">
      {plural(elsewhere)} changed outside this folder: see All changes
    </button>
  );
  const ref = status?.compared?.ref;
  // a commit takes uncommitted changes: against the base branch the list also holds the branch's commits,
  // so the buttons show whenever the project is in git (the dialog reads the changes against HEAD itself)
  const canCommit = mine && !!status?.repo && (against === "base" || files.length > 0);
  // the files ticked for Commit and Revert (only ones still listed count)
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const chosen = useMemo(() => files.filter((f) => picked.has(f.path)), [files, picked]);
  // Commit takes the ticked files; none (or every one) ticked: the dialog's own start, all of them
  const only = chosen.length && chosen.length < files.length ? chosen.map((f) => f.path) : undefined;
  const commit = (push = false) => void openCommitDialog({ push, only });
  const commitWord = only ? `Commit ${only.length} ${only.length === 1 ? "file" : "files"}` : "Commit";
  const declaring = useMemo(() => (snapshot ? filesWithDeclarations(snapshot) : new Set<string>()), [snapshot]);
  const toggle = (path: string) => setPicked((p) => (p.has(path) ? new Set([...p].filter((x) => x !== path)) : new Set([...p, path])));
  // off the rows and buttons: what the panel offers
  const panelMenu = (): MenuEntry[] => [
    { type: "item", value: "all-changes", label: "Show all changes", icon: <IconViewDiagram size={I} />, disabled: !files.length && !elsewhere, onSelect: openAllChanges },
    { type: "item", value: "commit", label: `${commitWord}…`, icon: <IconCommit size={I} />, disabled: !canCommit, onSelect: later(() => commit()) },
    { type: "item", value: "commit-push", label: `${commitWord} and push…`, icon: <IconPush size={I} />, disabled: !canCommit, onSelect: later(() => commit(true)) },
    // F17: the changed files' linked tests in one run
    { type: "item", value: "run-changed", label: "Run tests for my changes", icon: <IconPlay size={I} />, disabled: !files.length, onSelect: () => void runChangedTests("run") },
    { type: "item", value: "refresh", label: "Refresh", icon: <IconRescan size={I} />, onSelect: () => void refreshGitStatus() },
  ];
  return (
    <div className="pv-xsections">
      <ExplorerSection id="changes" title="Changes" grow={3} bare>
        <div className="pv-scm" onContextMenu={menuOn(panelMenu, "Changes")}>
          <div className="pv-scm__against">
            <span className="pv-scm__against-label">Against</span>
            <SegmentedControl
              look="line"
              label="Compare the files with"
              value={against}
              onValueChange={(v) => v !== against && setAgainst(v as Against)}
              options={[
                { value: "head", label: <span className="pv-scm__ref">HEAD</span>, title: status?.compared?.unborn ? "No commit yet: every file is new (commit them to start the history)" : "The last commit: your uncommitted changes" },
                { value: "base", label: <span className="pv-scm__ref">{status?.repo?.defaultBranch ?? "base branch"}</span>, title: "The base branch from where yours started (as a pull request shows it): your branch's commits and uncommitted changes" },
              ]}
            />
            {loading && !status && <Spinner size="xs" />}
          </div>
          {!mine || (!status && !error) ? (
            <div className="pv-scm__note">{loading ? "Reading git…" : ""}</div>
          ) : !status?.repo && !error ? (
            <NoRepoState className="pv-scm__note" place="changes" refresh={() => void refreshGitStatus()}>
              <div>Not a git repository: there's nothing to compare the files with.</div>
              <InitRepoButton mt="2" />
            </NoRepoState>
          ) : error ? (
            <div className="pv-scm__note">{error}</div>
          ) : !files.length ? (
            <>
              <div className="pv-scm__note">{status?.compared?.unborn ? "No commit yet, and no files to commit." : `No changes ${elsewhere ? "in this folder " : ""}against ${ref === "HEAD" ? "the last commit" : ref}.`}</div>
              {elsewhereNote}
            </>
          ) : (
            <>
            <ChangeActions word={commitWord} commit={commit} canCommit={canCommit} />
            <RevertBar
              files={files}
              chosen={chosen}
              onAll={(all) => setPicked(all ? new Set(files.map((f) => f.path)) : new Set())}
              onDone={() => setPicked(new Set())}
            />
            <div className="pv-tree" role="tree" aria-label="Changed files">
              {CHANGE_GROUPS.map((g) => {
                const of = files.filter(g.of);
                if (!of.length) return null;
                return (
                  <div key={g.title} role="group" aria-label={g.title}>
                    <div
                      className="pv-scm__group"
                      onContextMenu={(e) =>
                        openMenu(e, [
                          { type: "item", value: "tick", label: `Tick these ${of.length}`, onSelect: () => setPicked((p) => new Set([...p, ...of.map((f) => f.path)])) },
                          { type: "item", value: "untick", label: "Untick these", onSelect: () => setPicked((p) => new Set([...p].filter((x) => !of.some((f) => f.path === x)))) },
                          { type: "separator" },
                          { type: "item", value: "copy", label: "Copy paths", icon: <IconCopy size={I} />, onSelect: () => copyText(of.map((f) => f.path).join("\n"), `${of.length} paths`) },
                        ], g.title)
                      }
                    >
                      {g.title} <span className="pv-scm__group-n">{of.length}</span>
                    </div>
                    {of.map((f) => (
                      <FileRow key={f.path} snapshot={snapshot!} file={f} sha={status!.compared!.sha} initiallyOpen={files.length <= OPEN_UP_TO} declares={declaring.has(f.path)} picked={picked.has(f.path)} onPick={() => toggle(f.path)} />
                    ))}
                  </div>
                );
              })}
            </div>
            {elsewhereNote}
            </>
          )}
        </div>
      </ExplorerSection>
      <ExplorerSection id="compare" title="Compare a branch or pull request" grow={2} defaultOpen={false}>
        <CompareSideView />
      </ExplorerSection>
    </div>
  );
}

/** Beside the panel's title: how many files changed. */
export function ChangesCount() {
  const rootDir = useExplorer((s) => s.snapshot?.rootDir);
  const n = useGitStatus((s) => (s.dir === rootDir ? (s.status?.files.length ?? 0) : 0));
  return n ? <span className="pv-scm__n" title={`${n} changed ${n === 1 ? "file" : "files"}`}>{n}</span> : null;
}

/**
 * The line of buttons over the changed files (contract LOOK-R20): Commit, with Commit and push under
 * its arrow, and All changes. Commit opens the Commit dialog (CommitDialog.tsx) with the ticked files,
 * or every change against HEAD. Right-click: all three.
 */
function ChangeActions({ word, commit, canCommit }: { word: string; commit: (push?: boolean) => void; canCommit: boolean }) {
  const menu = menuOn(() => [
    ...(canCommit ? [...commitEntries(word, commit), { type: "separator" as const }] : []),
    { type: "item", value: "all-changes", label: "Show all changes", icon: <IconViewDiagram size={I} />, onSelect: openAllChanges },
  ], "Commit");
  return (
    <div className="pv-scm__acts-row" onContextMenu={menu}>
      {canCommit && (
        <span className="pv-scm__commit pv-cut pv-cut--sm">
          <button type="button" className="pv-scm__commit-btn" data-action="scm-commit" data-menu="" title={word === "Commit" ? "Pick files, write a message and commit them" : "Commit the ticked files"} onClick={() => commit()}>
            {word === "Commit" && <IconCommit size={14} />} <span>{word}</span>
          </button>
          <button type="button" className="pv-scm__commit-more" data-action="scm-commit-more" data-menu="" aria-haspopup="menu" aria-label="More ways to commit" title="Commit, or commit and push" onClick={(e) => openMenuBelow(e.currentTarget.parentElement!, commitEntries(word, commit))}>
            <IconChevronDown size={13} />
          </button>
        </span>
      )}
      <button type="button" className="pv-scm__showall pv-cut pv-cut--sm" title="Every change in one read-only window: the changed files, and the Diagram, Render tree and Call tree of what they touch" onClick={openAllChanges}>
        <IconViewDiagram size={14} /> <span>All changes</span>
      </button>
    </div>
  );
}

/** Reverts files, each back as committed, with one backup commit; unsaved editor buffers hold it back. */
async function revertSome(rootDir: string, files: GitStatusFile[]): Promise<boolean> {
  const dirty = files.filter((f) => useCodeEditor.getState().dirty[f.path]);
  if (dirty.length) {
    useExplorer.getState().notify(`${dirty.length === 1 ? baseName(dirty[0]!.path) : `${dirty.length} files`} ${dirty.length === 1 ? "has" : "have"} unsaved changes in the editor: save or close ${dirty.length === 1 ? "it" : "them"} first`, "warning");
    return false;
  }
  try {
    const r = files.length === 1 ? await revertFile(rootDir, files[0]!.path, files[0]!.status === "renamed" ? files[0]!.from : undefined) : await revertFiles(rootDir, files.map((f) => ({ file: f.path, ...(f.status === "renamed" && f.from ? { from: f.from } : {}) })));
    const what = files.length === 1 ? baseName(files[0]!.path) : `${files.length} files`;
    useExplorer.getState().notify(`${what} reverted${r.backup ? ` (backup commit ${r.backup.slice(0, 7)})` : ""}`, "done");
    useCodeEditor.setState((s) => ({ written: s.written + 1 }));
    return true;
  } catch (e) {
    useExplorer.getState().notify((e as Error).message, "failed");
    return false;
  } finally {
    void refreshGitStatus();
  }
}

/** A click that asks to be clicked again within 3 s (Revert's confirm), and is busy while it runs. */
function useConfirm(run: () => Promise<unknown>) {
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const click = async () => {
    clearTimeout(timer.current);
    if (!confirm) {
      setConfirm(true);
      timer.current = setTimeout(() => setConfirm(false), 3000);
      return;
    }
    setConfirm(false);
    setBusy(true);
    try {
      await run();
    } finally {
      setBusy(false);
    }
  };
  const cancel = useCallback(() => (clearTimeout(timer.current), setConfirm(false)), []);
  return { confirm, busy, click, cancel };
}

/**
 * The row over the list: tick all (or none), how many, and one Revert that says what it puts back:
 * the ticked files, or all of them with none ticked. It asks once more before it runs; one backup
 * commit keeps what it undoes.
 */
function RevertBar({ files, chosen, onAll, onDone }: { files: GitStatusFile[]; chosen: GitStatusFile[]; onAll: (all: boolean) => void; onDone: () => void }) {
  const rootDir = useExplorer((s) => s.snapshot?.rootDir);
  const { some, title, label } = revertWords(chosen.length, files.length);
  const { confirm, busy, click, cancel } = useConfirm(async () => rootDir && (await revertSome(rootDir, some ? chosen : files)) && onDone());
  const box = useRef<HTMLInputElement>(null);
  const state = chosen.length === 0 ? "none" : chosen.length === files.length ? "all" : "some";
  useEffect(() => {
    if (box.current) box.current.indeterminate = state === "some";
  }, [state]);
  // other files ticked while it asks: it would revert something else than it asked about
  const asked = (some ? chosen : files).map((f) => f.path).join("\n");
  useEffect(() => cancel, [asked, cancel]);
  return (
    <div className="pv-scm__bar">
      <label className="pv-scm__pick-all" title={state === "all" ? "Untick all" : "Tick every file"}>
        <input ref={box} type="checkbox" className="pv-scm__check" checked={state === "all"} onChange={() => onAll(state !== "all")} aria-label="Select all changed files" />
        <span>{chosen.length ? `${chosen.length} of ${plural(files.length)}` : plural(files.length)}</span>
      </label>
      {busy && <Spinner size="xs" />}
      <button type="button" className="pv-scm__bar-btn pv-cut pv-cut--sm" data-action="scm-revert" data-confirm={confirm || undefined} disabled={busy} title={title} onClick={() => void click()}>
        <IconUndo size={13} /> {confirm ? `${label}?` : label}
      </button>
    </div>
  );
}

/** One changed file: its tick box and row (open as a diff, open the file, revert), then the elements its changes touch. */
function FileRow({ snapshot, file: f, sha, initiallyOpen, declares, picked, onPick }: { snapshot: Snapshot; file: GitStatusFile; sha: string; initiallyOpen: boolean; declares: boolean; picked: boolean; onPick: () => void }) {
  const [open, setOpen] = useState(initiallyOpen && f.status !== "deleted" && declares);
  const elements = useChangedElements(snapshot, f, sha, open);
  const gone = f.status === "deleted";
  const inside = useInsideFiles(snapshot.rootDir);
  // json, styles, a spec with no changed declaration: nothing to open (AC4)
  const expandable = fileExpandable({ inside, gone, declares, elements });
  const first = elements?.[0]?.line;
  const { confirm, busy, click: revert } = useConfirm(() => revertSome(snapshot.rootDir, [f]));
  return (
    <>
      <div
        className="pv-scm__row-wrap"
        data-picked={picked || undefined}
        onContextMenu={(e) => {
          if ((e.target as HTMLElement).closest("input")) return;
          openMenu(e, () => fileRowMenu(snapshot, f, { open, setOpen, expandable, first, picked, onPick, revert: () => void revert(), confirm }), baseName(f.path));
        }}
      >
        <input type="checkbox" className="pv-scm__check pv-scm__row-check" checked={picked} onChange={onPick} aria-label={`Select ${baseName(f.path)}`} />
        <button
          type="button"
          role="treeitem"
          aria-expanded={expandable ? open : undefined}
          className="pv-tree__row pv-scm__row"
          data-gone={gone || undefined}
          title={`${f.path} · ${WORD[f.status]}${f.from ? ` from ${f.from}` : ""}${gone ? " · open what was in it; Revert brings it back" : " · open the diff"}`}
          onClick={() => (gone ? openChangesOf(f.path) : openDiff(f.path))}
          onKeyDown={(e) => {
            if (e.key === "ArrowRight" && !open && expandable) setOpen(true);
            else if (e.key === "ArrowLeft" && open) setOpen(false);
          }}
        >
          <span
            aria-hidden
            className="pv-tree__chev"
            onClick={(e) => {
              if (!expandable) return;
              e.stopPropagation();
              setOpen(!open);
            }}
          >
            {!expandable ? null : open ? <IconChevronDown size={11} /> : <IconChevronRight size={11} />}
          </span>
          <span className="pv-tree__icon">
            <IconFile size={14} />
          </span>
          <span className="pv-tree__name" data-change={TONE[f.status]}>
            {baseName(f.path)}
          </span>
          {/* the name is never cut; the folder takes what's left, cut in the middle (AC2; the tooltip has it all) */}
          <span className="pv-scm__dir">{f.from && f.status === "renamed" ? <FolderLabel dir={`← ${f.from}`} /> : dirName(f.path) && <FolderLabel dir={dirName(f.path)} />}</span>
          <span className="pv-scm__counts">
            {f.additions > 0 && <span className="pv-scm__add">+{f.additions}</span>}
            {f.deletions > 0 && <span className="pv-scm__del">−{f.deletions}</span>}
          </span>
          <span className="pv-tree__change pv-scm__letter" data-change={TONE[f.status]} title={WORD[f.status]}>
            {LETTER[f.status]}
          </span>
        </button>
        <span className="pv-scm__acts">
          {busy ? (
            <Spinner size="xs" />
          ) : (
            <>
              {!gone && (
                <ActionIconButton
                  label="Open the file (no diff)"
                  icon={<IconOpen />}
                  size="2xs"
                  onClick={() => {
                    showCode();
                    setTabDiff(f.path, false);
                    openCode({ file: f.path, line: first ?? 1 });
                  }}
                />
              )}
              <button type="button" className="pv-scm__revert" data-confirm={confirm || undefined} title={confirm ? "Click again to revert (a backup commit is kept)" : f.status === "untracked" || f.status === "added" ? "Revert: delete this new file (a backup commit is kept)" : "Revert: back as committed (a backup commit is kept)"} aria-label={confirm ? `Confirm revert ${baseName(f.path)}` : `Revert ${baseName(f.path)}`} onClick={() => void revert()}>
                {confirm ? "Revert?" : <IconUndo size={13} />}
              </button>
            </>
          )}
        </span>
      </div>
      {open && expandable &&
        expandable &&
        (elements === undefined ? (
          <div className="pv-scm__el-note">…</div>
        ) : (
          elements.map((e) => (
            <button key={e.node.id} type="button" role="treeitem" className="pv-tree__row pv-scm__el" title={`${e.node.name} · ${e.change === "added" ? "added" : "changed"} · line ${e.line}`} onClick={() => openDiff(f.path, e.line)} onContextMenu={(ev) => openMenu(ev, () => elementMenu(e.node.id, { own: [{ type: "item", value: "diff-here", label: "Open diff here", icon: <IconCodeDiff size={I} />, onSelect: () => openDiff(f.path, e.line) }] }), e.node.name)}>
              <span className="pv-tree__icon" data-kind={e.node.kind}>
                <NodeIcon node={e.node} size={13} />
              </span>
              <span className="pv-tree__name">{e.node.name}</span>
              <span className="pv-tree__change" data-change={e.change}>
                {e.change === "added" ? "+" : "~"}
              </span>
            </button>
          ))
        ))}
    </>
  );
}

/**
 * The declarations a file's changes touch, from its text then (HEAD or the merge-base) and now:
 * `added` when all of it is new, else `changed`. Read only while the row is open. Declarations come
 * from the project as last read (it follows saved files), so lines match the file on disk.
 */
function useChangedElements(snapshot: Snapshot, f: GitStatusFile, sha: string, open: boolean): ChangedElement[] | undefined {
  const key = `${snapshot.rootDir}|${sha}|${f.path}|${f.status}|${f.additions}/${f.deletions}`;
  const [lines, setLines] = useState<{ key: string; lines: ChangedLines }>();
  useEffect(() => {
    if (!open || f.status === "deleted") return;
    let live = true;
    loadFileLines(snapshot.rootDir, sha, f)
      .then((l) => live && setLines({ key, lines: l }))
      .catch(() => live && setLines({ key, lines: { added: new Set(), touched: new Set() } }));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` names everything read
  }, [open, key]);
  return useMemo(() => (!lines || lines.key !== key ? undefined : changedDeclarations(snapshot, f.path, lines.lines)), [lines, key, snapshot, f.path]);
}

/** A changed file's right-click menu (SCM view): open, fold, Show in / Copy / Reveal, Claude, tick, revert. */
function fileRowMenu(
  snapshot: Snapshot,
  f: GitStatusFile,
  o: { open: boolean; setOpen: (v: boolean) => void; expandable: boolean; first?: number; picked: boolean; onPick: () => void; revert: () => void; confirm: boolean },
): MenuEntry[] {
  const gone = f.status === "deleted";
  const node = fileNodeOf(snapshot, f.path);
  const openFile = () => {
    showCode();
    setTabDiff(f.path, false);
    openCode({ file: f.path, line: o.first ?? 1 });
  };
  const showIn = node ? showInSubmenu(node.id) : undefined;
  return groups(
    gone
      ? [{ type: "item", value: "diff", label: "Open diff", icon: <IconCodeDiff size={I} />, onSelect: later(() => openChangesOf(f.path)) }]
      : [
          { type: "item", value: "diff", label: "Open diff", icon: <IconCodeDiff size={I} />, onSelect: () => openDiff(f.path) },
          { type: "item", value: "file", label: "Open file", icon: <IconOpen size={I} />, onSelect: openFile },
          ...(o.expandable ? [{ type: "item" as const, value: "fold", label: o.open ? "Hide changed elements" : "Show changed elements", onSelect: () => o.setOpen(!o.open) }] : []),
        ],
    [{ type: "item", value: "all-changes", label: "Show in All changes", icon: <IconViewDiagram size={I} />, onSelect: openAllChanges }, ...historyEntries(f.path), ...(showIn ? [showIn] : [])],
    [pathCopySubmenu(f.path), ...(gone ? [] : revealEntries(f.path))],
    node && !gone ? [{ type: "item", value: "ask", label: "Ask Claude about this change", icon: <IconAgent size={I} />, onSelect: () => useAgent.getState().attach([node.id]) }] : [],
    [{ type: "item", value: "tick", label: o.picked ? "Untick" : "Tick", onSelect: o.onPick }, { type: "item", value: "commit-file", label: "Commit this file…", icon: <IconCommit size={I} />, onSelect: later(() => void openCommitDialog({ only: [f.path] })) }],
    [{ type: "item", value: "revert", label: o.confirm ? "Revert (confirm on the row)" : "Revert…", icon: <IconUndo size={I} />, onSelect: o.revert }],
  );
}

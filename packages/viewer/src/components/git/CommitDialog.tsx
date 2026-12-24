import { useEngine } from "../../lib/agent.ts";
import { nameOf } from "../../lib/assistants.ts";
import { Button, Modal, Spinner, Textarea } from "@pervidere/design-system";
import { IconAgent, IconCommit, IconFile, IconFiles, IconPush } from "@pervidere/design-system/icons";
import type { GitStatusFile } from "@pervidere/schema";
import { type KeyboardEvent as ReactKeyboardEvent, type MouseEvent, useEffect, useMemo, useRef } from "react";
import { filesByFolder } from "../../lib/allChanges.ts";
import { openCode, setTabDiff } from "../../lib/codeEditor.ts";
import { openAllChanges } from "../../lib/compareDialog.ts";
import {
  blocker,
  closeCommitDialog,
  generateMessage,
  phaseText,
  pickFile,
  refreshCommitDialog,
  setHooks,
  setMessage,
  submitCommit,
  tickAll,
  tickedFiles,
  toggleFile,
  unsavedOf,
  useCommitDialog,
} from "../../lib/commitDialog.ts";
import { keyHint } from "../../lib/keymap.ts";
import { useExplorer, showCode } from "../../store.ts";
import { diffRowMenu } from "../gitlog/gitLogMenus.tsx";
import { openMenu } from "../../lib/menuHost.ts";
import { ChangesCode } from "./ChangesCode.tsx";
import { CommitContractsLine } from "./CommitContracts.tsx";
import { type CommitMenuActions, commitFileMenu, commitFolderMenu, commitWindowMenu } from "./commitMenus.tsx";
import "./git.css";

/*
 * Commit / Commit and push (the Changes panel's buttons, Bart 2026-12-18): the changed files as the All
 * changes window lists them (by folder, A / M / D, + / −; no "All files"), each with a tick box, and
 * the picked file's diff beside them. Under the list: the message (typed, or "Write with Claude"),
 * Run git hooks, and the two buttons with one short status line while it runs. Done → the dialog
 * closes and a notice says what went in (lib/commitDialog.ts). Every place has a right-click menu
 * inside the dialog (commitMenus.tsx); text fields keep the browser's.
 */

const LETTER: Record<GitStatusFile["status"], string> = { modified: "M", added: "A", untracked: "A", deleted: "D", renamed: "R" };
const TONE: Record<GitStatusFile["status"], "added" | "changed" | "removed"> = { modified: "changed", added: "added", untracked: "added", deleted: "removed", renamed: "changed" };
const WORD: Record<GitStatusFile["status"], string> = { modified: "modified", added: "added", untracked: "new (untracked)", deleted: "deleted", renamed: "renamed" };
const baseName = (p: string) => p.slice(p.lastIndexOf("/") + 1);

export function CommitDialog() {
  const open = useCommitDialog((s) => s.open);
  const n = useCommitDialog((s) => s.n);
  if (!open) return null;
  return <CommitWindow key={n} />;
}

function CommitWindow() {
  const engine = useEngine();
  const s = useCommitDialog();
  const rootDir = useExplorer((x) => x.snapshot?.rootDir);
  const ticked = useMemo(() => tickedFiles(s.files, s.unticked), [s.files, s.unticked]);
  const busy = s.phase !== "idle";
  const dirty = unsavedOf(ticked);
  const why = blocker({ ticked: ticked.length, message: s.message, phase: s.phase, dirty });
  const status = busy ? phaseText(s.phase, { count: ticked.length, branch: s.branch }) : undefined;
  const pushAgain = !!s.committed;
  const message = useRef<HTMLTextAreaElement>(null);
  const actions: CommitMenuActions = {
    ticked: ticked.length,
    total: s.files.length,
    busy,
    hooks: s.hooks,
    commit: () => void submitCommit(false),
    commitPush: () => void submitCommit(true),
    generate: () => void generateMessage(),
    tickAll,
    setHooks,
    refresh: () => void refreshCommitDialog(),
    allChanges: () => {
      closeCommitDialog();
      setTimeout(openAllChanges, 0);
    },
    close: closeCommitDialog,
  };
  const ownMenu = (e: MouseEvent | globalThis.MouseEvent) => openMenu(e, commitWindowMenu(actions), "Commit");
  // ⌘↵ commits, ⇧⌘↵ commits and pushes (anywhere in the dialog, the message box too)
  const onKeyDown = (e: ReactKeyboardEvent) => {
    if (e.key !== "Enter" || !(e.metaKey || e.ctrlKey)) return;
    e.preventDefault();
    e.stopPropagation();
    void submitCommit(e.shiftKey || (pushAgain && s.push));
  };
  // the message box has the focus when the files are known (the list when there's a message already)
  useEffect(() => {
    if (s.phase === "idle" && s.files.length && !s.message) message.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the list first arrives
  }, [s.files.length > 0]);
  const primary = s.push;
  const commitLabel = pushAgain ? "Close" : ticked.length && ticked.length !== s.files.length ? `Commit ${ticked.length === 1 ? "1 file" : `${ticked.length} files`}` : "Commit";

  return (
    <Modal
      open
      onOpenChange={(o) => !o && closeCommitDialog()}
      size="cover"
      height="min(820px, calc(100dvh - 80px))"
      flush
      compactHeader
      title={
        <span className="pv-commit__title">
          <IconCommit size={15} /> Commit{s.branch ? <> to <span className="pv-commit__branch">{s.branch}</span></> : null}
        </span>
      }
      description={s.files.length ? `${ticked.length} of ${s.files.length} changed files ticked · ${s.first ? "the first commit" : "against HEAD"}` : undefined}
      onContextMenu={ownMenu}
    >
      <div className="pv-commit" data-commit-dialog="" onKeyDown={onKeyDown} onContextMenu={ownMenu}>
        <div className="pv-commit__side">
          <FileList files={s.files} unticked={s.unticked} picked={s.picked} loading={s.phase === "loading"} busy={busy} rootDir={rootDir} />
          <div className="pv-commit__form" onContextMenu={ownMenu}>
            <div className="pv-commit__msg-head">
              <label htmlFor="pv-commit-message" className="pv-commit__label">
                Commit message
              </label>
              {engine && <Button size="2xs" variant="ghost" data-action="commit-generate" disabled={busy || !ticked.length} onClick={() => void generateMessage()} title={`${nameOf(engine)} reads the ticked files' changes and writes the message (it replaces what's typed)`}>
                {s.phase === "generating" ? <Spinner size="xs" /> : <IconAgent size={13} />} Write with {nameOf(engine)}
              </Button>}
            </div>
            <Textarea
              ref={message}
              id="pv-commit-message"
              data-commit-message=""
              className="pv-commit__message"
              value={s.message}
              placeholder={"Summary of the change\n\nWhat changed and why (optional)"}
              rows={6}
              disabled={s.phase === "generating" || s.phase === "committing"}
              onChange={(e) => setMessage(e.target.value)}
            />
            <label className="pv-commit__hooks" title="Run the repository's pre-commit, commit-msg and pre-push hooks (husky, lint-staged…)">
              <input type="checkbox" className="pv-scm__check" checked={s.hooks} onChange={(e) => setHooks(e.target.checked)} /> Run git hooks
            </label>
            <CommitContractsLine />
            <div className="pv-commit__foot">
              <div className="pv-commit__status" role="status" aria-live="polite" data-commit-status={s.phase}>
                {busy ? (
                  <>
                    <Spinner size="xs" /> {status}
                  </>
                ) : s.error ? (
                  <span className="pv-commit__error" data-commit-error="">
                    {s.error}
                  </span>
                ) : why && s.files.length ? (
                  <span className="pv-commit__hint">{why}</span>
                ) : null}
              </div>
              <div className="pv-commit__buttons">
                <Button
                  size="sm"
                  variant={primary ? "outline" : "solid"}
                  colorPalette={primary ? undefined : "accent"}
                  data-action="commit"
                  disabled={busy || (!pushAgain && !!why)}
                  title={pushAgain ? "Close: the commit is in, not pushed" : `Commit the ticked files (${keyHint("commit")})`}
                  onClick={() => (pushAgain ? closeCommitDialog() : void submitCommit(false))}
                >
                  {!pushAgain && <IconCommit size={14} />} {commitLabel}
                </Button>
                <Button
                  size="sm"
                  variant={primary ? "solid" : "outline"}
                  colorPalette={primary ? "accent" : undefined}
                  data-action="commit-push"
                  disabled={busy || (!pushAgain && !!why)}
                  title={pushAgain ? "Push the commit again" : `Commit, then push the branch (${keyHint("commitPush")})`}
                  onClick={() => void submitCommit(true)}
                >
                  <IconPush size={14} /> {pushAgain ? "Push again" : "Commit and push"}
                </Button>
              </div>
            </div>
          </div>
        </div>
        <div
          className="pv-commit__diff"
          data-diff={s.picked ?? ""}
          onContextMenu={(e) => {
            const row = (e.target as HTMLElement).closest<HTMLElement>("tr[data-a], tr[data-b], tr[data-type]");
            const section = (e.target as HTMLElement).closest<HTMLElement>("section[data-path]");
            const path = section?.dataset.path ?? s.picked;
            const f = path ? s.files.find((x) => x.path === path) : undefined;
            if (row && path) return openMenu(e, diffRowMenu(row, path, e.target));
            if (f) return openMenu(e, fileMenuFor(f, s.unticked, rootDir), baseName(f.path));
            ownMenu(e);
          }}
        >
          {rootDir && s.base && s.files.length ? (
            <ChangesCode key={s.base} rootDir={rootDir} sha={s.base} head="worktree" files={s.files} focus={s.picked ? { kind: "file", path: s.picked } : { kind: "all" }} onPickFile={pickFile} />
          ) : (
            <p className="pv-commit__empty">{s.phase === "loading" ? "Reading the changes…" : s.error && !s.files.length ? "" : "Nothing to commit: the working tree matches the last commit."}</p>
          )}
        </div>
      </div>
    </Modal>
  );
}

function fileMenuFor(f: GitStatusFile, unticked: ReadonlySet<string>, rootDir: string | undefined) {
  return commitFileMenu(f, {
    ticked: !unticked.has(f.path),
    showDiff: () => pickFile(f.path),
    toggle: () => toggleFile(f.path),
    only: () => {
      tickAll(false);
      tickAll(true, [f.path]);
    },
    openInCode: rootDir
      ? () => {
          closeCommitDialog();
          showCode();
          setTabDiff(f.path, true);
          openCode({ file: f.path, line: 1 });
        }
      : undefined,
  });
}

/** The changed files by folder, each with its tick box (as All changes lists them, without All files). */
function FileList({ files, unticked, picked, loading, busy, rootDir }: { files: GitStatusFile[]; unticked: ReadonlySet<string>; picked?: string; loading: boolean; busy: boolean; rootDir?: string }) {
  const folders = useMemo(() => filesByFolder(files), [files]);
  const list = useRef<HTMLDivElement>(null);
  const all = useRef<HTMLInputElement>(null);
  const count = files.length - files.filter((f) => unticked.has(f.path)).length;
  const state = count === 0 ? "none" : count === files.length ? "all" : "some";
  useEffect(() => {
    if (all.current) all.current.indeterminate = state === "some";
  }, [state]);
  const totals = files.reduce((t, f) => (unticked.has(f.path) ? t : { add: t.add + f.additions, del: t.del + f.deletions }), { add: 0, del: 0 });
  // ↑ / ↓ from row to row (each shows its diff), Space ticks the row
  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const rows = [...(list.current?.querySelectorAll<HTMLButtonElement>("button[role=treeitem]") ?? [])];
    const at = rows.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === " " && at >= 0) {
      e.preventDefault();
      const p = rows[at]!.dataset.commitFile;
      if (p) toggleFile(p);
      return;
    }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const next = rows[at < 0 ? 0 : Math.min(rows.length - 1, Math.max(0, at + (e.key === "ArrowDown" ? 1 : -1)))];
    if (!next) return;
    e.preventDefault();
    next.focus();
    next.click();
  };
  if (loading && !files.length)
    return (
      <div className="pv-commit__files pv-commit__loading">
        <Spinner size="xs" /> Reading the changes…
      </div>
    );
  return (
    <div className="pv-commit__files">
      <div className="pv-commit__bar" onContextMenu={(e) => openMenu(e, commitFolderMenu("", files.map((f) => f.path), { tickAll }), "Changed files")}>
        <label className="pv-commit__all" title={state === "all" ? "Untick all" : "Tick every file"}>
          <input ref={all} type="checkbox" className="pv-scm__check" checked={state === "all"} disabled={busy || !files.length} onChange={() => tickAll(state !== "all")} aria-label="Tick every changed file" data-menu="" />
          <IconFiles size={14} />
          <span className="pv-commit__all-label">Changes</span>
        </label>
        <span className="pv-scm__counts">
          <span className="pv-allch__dim">
            {count}/{files.length}
          </span>
          {totals.add > 0 && <span className="pv-scm__add">+{totals.add}</span>}
          {totals.del > 0 && <span className="pv-scm__del">−{totals.del}</span>}
        </span>
      </div>
      <div className="pv-tree pv-allch__tree pv-commit__tree" role="tree" aria-label="Changed files to commit" ref={list} onKeyDown={onKeyDown}>
        {folders.map(([dir, of]) => (
          <div key={dir} role="group" aria-label={dir || "project root"}>
            <div className="pv-scm__group pv-allch__folder" title={dir || "The project's root folder"} onContextMenu={(e) => openMenu(e, commitFolderMenu(dir, of.map((f) => f.path), { tickAll }), dir || "/")}>
              <span className="pv-allch__folder-tail">{dir || "/"}</span>
            </div>
            {of.map((f) => {
              const on = picked === f.path;
              const isTicked = !unticked.has(f.path);
              return (
                <div key={f.path} className="pv-commit__row" data-ticked={isTicked || undefined} onContextMenu={(e) => openMenu(e, fileMenuFor(f, unticked, rootDir), baseName(f.path))}>
                  <input type="checkbox" className="pv-scm__check" checked={isTicked} disabled={busy} onChange={() => toggleFile(f.path)} aria-label={`Commit ${baseName(f.path)}`} />
                  <button
                    type="button"
                    role="treeitem"
                    aria-selected={on}
                    data-on={on || undefined}
                    data-menu=""
                    data-commit-file={f.path}
                    data-gone={f.status === "deleted" || undefined}
                    className="pv-tree__row pv-allch__row"
                    title={`${f.path}${f.from ? ` (from ${f.from})` : ""} · ${WORD[f.status]} · Space ticks it`}
                    onClick={() => pickFile(f.path)}
                  >
                    <span className="pv-tree__icon">
                      <IconFile size={14} />
                    </span>
                    <span className="pv-tree__name" data-change={TONE[f.status]}>
                      {baseName(f.path)}
                    </span>
                    <span className="pv-scm__counts">
                      {f.additions > 0 && <span className="pv-scm__add">+{f.additions}</span>}
                      {f.deletions > 0 && <span className="pv-scm__del">−{f.deletions}</span>}
                    </span>
                    <span className="pv-tree__change pv-scm__letter" data-change={TONE[f.status]}>
                      {LETTER[f.status]}
                    </span>
                  </button>
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}

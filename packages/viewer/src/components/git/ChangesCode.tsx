import { Spinner } from "@rae/design-system";
import { IconFile } from "@rae/design-system/icons";
import type { GitStatusFile, GraphNode } from "@rae/schema";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import type { ChangesScope } from "../../lib/allChanges.ts";
import { fetchSource } from "../../lib/api.ts";
import { type DiffLine, diffLines, foldUnchanged } from "../../lib/lineDiff.ts";
import { type NodeDiff, useColoured } from "../../lib/nodeDiff.ts";
import { plural } from "../../lib/text.ts";
import { InlineRow } from "../DiffCode.tsx";
import "../nodeDiff.css";

/*
 * Show all changes → Code: the changed files' diffs, read only, each file in its own rounded box
 * (header: name, folder, + / −, status), unchanged lines folded. Always every file: a pick scrolls to
 * its file, an element's lines (unfolded, marked, its own + / − in the header) or a removed
 * declaration's deleted lines. The file at the top of the scroll is reported (`onVisible`) so the
 * list can mark it. A file's header picks that file in the dialog (it never leaves it). The texts
 * are read from git (then) and the disk (now), read only.
 */

const LETTER: Record<GitStatusFile["status"], string> = { modified: "M", added: "A", untracked: "A", deleted: "D", renamed: "R" };
const TONE: Record<GitStatusFile["status"], "added" | "changed" | "removed"> = { modified: "changed", added: "added", untracked: "added", deleted: "removed", renamed: "changed" };
const baseName = (p: string) => p.slice(p.lastIndexOf("/") + 1);
const dirName = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
/** A text's lines: a final newline ends the last line, it doesn't start an empty one. */
const split = (t: string) => {
  const lines = t.replace(/\r/g, "").split("\n");
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  return lines;
};

/** A file's diff, then (HEAD or the merge-base) against now. */
async function loadFileDiff(rootDir: string, sha: string, f: GitStatusFile): Promise<NodeDiff> {
  const isNew = f.status === "added" || f.status === "untracked";
  const [before, after] = await Promise.all([
    isNew ? Promise.resolve(undefined) : fetchSource(rootDir, sha, f.from ?? f.path).then((r) => (r.missing ? undefined : r.text)),
    f.status === "deleted" ? Promise.resolve(undefined) : fetchSource(rootDir, "worktree", f.path).then((r) => (r.missing ? undefined : r.text)),
  ]);
  const lines = diffLines(before === undefined ? [] : split(before), after === undefined ? [] : split(after));
  return { lines, before, after, added: lines.filter((l) => l.type === "add").length, removed: lines.filter((l) => l.type === "del").length };
}

/** Only an element's lines (now `from`–`to`), with what was removed inside or right after them. */
function linesWithin(lines: DiffLine[], from: number, to: number): DiffLine[] {
  const out: DiffLine[] = [];
  let lastB = 0;
  for (const l of lines) {
    if (l.type === "del") {
      if (lastB >= from - 1 && lastB <= to) out.push(l);
    } else {
      lastB = l.b;
      if (l.b >= from && l.b <= to) out.push(l);
    }
  }
  return out;
}

export function ChangesCode({
  rootDir,
  sha,
  files,
  focus,
  element,
  onPickFile,
  onVisible,
}: {
  rootDir: string;
  sha: string;
  files: GitStatusFile[];
  focus: ChangesScope;
  element?: GraphNode;
  onPickFile: (path: string) => void;
  onVisible?: (path: string | undefined) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  // the file at the top of the scroll
  useEffect(() => {
    const el = box.current;
    if (!el || !onVisible) return;
    let raf = 0;
    const measure = () => {
      raf = 0;
      const top = el.getBoundingClientRect().top + 8;
      const at = [...el.querySelectorAll<HTMLElement>("[data-path]")].find((s) => s.getBoundingClientRect().bottom > top);
      onVisible(at?.dataset.path);
    };
    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(measure);
    };
    measure();
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      el.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(raf);
      onVisible(undefined);
    };
  }, [onVisible, files]);
  const focusPath = focus.kind === "all" ? undefined : focus.path;
  return (
    <div className="rae-allch__scroll rae-allch__code" aria-label="Code of the changes" ref={box}>
      {files.map((f) => (
        <FileDiff
          key={`${f.path}|${f.status}|${f.additions}/${f.deletions}`}
          rootDir={rootDir}
          sha={sha}
          file={f}
          focused={focusPath === f.path}
          element={element?.filePath === f.path ? element : undefined}
          goneLine={focus.kind === "gone" && focus.path === f.path ? focus.line : undefined}
          onPick={() => onPickFile(f.path)}
        />
      ))}
    </div>
  );
}

/** The rows a pick marks: an element's lines (now) with what was removed inside them, or the deleted run starting at a removed declaration's old line. */
function markedRows(lines: DiffLine[], element?: GraphNode, goneLine?: number): Set<number> {
  const out = new Set<number>();
  if (element?.loc && element.endLine) {
    const within = new Set(linesWithin(lines, element.loc.line, element.endLine));
    lines.forEach((l, i) => within.has(l) && out.add(i));
  } else if (goneLine !== undefined) {
    const start = lines.findIndex((l) => l.type === "del" && l.a === goneLine);
    for (let i = start; start >= 0 && i < lines.length && lines[i]!.type === "del"; i++) out.add(i);
  }
  return out;
}

function FileDiff({ rootDir, sha, file: f, focused, element, goneLine, onPick }: { rootDir: string; sha: string; file: GitStatusFile; focused: boolean; element?: GraphNode; goneLine?: number; onPick: () => void }) {
  const [state, setState] = useState<{ diff?: NodeDiff; error?: string }>();
  const [showAll, setShowAll] = useState(false);
  useEffect(() => {
    let live = true;
    loadFileDiff(rootDir, sha, f)
      .then((diff) => live && setState({ diff }))
      .catch((e: Error) => live && setState({ error: e.message }));
    return () => {
      live = false;
    };
  }, [rootDir, sha, f]);
  const coloured = useColoured(state?.diff);
  const lines = useMemo(() => state?.diff?.lines ?? [], [state]);
  const marked = useMemo(() => markedRows(lines, element, goneLine), [lines, element, goneLine]);
  // an element's lines stay unfolded (with the usual context around them)
  const parts = useMemo(() => {
    const rows = lines.map((line, i) => ({ line, mark: marked.has(i) }));
    return showAll ? [{ type: "rows" as const, rows }] : foldUnchanged(rows, (r) => r.line.type !== "same" || r.mark);
  }, [lines, marked, showAll]);
  const own = useMemo(() => {
    if (!element) return undefined;
    let add = 0;
    let del = 0;
    marked.forEach((i) => (lines[i]!.type === "add" ? add++ : lines[i]!.type === "del" && del++));
    return { add, del };
  }, [element, marked, lines]);
  // picked: brought into sight once its diff is in (the element's lines or the removed ones, else its header)
  const section = useRef<HTMLElement>(null);
  const loaded = !!state;
  useEffect(() => {
    if (!focused || !loaded) return;
    const target = section.current?.querySelector("[data-mark]") ?? section.current;
    target?.scrollIntoView({ block: target === section.current ? "start" : "center" });
  }, [focused, loaded, element, goneLine]);
  return (
    <section className="rae-allch__file" aria-label={f.path} data-path={f.path} data-focus={focused || undefined} ref={section}>
      <button type="button" className="rae-allch__file-head" title={`${f.path}${f.from ? ` (from ${f.from})` : ""} · pick this file`} onClick={onPick}>
        <IconFile size={14} />
        <span className="rae-allch__file-name" data-change={TONE[f.status]}>
          {baseName(f.path)}
        </span>
        <span className="rae-allch__file-dir">{f.from && f.status === "renamed" ? `← ${f.from}` : dirName(f.path)}</span>
        {element && (
          <span className="rae-allch__file-el">
            · {element.name}
            {own && (own.add > 0 || own.del > 0) && (
              <>
                {" "}
                {own.add > 0 && <span className="rae-scm__add">+{own.add}</span>} {own.del > 0 && <span className="rae-scm__del">−{own.del}</span>}
              </>
            )}
          </span>
        )}
        <span className="rae-scm__counts">
          {f.additions > 0 && <span className="rae-scm__add">+{f.additions}</span>}
          {f.deletions > 0 && <span className="rae-scm__del">−{f.deletions}</span>}
        </span>
        <span className="rae-tree__change rae-scm__letter" data-change={TONE[f.status]}>
          {LETTER[f.status]}
        </span>
      </button>
      {!state ? (
        <div className="rae-allch__file-note">
          <Spinner size="xs" /> Reading…
        </div>
      ) : state.error ? (
        <div className="rae-allch__file-note">{state.error}</div>
      ) : !lines.length ? (
        <div className="rae-allch__file-note">{f.status === "deleted" ? "Deleted (it was empty)." : "No line changes (whitespace or mode only)."}</div>
      ) : (
        <div className="rae-cdiff rae-allch__file-code" data-mode="inline">
          <table>
            <tbody>
              {parts.map((p, i) =>
                p.type === "fold" ? (
                  <tr key={i} className="rae-cdiff__fold">
                    <td colSpan={4}>
                      <button type="button" onClick={() => setShowAll(true)} title="Show every line of the file">
                        ⋯ {p.count} unchanged {plural(p.count, "line", { word: true })}
                      </button>
                    </td>
                  </tr>
                ) : (
                  <Fragment key={i}>
                    {p.rows.map((r, k) => (
                      <InlineRow key={k} line={r.line} coloured={coloured} mark={r.mark} />
                    ))}
                  </Fragment>
                ),
              )}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

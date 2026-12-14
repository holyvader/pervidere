import { useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { docWatchers, editorText } from "../../lib/codeEditorSession.ts";
import { openCode } from "../../lib/codeEditor.ts";
import { linkTarget, renderMarkdown } from "../../lib/markdownPreview.ts";
import "./markdownPreview.css";

/** The text an editor has for the file (unsaved changes too), following the typing; asked until the editor has it. */
function useLiveText(file: string): string | undefined {
  const [got, setGot] = useState<{ file: string; text?: string }>(() => ({ file, text: editorText(file) }));
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const now = editorText(file);
    // (opened just now: the editor makes its state once the text is read)
    let poll = now === undefined ? setInterval(() => {
      const t = editorText(file);
      if (t === undefined) return;
      clearInterval(poll);
      poll = undefined;
      setGot({ file, text: t });
    }, 100) : undefined;
    const watch = (f: string) => {
      if (f !== file) return;
      clearTimeout(timer);
      timer = setTimeout(() => setGot({ file, text: editorText(file) }), 120);
    };
    docWatchers.add(watch);
    return () => {
      docWatchers.delete(watch);
      clearTimeout(timer);
      if (poll) clearInterval(poll);
    };
  }, [file]);
  // (another file: what its editor has, until the next change)
  return got.file === file ? got.text : editorText(file);
}

/**
 * A Markdown file rendered, beside its source or instead of it; its relative images from the
 * project (the snapshot's version, `sha`). Links: a heading scrolls there, a
 * page opens in the browser, another project file opens in a tab.
 */
export function MarkdownPreview({ file, root, sha }: { file: string; root: string; sha: string }) {
  const text = useLiveText(file);
  const html = useMemo(() => (text === undefined ? undefined : renderMarkdown(text, { root, file, sha })), [text, root, file, sha]);
  const box = useRef<HTMLDivElement>(null);
  const onClick = (e: MouseEvent) => {
    const a = (e.target as HTMLElement).closest("a");
    if (!a) return;
    e.preventDefault();
    const to = linkTarget(file, a.getAttribute("href") ?? "");
    if (!to) return;
    if (to.kind === "anchor") box.current?.querySelector(`[id="${CSS.escape(to.id)}"]`)?.scrollIntoView({ block: "start" });
    else if (to.kind === "external") window.open(to.url, "_blank", "noopener");
    else openCode({ file: to.file, line: 1 });
  };
  return (
    <div className="rae-mdprev" ref={box} aria-label={`Preview of ${file}`} onClick={onClick}>
      {html === undefined ? <p className="rae-mdprev__empty">Reading {file}…</p> : html.trim() ? <div className="rae-mdprev__body" dangerouslySetInnerHTML={{ __html: html }} /> : <p className="rae-mdprev__empty">Nothing to preview yet.</p>}
    </div>
  );
}

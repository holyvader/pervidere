import { useMemo, useRef, type MouseEvent } from "react";
import { useLiveText } from "../../lib/liveText.ts";
import { openCode } from "../../lib/codeEditor.ts";
import { linkTarget, renderMarkdown } from "../../lib/markdownPreview.ts";
import "./markdownPreview.css";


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

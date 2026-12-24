import { useMemo, useRef, type MouseEvent } from "react";
import { useLiveText } from "../../lib/liveText.ts";
import { openCode } from "../../lib/codeEditor.ts";
import { linkTarget, renderMarkdown } from "../../lib/markdownPreview.ts";
import "./markdownPreview.css";
import type { MenuEntry } from "@pervidere/design-system";
import { copyText, groups } from "../menus/elementMenu.tsx";
import { pathCopySubmenu } from "../menus/fileMenu.tsx";
import { openMenu } from "../../lib/menuHost.ts";
import { linkGroup, selectedTextAt, selectionGroup } from "../menus/textMenu.tsx";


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
    <div
      className="pv-mdprev"
      ref={box}
      aria-label={`Preview of ${file}`}
      onClick={onClick}
      onContextMenu={(e) => {
        const a = (e.target as HTMLElement).closest("a");
        const to = a ? linkTarget(file, a.getAttribute("href") ?? "") : undefined;
        const link: MenuEntry[] =
          to?.kind === "external"
            ? linkGroup(to.url)
            : to?.kind === "file"
              ? [
                  { type: "item", value: "open-file", label: "Open file", onSelect: () => openCode({ file: to.file, line: 1 }) },
                  { type: "item", value: "copy-path", label: "Copy path", onSelect: () => copyText(to.file, "the path") },
                ]
              : to?.kind === "anchor"
                ? [{ type: "item", value: "go", label: "Go to heading", onSelect: () => box.current?.querySelector(`[id="${CSS.escape(to.id)}"]`)?.scrollIntoView({ block: "start" }) }]
                : [];
        openMenu(e, () => groups(link, selectionGroup(selectedTextAt(e.target)), [{ type: "item", value: "copy-all", label: "Copy as Markdown", disabled: !text, onSelect: () => copyText(text ?? "", "the Markdown") }], [pathCopySubmenu(file)]));
      }}
    >
      {html === undefined ? <p className="pv-mdprev__empty">Reading {file}…</p> : html.trim() ? <div className="pv-mdprev__body" dangerouslySetInnerHTML={{ __html: html }} /> : <p className="pv-mdprev__empty">Nothing to preview yet.</p>}
    </div>
  );
}

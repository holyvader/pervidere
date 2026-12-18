import { type ReactNode, useLayoutEffect, useMemo, useRef } from "react";
import { linkPieces } from "../../lib/testsView.ts";
import { openMenu } from "../menus/menuHost.ts";
import { selectedTextAt } from "../menus/textMenu.tsx";
import { isClearKey, runLogMenu } from "./runLogMenu.tsx";
import "./scripts.css";

/**
 * A run's output (A19: shared by the Scripts console and the Tests workspace): follows the end
 * unless scrolled up; with `onLink`, `path:line` pieces are links (a click opens them, a right-click
 * has Open at line · Copy path:line); `onClear` adds Clear output to its menu and ⌃L.
 */
export function RunLog({ log, empty, resetKey, onLink, onClear, label }: { log: string; empty?: ReactNode; resetKey?: string; onLink?: (file: string, line: number, col?: number) => void; onClear?: () => void; label?: string }) {
  const box = useRef<HTMLPreElement>(null);
  const atEnd = useRef(true);
  useLayoutEffect(() => {
    const el = box.current;
    if (el && atEnd.current) el.scrollTop = el.scrollHeight;
  }, [log, resetKey]);
  const pieces = useMemo(() => (onLink && log ? linkPieces(log) : undefined), [log, onLink]);
  const selectAll = () => {
    const el = box.current;
    if (!el) return;
    const range = document.createRange();
    range.selectNodeContents(el);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
  };
  const linkAt = (target: EventTarget) => {
    const link = (target as HTMLElement).closest<HTMLElement>("[data-log-file]");
    return link ? { file: link.dataset.logFile!, line: Number(link.dataset.logLine), ...(link.dataset.logCol ? { col: Number(link.dataset.logCol) } : {}) } : undefined;
  };
  const menu = (e: React.MouseEvent) => {
    const at = linkAt(e.target);
    openMenu(e, () => runLogMenu({ at, onLink, selection: selectedTextAt(e.target), log, selectAll, onClear }));
  };
  return (
    <pre
      ref={box}
      className="rae-scripts__log"
      data-menu=""
      tabIndex={-1}
      aria-label={label}
      onContextMenu={menu}
      onKeyDown={(e) => {
        if (onClear && isClearKey(e)) {
          e.preventDefault();
          e.stopPropagation();
          onClear();
        }
      }}
      aria-live="off"
      onScroll={(e) => {
        const el = e.currentTarget;
        atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
      }}
      onClick={(e) => {
        const at = linkAt(e.target);
        // a drag that selects text isn't a click on the link
        if (at && onLink && !window.getSelection()?.toString()) onLink(at.file, at.line, at.col);
      }}
    >
      {!log ? empty : pieces ? pieces.map((p, i) => ("file" in p ? <span key={i} className="rae-runlog__link" data-log-file={p.file} data-log-line={p.line} data-log-col={p.col} title={`Open ${p.file.split("/").pop()} at line ${p.line}`}>{p.text}</span> : p.text)) : log}
    </pre>
  );
}

import type { MenuEntry } from "@rae/design-system";
import { type ReactNode, useLayoutEffect, useMemo, useRef } from "react";
import { linkPieces } from "../../lib/testsView.ts";
import { copyText, groups } from "../menus/elementMenu.tsx";
import { openMenu } from "../menus/menuHost.ts";
import { selectedTextAt, selectionGroup } from "../menus/textMenu.tsx";

/**
 * A run's output (A19: shared by the Scripts console and the Tests workspace): follows the end
 * unless scrolled up; with `onLink`, `path:line` pieces are links (a click opens them, a right-click
 * has Open at line · Copy path:line); `onClear` adds Clear to its menu.
 */
export function RunLog({ log, empty, resetKey, onLink, onClear, label }: { log: string; empty?: ReactNode; resetKey?: string; onLink?: (file: string, line: number) => void; onClear?: () => void; label?: string }) {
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
  const menu = (e: React.MouseEvent) => {
    const link = (e.target as HTMLElement).closest<HTMLElement>("[data-log-file]");
    const at = link ? { file: link.dataset.logFile!, line: Number(link.dataset.logLine) } : undefined;
    openMenu(e, () =>
      groups(
        at && onLink ? [{ type: "item", value: "open-at", label: "Open at line", onSelect: () => onLink(at.file, at.line) }, { type: "item", value: "copy-line", label: "Copy path:line", onSelect: () => copyText(`${at.file}:${at.line}`, "path and line") }] : [],
        selectionGroup(selectedTextAt(e.target)),
        [
          { type: "item", value: "copy-all", label: "Copy all output", disabled: !log, onSelect: () => copyText(log, "the output") },
          { type: "item", value: "select-all", label: "Select all", disabled: !log, onSelect: selectAll },
        ],
        // destructive last, in a group of its own (CLAUDE.md group order)
        onClear ? [{ type: "item", value: "clear", label: "Clear", disabled: !log, onSelect: onClear } as MenuEntry] : [],
      ),
    );
  };
  return (
    <pre
      ref={box}
      className="rae-scripts__log"
      data-menu=""
      tabIndex={-1}
      aria-label={label}
      onContextMenu={menu}
      aria-live="off"
      onScroll={(e) => {
        const el = e.currentTarget;
        atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
      }}
      onClick={(e) => {
        const link = (e.target as HTMLElement).closest<HTMLElement>("[data-log-file]");
        if (link && onLink) onLink(link.dataset.logFile!, Number(link.dataset.logLine));
      }}
    >
      {!log ? empty : pieces ? pieces.map((p, i) => ("file" in p ? <span key={i} className="rae-runlog__link" data-log-file={p.file} data-log-line={p.line}>{p.text}</span> : p.text)) : log}
    </pre>
  );
}

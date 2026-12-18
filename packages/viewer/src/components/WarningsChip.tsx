import { Popover } from "@rae/design-system";
import { IconChevronRight, IconClose, IconWarning } from "@rae/design-system/icons";
import { useState } from "react";
import { openPlainFile } from "../lib/codeEditor.ts";
import { type AppWarning, clearWarnings, dropWarnings, markWarningsSeen, useWarnings } from "../lib/warnings.ts";
import { openMenu } from "./menus/menuHost.ts";
import { warningEntries, warningsAreaEntries } from "./menus/warningsMenu.tsx";

/*
 * The status bar's ⚠ chip (lib/warnings.ts): how many warnings there are (the formatter or linter
 * failing on a file), amber while some are new; a click drops the list down, each with its details.
 * Hidden when there are none.
 */
export function WarningsChip() {
  const list = useWarnings((s) => s.list);
  const unseen = useWarnings((s) => s.unseen);
  const [open, setOpen] = useState(false);
  if (!list.length) return null;
  const show = (o: boolean) => {
    setOpen(o);
    if (o) markWarningsSeen();
  };
  return (
    <Popover
      open={open}
      onOpenChange={show}
      label="Warnings"
      placement="top-start"
      width="480px"
      trigger={
        <button
          type="button"
          className="rae-status__warnings"
          data-menu
          data-new={unseen > 0 || undefined}
          aria-label={`${list.length} ${list.length === 1 ? "warning" : "warnings"}`}
          title={list[0]!.title}
          onContextMenu={(e) => openMenu(e, () => warningsAreaEntries(useWarnings.getState().list, () => show(true)), "Warnings")}
        >
          <IconWarning size={13} aria-hidden /> {list.length}
        </button>
      }
    >
      <WarningsList list={list} close={() => setOpen(false)} />
    </Popover>
  );
}

function WarningsList({ list, close }: { list: AppWarning[]; close: () => void }) {
  return (
    <div className="rae-warnings" onContextMenu={(e) => e.target === e.currentTarget && openMenu(e, () => warningsAreaEntries(useWarnings.getState().list), "Warnings")}>
      <div className="rae-warnings__head" onContextMenu={(e) => openMenu(e, () => warningsAreaEntries(useWarnings.getState().list), "Warnings")}>
        <span>Warnings</span>
        <button type="button" className="rae-warnings__clear" onClick={() => (clearWarnings(), close())}>
          Clear all
        </button>
      </div>
      <ul className="rae-warnings__list">
        {list.map((w) => (
          <WarningRow key={w.key} w={w} close={close} />
        ))}
      </ul>
    </div>
  );
}

const timeOf = (at: number) => new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

function WarningRow({ w, close }: { w: AppWarning; close: () => void }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <li
      className="rae-warnings__row"
      data-menu
      tabIndex={0}
      aria-expanded={w.detail ? expanded : undefined}
      onClick={() => setExpanded((x) => !x)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          setExpanded((x) => !x);
        } else if (e.key === "Delete" || e.key === "Backspace") {
          e.preventDefault();
          dropWarnings(w.key);
        }
      }}
      onContextMenu={(e) => (e.stopPropagation(), openMenu(e, () => warningEntries(w), w.title))}
    >
      <div className="rae-warnings__top">
        {w.detail ? <IconChevronRight size={12} className="rae-warnings__caret" data-open={expanded || undefined} aria-hidden /> : <span className="rae-warnings__caret" />}
        <IconWarning size={13} className="rae-warnings__icon" aria-hidden />
        <span className="rae-warnings__title">{w.title}</span>
        {w.count > 1 && <span className="rae-warnings__count">×{w.count}</span>}
        <span className="rae-warnings__time">{timeOf(w.at)}</span>
        {w.file && (
          <button type="button" className="rae-warnings__act" title={`Open ${w.file}`} onClick={(e) => (e.stopPropagation(), close(), openPlainFile(w.file!))}>
            Open
          </button>
        )}
        <button type="button" className="rae-warnings__x" aria-label="Dismiss" title="Dismiss" onClick={(e) => (e.stopPropagation(), dropWarnings(w.key))}>
          <IconClose size={11} aria-hidden />
        </button>
      </div>
      {w.detail && <pre className="rae-warnings__detail" data-open={expanded || undefined} onClick={(e) => expanded && e.stopPropagation()}>{w.detail}</pre>}
    </li>
  );
}

import { IconArrowDown, IconArrowUp, IconClose, IconCopy, IconUndo } from "@rae/design-system/icons";
import type { MouseEvent as ReactMouseEvent } from "react";
import type { QuickHunk } from "../../lib/quickDiff.ts";
import { lexSource } from "../../lib/syntax.ts";
import { KIND_LABEL, lineWord, type QuickDiffActions } from "./quickDiffMenu.tsx";
import "./quickDiff.css";

/*
 * The change bars' quick diff (VS Code's): under a change, the lines as they were (−) and as they
 * are (+), with Previous / Next change, Copy old text, Revert this change and Close (Esc). The bar's
 * right-click menu and the peek's own hold the same actions (quickDiffEntries).
 */

function Line({ no, sign, text }: { no: number; sign: "-" | "+"; text: string }) {
  const toks = lexSource(text)[0] ?? [];
  return (
    <div className="rae-qdiff__line" data-sign={sign}>
      <span className="rae-qdiff__no" aria-hidden>
        {no}
      </span>
      <span className="rae-qdiff__sign" aria-label={sign === "+" ? "added" : "removed"}>
        {sign === "+" ? "+" : "−"}
      </span>
      <span className="rae-qdiff__text rae-code">
        {toks.map((t, j) => (
          <span key={j} className={`rae-tok--${t.k}`}>
            {t.t}
          </span>
        ))}
      </span>
    </div>
  );
}

/** The peek under a change. */
export function QuickDiffPeek({ hunk, count, actions, width, onMenu }: { hunk: QuickHunk; count: number; actions: QuickDiffActions; width?: number; onMenu: (e: ReactMouseEvent) => void }) {
  const n = Math.max(hunk.oldLines.length, hunk.newLines.length);
  return (
    <div className="rae-qdiff" style={width ? { width } : undefined} onContextMenu={onMenu} data-menu tabIndex={-1} aria-label="Change against the last commit">
      <div className="rae-qdiff__bar">
        <b data-kind={hunk.kind}>{KIND_LABEL[hunk.kind]}</b>
        <span className="rae-qdiff__what" title="Against the last commit">
          {hunk.kind === "removed" ? lineWord(hunk.oldLines.length) : hunk.kind === "added" ? lineWord(hunk.newLines.length) : `${hunk.oldLines.length} → ${lineWord(hunk.newLines.length)}`}
        </span>
        <span className="rae-qdiff__step">
          <button type="button" className="rae-qdiff__icon" aria-label="Previous change" title="Previous change" disabled={count < 2} onClick={() => actions.step(-1)}>
            <IconArrowUp size={13} />
          </button>
          <span className="rae-qdiff__at">
            {hunk.index + 1} / {count}
          </span>
          <button type="button" className="rae-qdiff__icon" aria-label="Next change" title="Next change" disabled={count < 2} onClick={() => actions.step(1)}>
            <IconArrowDown size={13} />
          </button>
        </span>
        <span className="rae-qdiff__gap" />
        <button type="button" className="rae-qdiff__btn" disabled={!hunk.oldLines.length} onClick={actions.copyOld}>
          <IconCopy size={12} /> Copy old text
        </button>
        {actions.revert && (
          <button type="button" className="rae-qdiff__btn" onClick={actions.revert} title="Put these lines back as committed (undo brings your change back)">
            <IconUndo size={12} /> Revert this change
          </button>
        )}
        <button type="button" className="rae-qdiff__icon" aria-label="Close (Esc)" title="Close (Esc)" onClick={actions.close}>
          <IconClose size={13} />
        </button>
      </div>
      <div className="rae-qdiff__code" data-lines={n}>
        {hunk.oldLines.map((t, i) => (
          <Line key={`o${i}`} no={hunk.oldFromLine + i} sign="-" text={t} />
        ))}
        {hunk.newLines.map((t, i) => (
          <Line key={`n${i}`} no={hunk.fromLine + i} sign="+" text={t} />
        ))}
      </div>
    </div>
  );
}

import type { MenuEntry } from "@pervidere/design-system";
import { IconArrowDown, IconArrowUp, IconCodeDiff, IconCopy, IconFile } from "@pervidere/design-system/icons";
import type { MouseEvent } from "react";
import { type GroupSide, setTabDiff } from "../../lib/codeEditor.ts";
import { CHANGE_LETTER, CHANGE_WORD } from "../../lib/diff.ts";
import { openDiff } from "../../lib/gitStatus.ts";
import { openMenu } from "../../lib/menuHost.ts";
import type { DeclarationDiff } from "../../lib/treeDiff.ts";
import { useTreeWalk } from "../../lib/treeDiffView.ts";
import { askClaude } from "../menus/elementMenu.tsx";
import { copyText, groups, I } from "../menus/menuParts.ts";
import "../compare/baseCompare.css";

/* What a file's diff adds to its Call tree and Render tree (contract IDE-134; lib/treeDiff.ts). */

export interface TreeDiffPlace {
  file: string;
  side: GroupSide;
  /** The line now to show in Code. */
  line: number;
  /** What the row says, for Copy. */
  text?: string;
  /** The declaration it is in, for Ask Claude. */
  id?: string;
}

/** A change's right-click menu in a tree: its diff in Code, the walk, leave, copy, ask. */
export function treeDiffEntries({ file, side, line, text, id }: TreeDiffPlace): MenuEntry[] {
  const walk = useTreeWalk.getState()[side];
  const few = !walk || walk.count < 2;
  return groups(
    [{ type: "item", value: "tdiff-code", label: "Show this diff in Code", icon: <IconCodeDiff size={I} />, onSelect: () => openDiff(file, line) }],
    [
      { type: "item", value: "tdiff-next", label: "Next change", hint: "F7", icon: <IconArrowDown size={I} />, disabled: few, onSelect: () => walk?.go(1) },
      { type: "item", value: "tdiff-prev", label: "Previous change", hint: "⇧F7", icon: <IconArrowUp size={I} />, disabled: few, onSelect: () => walk?.go(-1) },
      { type: "item", value: "tdiff-off", label: "Leave the diff", hint: "Esc", icon: <IconFile size={I} />, onSelect: () => setTabDiff(file, false) },
    ],
    text ? [{ type: "item", value: "tdiff-copy", label: "Copy this code", icon: <IconCopy size={I} />, onSelect: () => copyText(text, "the code") }] : undefined,
    id ? [askClaude(id, [])] : undefined,
  );
}

export const treeDiffMenu = (e: MouseEvent, at: TreeDiffPlace) => openMenu(e, () => treeDiffEntries(at), at.text ? clipCode(at.text) : "Diff");

/** Code on a row, cut when it is long (whole in the tooltip). */
export const clipCode = (s: string, max = 110) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

/** A changed declaration's letter and its lines, "M +3 −1": a press shows them in Code. */
export function DeclarationStat({ diff, place }: { diff: DeclarationDiff; place: TreeDiffPlace }) {
  return (
    <>
      <span className="pv-base-letter pv-base-letter--inline" data-change={diff.change} title={`${CHANGE_WORD[diff.change]} in this diff`}>
        {CHANGE_LETTER[diff.change]}
      </span>
      <button
        type="button"
        className="pv-tdiff-stat pv-base-stat"
        title={`${diff.added} lines added, ${diff.removed} removed: show them in Code`}
        aria-label={`${diff.added} lines added, ${diff.removed} removed: show them in Code`}
        onClick={(e) => (e.stopPropagation(), openDiff(place.file, place.line))}
        onDoubleClick={(e) => e.stopPropagation()}
      >
        <span data-sign="+">+{diff.added}</span> <span data-sign="-">−{diff.removed}</span>
      </button>
    </>
  );
}

/** What the tree has no row for: a text, a style, a type, a constant. */
export function ElsewhereNote({ count, none, place }: { count: number; none: boolean; place: TreeDiffPlace }) {
  if (!count && !none) return null;
  return (
    <div className="pv-tdiff-note" role="status" data-menu="" tabIndex={-1} onContextMenu={(e) => treeDiffMenu(e, place)}>
      <span>{count ? `${count} changed line${count === 1 ? " is" : "s are"} not in this tree.` : "What changed here is not in this tree."}</span>
      <button type="button" className="pv-base-btn pv-cut pv-cut--sm" onClick={() => openDiff(place.file, place.line)}>
        <IconCodeDiff size={12} /> Show in Code
      </button>
    </div>
  );
}

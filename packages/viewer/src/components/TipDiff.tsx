import type { GraphNode, Snapshot } from "@pervidere/schema";
import { IconCodeDiff } from "@pervidere/design-system/icons";
import { Fragment, type ReactNode, useMemo } from "react";
import { CHANGE_WORD } from "../lib/diff.ts";
import type { DiffLine } from "../lib/lineDiff.ts";
import { useColoured, useNodeDiff } from "../lib/nodeDiff.ts";
import { InlineRow } from "./DiffCode.tsx";
import { usePersistentState } from "../lib/settings.ts";
import { plural } from "../lib/text.ts";

/*
 * The diagram's Outline "Changed + diff": the node tooltip of a changed element, with the element's changed
 * lines only (removed − / added +, no unchanged context; runs apart), the same diff as the code diff
 * dialog (loaded once, shared), which its button opens. Plain HTML, like the rest of the tooltip.
 */

/** Runs of changed lines, each with where it starts on both sides. */
function hunksOf(lines: DiffLine[]): DiffLine[][] {
  const out: DiffLine[][] = [];
  let run: DiffLine[] | undefined;
  for (const l of lines) {
    if (l.type === "same") run = undefined;
    else (run ?? (out.push((run = [])), run)).push(l);
  }
  return out;
}

/** Whether the column shows every line (unchanged ones too) rather than the changed ones only: remembered. */
const ALL_KEY = "pervidere.tipDiffAll";

/**
 * The tooltip of a changed element, one column: `head` (its name, caption, path) with the change,
 * −/+ counts and the dialog's button, then `signature` (one line of code), the lines, and a footer
 * switching between changed lines only and all of them.
 */
export function TipDiff({ node, snapshot, onOpenDiff, head, signature }: { node: GraphNode; snapshot: Snapshot; onOpenDiff: (node: GraphNode) => void; head: ReactNode; signature?: ReactNode }) {
  const change = snapshot.diff!.nodes[node.id]!;
  const { diff, error } = useNodeDiff(snapshot, node);
  const [all, setAll] = usePersistentState(ALL_KEY, false);
  const toggleAll = () => setAll(!all);
  const changed = useMemo(() => (diff ? hunksOf(diff.lines) : []), [diff]);
  // every line is one run; changed only, the runs apart
  const hunks = all && diff ? [diff.lines] : changed;
  const coloured = useColoured(diff);
  return (
    <div className="pv-tip__diff">
      <div className="pv-diffcard__head">
        {head}
        <span className="pv-diffcard__change" data-change={change}>
          {CHANGE_WORD[change]}
        </span>
        {diff && (
          <span className="pv-diffcard__counts" title={`${plural(diff.removed, "line")} removed, ${diff.added} added`}>
            <span data-type="del">−{diff.removed}</span> <span data-type="add">+{diff.added}</span>
          </span>
        )}
        <button type="button" className="pv-diffcard__open" aria-label="Show the code diff" title="Show the code diff" onClick={() => onOpenDiff(node)}>
          <IconCodeDiff size={14} />
        </button>
      </div>
      {signature && <div className="pv-diffcard__sig">{signature}</div>}
      {error && <div className="pv-diffcard__note">Couldn't read the code: {error}</div>}
      {!diff && !error && <div className="pv-diffcard__note">Reading both versions from git…</div>}
      {diff && !changed.length && <div className="pv-diffcard__note">No lines changed in its code.</div>}
      {diff && changed.length > 0 && (
        <div className="pv-cdiff pv-diffcard__code" data-mode="inline">
          <table>
            <tbody>
              {hunks.map((h, i) => (
                <Fragment key={i}>
                  {i > 0 && (
                    <tr className="pv-diffcard__gap">
                      <td colSpan={4} />
                    </tr>
                  )}
                  {h.map((l, k) => (
                    <InlineRow key={k} line={l} coloured={coloured} />
                  ))}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {diff && changed.length > 0 && (
        <div className="pv-diffcard__foot">
          <span>{all ? "All lines" : "Changed lines only"}</span>
          <button type="button" className="pv-diffcard__toggle" aria-pressed={all} onClick={toggleAll}>
            {all ? "Changed lines only" : "Show all lines"}
          </button>
        </div>
      )}
    </div>
  );
}

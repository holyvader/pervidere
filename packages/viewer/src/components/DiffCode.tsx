import type { ReactNode } from "react";
import type { DiffLine } from "../lib/lineDiff.ts";
import type { Coloured } from "../lib/nodeDiff.ts";
import type { TokLine } from "../lib/syntax.ts";
import { CodeToken } from "./codeNav.tsx";
import "./syntax.css";
import "./nodeDiff.css";

/*
 * What the code diff dialog and the tooltip's diff column share (with `useColoured`, lib/nodeDiff.ts):
 * a line's code, and an inline row (line numbers, − / +, code). Plain HTML: files can be long.
 */

/** A line's code: coloured when its side was, else as text. */
export function DiffCode({ tokens, text }: { tokens?: TokLine; text: string }) {
  if (!tokens) return <>{text || " "}</>;
  if (!tokens.length) return <> </>;
  return (
    <>
      {tokens.map((t, i) => (
        // names lead to their element inside the code dialog (CodeNavContext); plain elsewhere
        <CodeToken key={i} tok={t} prev={tokens[i - 1]} before={tokens.slice(0, i).findLast((p) => p.t.trim() !== "")} />
      ))}
    </>
  );
}

/** One line of an inline diff (inside `.rae-cdiff[data-mode="inline"]`): base and head line numbers, the sign, the code. */
export function InlineRow({ line: l, coloured, mark, gutter, cov }: { line: DiffLine; coloured: Coloured; mark?: boolean; gutter?: ReactNode; cov?: { state: string; risk: boolean; title?: string } }) {
  // the coverage lens (F17, the All changes window): new-side rows only; a removed line never ran in the file that ran
  const c = l.type !== "del" ? cov : undefined;
  return (
    <tr data-type={l.type} data-mark={mark || undefined} data-a={l.type !== "add" ? l.a : undefined} data-b={l.type !== "del" ? l.b : undefined} data-cov={c?.state} data-risk={c?.risk || undefined}>
      <td className="rae-cdiff__num">{l.type !== "add" ? l.a : ""}</td>
      <td className="rae-cdiff__num">{l.type !== "del" ? l.b : ""}</td>
      <td className="rae-cdiff__sign">
        {c && (
          <span className="rae-cdiff__cov" data-cov={c.state} title={c.title} aria-hidden>
            {c.risk ? "⚠" : ""}
          </span>
        )}
        {gutter}
        {l.type === "add" ? "+" : l.type === "del" ? "−" : ""}
      </td>
      <td className="rae-cdiff__code">
        <DiffCode tokens={l.type === "del" ? coloured.before?.[l.a - 1] : coloured.after?.[l.b - 1]} text={l.text} />
      </td>
    </tr>
  );
}

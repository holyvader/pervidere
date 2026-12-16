import { type FileCoverage, missingIn, missingOf } from "@rae/schema/coverage";
import { type KeyboardEvent, useMemo, useState } from "react";
import { openMenu } from "../menus/menuHost.ts";
import { CovGlyph } from "./CovGlyph.tsx";
import { missingItemMenu } from "./coverageMenus.tsx";
import { type MissingItem, missingItems } from "../../lib/coverageView.ts";
import "./coverage.css";

/*
 * What's missing (F9): never-run lines, untaken branches, functions never called. One component for
 * the bar's popover (a click moves the caret: `go`), the Coverage tab's expanded row and Details (a
 * click shows a snippet with "Open at line": A18). ↑ ↓ move between items, Enter picks.
 */


const HEAD = { lines: "Lines never run", branches: "Branches not taken", functions: "Functions never called" } as const;

export function MissingList({ file, fc, text, range, go, inline }: { file: string; fc: FileCoverage; text?: string; range?: [number, number]; go: (line: number, col?: number) => void; inline?: boolean }) {
  const m = useMemo(() => {
    const all = missingOf(fc.data, text ?? fc.text);
    return range ? missingIn(all, range[0], range[1]) : all;
  }, [fc, text, range]);
  const items = useMemo(() => missingItems(m), [m]);
  const [snippet, setSnippet] = useState<string>();
  const lines = (text ?? fc.text)?.split("\n");
  const bun = m.branches === null;
  if (!items.length)
    return (
      <div className="rae-covmiss" role="list" aria-label={`What's missing in ${file.split("/").pop()}`}>
        <div className="rae-covmiss__empty">Everything {range ? "here" : "in this file"} ran.{bun ? " bun doesn't report branches." : ""}</div>
      </div>
    );
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const all = [...e.currentTarget.querySelectorAll<HTMLButtonElement>(".rae-covmiss__item")];
    const i = all.indexOf(document.activeElement as HTMLButtonElement);
    const next = all[(i + (e.key === "ArrowDown" ? 1 : -1) + all.length) % all.length];
    next?.focus();
    e.preventDefault();
  };
  const pick = (it: MissingItem) => (inline ? setSnippet(snippet === it.key ? undefined : it.key) : go(it.line, it.col));
  return (
    <div className="rae-covmiss" onKeyDown={onKey} aria-label={`What's missing in ${file.split("/").pop()}`}>
      {(["lines", "branches", "functions"] as const).map((g) => {
        const list = items.filter((x) => x.group === g);
        if (g === "branches" && bun)
          return (
            <div key={g} className="rae-covmiss__group">
              <div className="rae-covmiss__head">Branches</div>
              <div className="rae-covmiss__empty">bun doesn't report branches</div>
            </div>
          );
        if (!list.length) return null;
        return (
          <div key={g} className="rae-covmiss__group" role="list" aria-label={HEAD[g]}>
            <div className="rae-covmiss__head">
              {HEAD[g]} · {g === "lines" ? m.lines.length : list.length}
            </div>
            {list.map((it) => (
              <div key={it.key}>
                <button
                  type="button"
                  role="listitem"
                  className="rae-covmiss__item"
                  data-menu=""
                  data-line={it.line}
                  onClick={() => pick(it)}
                  onContextMenu={(e) => openMenu(e, () => missingItemMenu(file, it.line, it.text, { go: () => go(it.line, it.col), ...(inline ? { snippet: { open: snippet === it.key, toggle: () => setSnippet(snippet === it.key ? undefined : it.key) } } : {}) }))}
                >
                  <CovGlyph state="missed" size={10} />
                  {g === "lines" ? `line ${it.text}` : it.text}
                </button>
                {inline && snippet === it.key && (
                  <div className="rae-covmiss__snippet" role="note">
                    {lines
                      ? lines.slice(Math.max(0, it.line - 3), it.line + 2).map((l, i) => {
                          const n = Math.max(1, it.line - 2) + i;
                          return (
                            <span key={n} {...(n === it.line ? { "data-hit": "" } : {})} style={{ display: "block" }}>
                              {String(n).padStart(4)} {l}
                            </span>
                          );
                        })
                      : `line ${it.line}`}
                    <button type="button" className="rae-covdetails__link" onClick={() => go(it.line, it.col)}>
                      Open at line
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        );
      })}
    </div>
  );
}

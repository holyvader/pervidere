import { Spinner } from "@rae/design-system";
import { Fragment, useEffect, useMemo, useState } from "react";
import { type CmpFile, type CmpRow, type CmpSide, type CompareFile, compareRows, FLAG_WORD, rowChanged, type CoverageSource } from "../../lib/coverageCompare.ts";
import { foldUnchanged } from "../../lib/lineDiff.ts";
import { openMenu } from "../menus/menuHost.ts";
import { compareFileMenu, compareFoldMenu, compareRowMenu, type CompareMenuContext } from "../coverage/compareMenus.tsx";
import { CovGlyph } from "../coverage/CovGlyph.tsx";
import "../nodeDiff.css";

/*
 * Comparing two coverage runs, the Code tab (F18; A41: content inside the All changes window, not a
 * dialog of its own): per file a split table, the older run on its own text left, the newer right,
 * each side with the lens's strip and tint, and between them the delta column (▲ gained, ▼ lost,
 * · same, + a line new in the text). Unchanged stretches fold; "changed" means a text change or a
 * coverage change. Rows carry `data-delta`; text changes keep the diff's colour on the number cells.
 */

const SIGN: Record<CmpRow["delta"], string> = { gained: "▲", lost: "▼", same: "·", new: "+", gone: "", none: "" };
const WORD: Record<string, string> = { covered: "covered", partial: "partly covered", missed: "not covered" };

function Cells({ side, type }: { side?: CmpSide; type: CmpRow["type"] }) {
  if (!side)
    return (
      <>
        <td className="rae-cdiff__num" data-type="empty" />
        <td className="rae-ccmp__strip" data-type="empty" />
        <td className="rae-cdiff__code" data-type="empty" />
      </>
    );
  const t = type === "change" || type === "same" ? undefined : type;
  return (
    <>
      <td className="rae-cdiff__num" data-type={t}>
        {side.line}
      </td>
      <td className="rae-ccmp__strip">{side.state && <span className="rae-cov-strip" data-cov={side.state} aria-hidden />}</td>
      <td className="rae-cdiff__code" data-cov-row={side.state} data-cov={side.state ?? "none"} title={side.state ? `${WORD[side.state]}${side.hits !== undefined ? ` · ran ${side.hits}×` : ""}` : undefined}>
        {side.text}
      </td>
    </>
  );
}

function Row({ file, row, showInTree }: { file: string; row: CmpRow; showInTree?: (line: number) => void }) {
  const line = row.right?.line ?? row.left?.line;
  return (
    <tr
      data-cmp-line=""
      data-a={row.left?.line}
      data-b={row.right?.line}
      data-delta={row.delta}
      data-text={row.type}
      data-menu=""
      tabIndex={-1}
      onContextMenu={(e) => openMenu(e, () => compareRowMenu(file, row, { showInTree: showInTree && row.right ? () => showInTree(row.right!.line) : undefined }), `Line ${line} · ${row.delta === "gained" || row.delta === "lost" ? row.delta : row.delta === "new" ? "new" : row.delta === "gone" ? "removed" : "no change"}`)}
    >
      <Cells side={row.left} type={row.type} />
      <td className="rae-ccmp__delta" aria-label={row.delta}>
        <span className="rae-cdelta" data-delta={row.delta}>
          {row.delta === "new" && row.right?.state ? (
            <>
              +<CovGlyph state={row.right.state} />
            </>
          ) : (
            SIGN[row.delta]
          )}
        </span>
      </td>
      <Cells side={row.right} type={row.type} />
    </tr>
  );
}

/** One file's split table (fetched from both runs' kept texts). */
function FileTable({ source, f, ctx, showInTree }: { source: CoverageSource; f: CompareFile; ctx: CompareMenuContext; showInTree?: (file: string, line: number) => void }) {
  const [got, setGot] = useState<{ key: string; cmp?: CmpFile; error?: string }>();
  const key = `${source.key}|${f.file}`;
  useEffect(() => {
    let live = true;
    void Promise.all([source.raw(f.file, "base"), source.raw(f.file, "head")])
      .then(([a, b]) => {
        if (!live) return;
        if (!a && !b) return setGot({ key, error: "Neither run holds this file." });
        const empty = { data: { file: f.file, hash: "", provider: "v8" as const, s: [], f: [], b: [] } };
        setGot({ key, cmp: compareRows(a ?? { ...empty, text: b?.text }, b ?? { ...empty, text: a?.text }) });
      })
      .catch((e: Error) => live && setGot({ key, error: e.message }));
    return () => {
      live = false;
    };
  }, [key, source, f.file]);
  const [whole, setWhole] = useState(false);
  const cmp = got?.key === key ? got.cmp : undefined;
  const folded = useMemo(() => (cmp ? (whole ? [{ type: "rows" as const, rows: cmp.rows }] : foldUnchanged(cmp.rows, rowChanged, 3)) : []), [cmp, whole]);
  return (
    <section className="rae-ccmp-file" data-path={f.file} data-cmp-file={f.file}>
      <div className="rae-ccmp-file__head" data-menu="" tabIndex={-1} onContextMenu={(e) => openMenu(e, () => compareFileMenu(ctx, f), f.file.slice(f.file.lastIndexOf("/") + 1))}>
        <b>{f.file}</b>
        <span>{FLAG_WORD[f.flag]}</span>
        {cmp && (
          <span data-act="cmp-file-count">
            {cmp.gained.length} {cmp.gained.length === 1 ? "line" : "lines"} gained · {cmp.lost.length} lost
          </span>
        )}
      </div>
      {got?.key === key && got.error ? (
        <div className="rae-ccmp__note">{got.error}</div>
      ) : !cmp ? (
        <div className="rae-ccmp__note">
          <Spinner size="xs" /> Reading both runs…
        </div>
      ) : (
        <>
          {!cmp.byText && <div className="rae-ccmp__note" role="note">The sources of a run were not kept: lines are paired by number.</div>}
          <div className="rae-ccmp__cols" aria-hidden>
            <span>Older run</span>
            <span />
            <span>Newer run</span>
          </div>
          <div className="rae-cdiff rae-allch__file-code rae-ccmp" data-mode="split">
            <table>
              <colgroup>
                <col className="rae-cdiff__numcol" />
                <col style={{ width: 12 }} />
                <col />
                <col style={{ width: 18 }} />
                <col className="rae-cdiff__numcol" />
                <col style={{ width: 12 }} />
                <col />
              </colgroup>
              <tbody>
                {folded.map((part, i) =>
                  part.type === "fold" ? (
                    <tr key={`f${i}`} className="rae-cdiff__fold" onContextMenu={(e) => openMenu(e, () => compareFoldMenu(() => setWhole(true)))}>
                      <td colSpan={7}>
                        <button type="button" data-menu="" onClick={() => setWhole(true)}>
                          {part.count} unchanged lines
                        </button>
                      </td>
                    </tr>
                  ) : (
                    <Fragment key={`r${i}`}>
                      {part.rows.map((r, k) => (
                        <Row key={k} file={f.file} row={r} showInTree={showInTree ? (line) => showInTree(f.file, line) : undefined} />
                      ))}
                    </Fragment>
                  ),
                )}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}

/** The Code tab: the files' split tables, one after another (the pick's file only, when one is picked). */
export function CoverageCompare({ source, files, ctx, showInTree }: { source: CoverageSource; files: readonly CompareFile[]; ctx: CompareMenuContext; showInTree?: (file: string, line: number) => void }) {
  if (!files.length) return <div className="rae-allch__note">No coverage changed between these runs.</div>;
  return (
    <div className="rae-allch__scroll" data-act="cmp-code">
      {files.map((f) => (
        <FileTable key={f.file} source={source} f={f} ctx={ctx} showInTree={showInTree} />
      ))}
    </div>
  );
}

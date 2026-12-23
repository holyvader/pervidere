import { createElement, useEffect, useState } from "react";
import { isTestFile } from "@pervidere/schema/tests";
import { isJsonFile, isScriptFile, isStyleFile } from "../../lib/codeFiles.ts";
import { type HitRun, leadStart, runPieces } from "../../lib/hitText.ts";
import { plainFileIcon } from "../../lib/kinds.tsx";

/*
 * What a row of results says (ResultsPanel in CodeView.tsx: Search, Usages, Problems): a line of code
 * in the editor's colours with the match marked, a problem's message, a file's icon in its type's colour.
 */

type Painter = (file: string, line: string) => HitRun[];
// the languages load with the first list of hits; until then the lines are plain
let painter: Painter | undefined;
let loading: Promise<Painter> | undefined;
const loadPainter = () =>
  (loading ??= Promise.all([import("../../lib/hitColours.ts"), import("../../lib/codeHighlight.ts")]).then(([m, h]) => {
    h.addHighlightCss();
    return (painter = m.hitRuns);
  }, (e: unknown) => {
    // the next list asks again
    loading = undefined;
    throw e;
  }));

function usePainter(): Painter | undefined {
  const [ready, setReady] = useState(!!painter);
  useEffect(() => {
    if (ready) return;
    let live = true;
    loadPainter().then(() => live && setReady(true), () => {});
    return () => {
      live = false;
    };
  }, [ready]);
  return ready ? painter : undefined;
}

/** A hit's line, from `lead` characters before its match (the whole line when it has none). */
export function HitCode({ file, text, col, endCol, lead }: { file: string; text: string; col: number; endCol: number; lead: number }) {
  const runs = usePainter()?.(file, text) ?? [];
  const part = (from: number, to: number) => runPieces(text, runs, from, to).map((p, i) => (p.cls ? <span key={i} className={p.cls}>{p.text}</span> : p.text));
  if (endCol <= col) return <>{part(0, text.length)}</>;
  const { from, cut } = leadStart(text, col, lead);
  return (
    <>
      {cut && "…"}
      {part(from, col)}
      <mark>{part(col, endCol)}</mark>
      {part(endCol, text.length)}
    </>
  );
}

/** A problem's message: what it quotes ('string', "x") in the type colour. */
export function ProblemText({ text }: { text: string }) {
  return <>{text.split(/((?<!\w)'[^']+'|"[^"]+")/).map((t, i) => (i % 2 ? <span key={i} className="pv-codev__hit-quote">{t}</span> : t))}</>;
}

const typeOf = (file: string) => (isJsonFile(file) ? "json" : isStyleFile(file) ? "style" : isTestFile(file) ? "test" : /\.[jt]sx$/i.test(file) ? "jsx" : isScriptFile(file) ? "script" : undefined);

/** A file's icon, coloured by its type. */
export function FileIcon({ file }: { file: string }) {
  return (
    <span className="pv-ficon" data-type={typeOf(file)} aria-hidden>
      {createElement(plainFileIcon(file), { size: 13 })}
    </span>
  );
}

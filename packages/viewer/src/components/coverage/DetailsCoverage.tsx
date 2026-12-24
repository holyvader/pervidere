import type { GraphNode } from "@pervidere/schema";
import { ProgressBar } from "@pervidere/design-system";
import { IconCode, IconCoverage, IconDebug, IconPlay } from "@pervidere/design-system/icons";
import { type CoverageCounts, pct } from "@pervidere/schema/coverage";
import { useMemo } from "react";
import { ago, rowFor, sourceFor, useCoverage, useFileCoverage } from "../../lib/coverage.ts";
import { coverageLine, elementCoverage, folderCov, isFileLike } from "../../lib/coverageLens.ts";
import { runFiles, useNow, useRunCtx, useTests } from "../../lib/tests.ts";
import { fileView, packageOfFile, STATUS_WORD } from "../../lib/testsView.ts";
import { Section } from "../Section.tsx";
import { openMenu } from "../../lib/menuHost.ts";
import { canCoverPackage, openInCode, popoverRowMenu } from "../tests/testsMenu.tsx";
import { canDebugPackage, canRunPackage } from "../../lib/tests.ts";
import { detailsCoverageMenu, detailsRowMenu, openWithLens, testsOf } from "./coverageMenus.tsx";
import { MissingList } from "./MissingList.tsx";
import { countsText } from "../../lib/coverageView.ts";
import "./coverage.css";

const base = (f: string) => f.split("/").pop() ?? f;


/**
 * Details → "Tests & coverage" (F15): the element's test files with their last status and the test
 * bar's Run · Debug · Coverage, its numbers in the shown run, and what's missing in its lines. Shown
 * for an element whose file has tests or coverage, lens on or off.
 */
export function DetailsCoverage({ node }: { node: GraphNode }) {
  const info = useTests((s) => s.info);
  const summaries = useCoverage((s) => s.summaries);
  const file = node.filePath;
  const measured = node.kind !== "external" && node.kind !== "type" && node.kind !== "route" && !!rowFor(file, { summaries });
  const tests = useMemo(() => (info ? testsOf(file) : []), [info, file]);
  if (!measured && !tests.length) return null;
  return (
    <Section title="Tests & coverage">
      <div className="pv-covdetails" data-menu="" tabIndex={-1} aria-label="Tests & coverage" onContextMenu={(e) => openMenu(e, () => detailsCoverageMenu(file, node.id), "Tests & coverage")}>
        {tests.length > 0 && <DetailsTests file={file} />}
        {measured && <DetailsNumbers node={node} />}
      </div>
    </Section>
  );
}

function DetailsTests({ file }: { file: string }) {
  const info = useTests((s) => s.info);
  const c = useRunCtx();
  const tests = testsOf(file);
  const links = info?.links[file] ?? [];
  const busy = c.run?.status === "running";
  const pkg = tests[0] ? packageOfFile(info, tests[0]) : undefined;
  const files = tests.map((t) => t.file);
  return (
    <div className="pv-covdetails__tests">
      <div className="pv-covdetails__head">{links[0]?.by === "import" ? "Tested by" : "Tests"}</div>
      <ul className="pv-covdetails__links">
        {tests.map((t) => {
          const st = fileView(t, c).status;
          return (
            <li key={t.file}>
              <button type="button" className="pv-covdetails__link" data-menu="" title={t.file} onClick={() => openInCode(t.file)} onContextMenu={(e) => openMenu(e, () => popoverRowMenu(t), base(t.file))}>
                {base(t.file)}
              </button>
              <span className="pv-covdetails__dim" data-st={st}>
                {STATUS_WORD[st]}
              </span>
            </li>
          );
        })}
      </ul>
      <div className="pv-covdetails__actions">
        <button type="button" className="pv-testbar__btn" data-act="details-run" disabled={busy || !pkg || !canRunPackage(pkg.dir)} onClick={() => void runFiles(files)}>
          <IconPlay size={12} /> Run
        </button>
        <button type="button" className="pv-testbar__btn" data-act="details-debug" disabled={busy || !pkg || !canDebugPackage(pkg.dir)} onClick={() => void runFiles(files, "debug")}>
          <IconDebug size={12} /> Debug
        </button>
        <button type="button" className="pv-testbar__btn" data-act="details-coverage" disabled={busy || !pkg || !canCoverPackage(pkg.dir)} onClick={() => void runFiles(files, "coverage")}>
          <IconCoverage size={12} /> Coverage
        </button>
      </div>
    </div>
  );
}

function Meter({ label, c, file }: { label: string; c: CoverageCounts; file: string }) {
  const text = `${label} ${countsText(c)}`;
  return (
    <div className="pv-covdetails__row" data-menu="" tabIndex={-1} onContextMenu={(e) => (e.stopPropagation(), openMenu(e, () => detailsRowMenu(text, file), label))}>
      <span className="pv-covdetails__label">{label}</span>
      <span className="pv-covdetails__value">{countsText(c)}</span>
      <ProgressBar value={pct(c) ?? 0} colorPalette="coverage.covered" label={text} />
    </div>
  );
}

function DetailsNumbers({ node }: { node: GraphNode }) {
  const summaries = useCoverage((s) => s.summaries);
  const fc = useFileCoverage(node.filePath);
  const now = useNow();
  const row = rowFor(node.filePath, { summaries });
  const src = sourceFor(node.filePath, { summaries });
  const cov = elementCoverage(node, row, fc);
  const fileLike = isFileLike(node);
  const range = useMemo<[number, number] | undefined>(() => (!fileLike && node.loc ? [node.loc.line, node.endLine ?? node.loc.line] : undefined), [fileLike, node.loc, node.endLine]);
  if (!row) return null;
  if (!cov) return <div className="pv-covdetails__dim">{fc === undefined ? "Reading coverage…" : "No statements of its own in this run."}</div>;
  const t = cov.totals;
  const extra = cov.entered !== undefined ? `Entered ${cov.entered}×` : undefined;
  return (
    <div className="pv-covdetails__numbers">
      <div className="pv-covdetails__head">Coverage</div>
      <Meter label="Statements" c={t.statements} file={node.filePath} />
      {t.branches ? <Meter label="Branches" c={t.branches} file={node.filePath} /> : <div className="pv-covdetails__dim">Branches: not reported by bun</div>}
      {extra ? (
        <div className="pv-covdetails__row" data-menu="" tabIndex={-1} onContextMenu={(e) => (e.stopPropagation(), openMenu(e, () => detailsRowMenu(extra, node.filePath), "Entered"))}>
          <span className="pv-covdetails__label">{extra}</span>
        </div>
      ) : (
        <Meter label="Functions" c={t.functions} file={node.filePath} />
      )}
      {src && (
        <div className="pv-covdetails__dim">
          {src.snapshot.scope.label.startsWith("from ") ? src.snapshot.scope.label : `from ${src.snapshot.scope.label}`} · {ago(src.snapshot.at, now)}
          {cov.stale || fc?.stale ? " · partly from before your edits" : ""}
        </div>
      )}
      {fc && (
        <>
          <div className="pv-covdetails__head">What's missing</div>
          <MissingList file={node.filePath} fc={fc} range={range} go={(line) => openInCode(node.filePath, line)} inline />
        </>
      )}
      <button type="button" className="pv-covdetails__lens" onClick={() => openWithLens(node.id)}>
        <IconCode size={12} /> Show in Code with the lens
      </button>
    </div>
  );
}

/** A folder's Details (F15): its measured files' numbers summed, the rollup rows only. */
export function FolderCoverage({ path }: { path: string }) {
  const summaries = useCoverage((s) => s.summaries);
  const cov = useMemo(() => folderCov(Object.values(summaries).flatMap((s) => s.files).filter((r) => r.file.startsWith(path ? `${path}/` : ""))), [summaries, path]);
  if (!cov) return null;
  const t = cov.totals;
  return (
    <Section title="Coverage">
      <div className="pv-covdetails" data-menu="" tabIndex={-1} aria-label="Coverage" onContextMenu={(e) => openMenu(e, () => detailsRowMenu(`${path}: ${coverageLine(cov)}`, path), "Coverage")}>
        <Meter label="Statements" c={t.statements} file={path} />
        {t.branches && <Meter label="Branches" c={t.branches} file={path} />}
        <Meter label="Functions" c={t.functions} file={path} />
      </div>
    </Section>
  );
}

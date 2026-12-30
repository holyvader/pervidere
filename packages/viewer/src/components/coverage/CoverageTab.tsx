import { EmptyState, ProgressBar, FilterChoices, FilterField, FilterRow, Tooltip } from "@pervidere/design-system";
import { IconCode, IconCoverage, IconPlay } from "@pervidere/design-system/icons";
import { addTotals, type CoverageCounts, type CoverageSummaryRow, missingOf, missingWords, pct, pctText } from "@pervidere/schema/coverage";
import { isTestFile } from "@pervidere/schema/tests";
import { Fragment, type KeyboardEvent, useMemo, useState } from "react";
import { fileCoverageOf, shownSummaries, useCoverage, useFileCoverage } from "../../lib/coverage.ts";
import { filePatch, useChangedFiles } from "../../lib/coverageChanged.ts";
import { stateOfTotals } from "../../lib/coverageLens.ts";
import { readSetting, writeSetting } from "../../lib/settings.ts";
import { runAll, useTests } from "../../lib/tests.ts";
import { useExplorer } from "../../store.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { openInCode } from "../tests/testsMenu.tsx";
import { CovGlyph } from "./CovGlyph.tsx";
import { ProviderCallout, RunPicker } from "./CoverageBar.tsx";
import { coverageAreaMenu, coverageHeaderMenu, coverageRowMenu, metersMenu, notMeasuredMenu, openWithLens, SORT_LABEL } from "./coverageMenus.tsx";
import { MissingList } from "./MissingList.tsx";
import { compareWithEntries } from "./compareWith.tsx";
import { openMenuBelow } from "../../lib/menuHost.ts";
import { DEFAULT_SORT, type Sort, SORT_KEY, sortRows, topAndRest, type SortKey } from "../../lib/coverageView.ts";
import "./coverage.css";

/*
 * The Tests workspace's Coverage tab (F8): the shown run, four meters, a table of files sortable by
 * any column (default: Branches ascending, worst first; files with nothing missing sink), a row
 * expands to What's missing. The provider callout when coverage can't run.
 */



const cell = (c: CoverageCounts | null) => (c ? pctText(c) : "–");

function Meter({ label, c }: { label: string; c: CoverageCounts | null }) {
  return (
    <div className="pv-covtab__meter" data-meter={label}>
      <div className="pv-covtab__meter-row">
        <span>{label}</span>
        <span>{c ? `${c.covered} / ${c.total} · ${pctText(c)}%` : "not reported"}</span>
      </div>
      <ProgressBar value={pct(c) ?? 0} colorPalette="coverage.covered" label={`${label} ${pctText(c)}%`} />
    </div>
  );
}

function Expanded({ row }: { row: CoverageSummaryRow }) {
  const fc = useFileCoverage(row.file);
  return (
    <tr className="pv-covtab__expand">
      <td colSpan={7}>
        {fc ? (
          <div className="pv-covtab__expand-grid">
            <MissingList file={row.file} fc={fc} go={(line) => openInCode(row.file, line)} inline />
          </div>
        ) : (
          <span className="pv-covmiss__empty">{fc === null ? "Not in this run." : "Reading…"}</span>
        )}
        <button type="button" className="pv-covbar__btn" data-outline="" onClick={() => openWithLens(row.file)}>
          <IconCode size={12} /> Open with the lens
        </button>
      </td>
    </tr>
  );
}

export function CoverageTab() {
  const summaries = useCoverage((s) => s.summaries);
  const callout = useCoverage((s) => s.callout);
  const running = useTests((s) => s.run?.status === "running" || !!s.starting);
  const canCover = useTests((s) => !!s.info?.packages.some((p) => p.state === "ready" && p.can.coverage));
  const snapshot = useExplorer((s) => s.snapshot);
  const [sort, setSortState] = useState<Sort>(() => readSetting<Sort>(SORT_KEY, DEFAULT_SORT));
  const setSort = (s: Sort | undefined) => {
    setSortState(s ?? DEFAULT_SORT);
    writeSetting(SORT_KEY, s);
  };
  const [filter, setFilter] = useState("");
  // Changed lines (F17): "Changed files only", on by default in that mode (no key: a view of the mode)
  const changedMode = useCoverage((s) => s.mode === "changed");
  const changedFiles = useChangedFiles();
  const covFiles = useCoverage((s) => s.files);
  const [changedOnlySet, setChangedOnly] = useState<{ mode: boolean; on: boolean }>({ mode: changedMode, on: changedMode });
  if (changedOnlySet.mode !== changedMode) setChangedOnly({ mode: changedMode, on: changedMode });
  const changedOnly = changedMode && changedOnlySet.on;
  const toggleChangedOnly = changedMode ? () => setChangedOnly({ mode: changedMode, on: !changedOnly }) : undefined;
  const notRun = useMemo(() => {
    const out = new Map<string, number>();
    if (!changedMode) return out;
    for (const [file, c] of Object.entries(changedFiles)) {
      const p = filePatch(fileCoverageOf(file, { summaries, files: covFiles }), c.added, c.text);
      out.set(file, p.never + p.partly);
    }
    return out;
  }, [changedMode, changedFiles, summaries, covFiles]);
  const [picked, setPicked] = useState<string>();
  const [open, setOpen] = useState<Record<string, true>>({});
  const list = shownSummaries({ summaries });
  const rows = useMemo(() => list.flatMap((x) => x.files), [list]);
  const total = list.length ? addTotals(list.map((x) => x.snapshot.total)) : undefined;
  const shownRows = useMemo(() => sortRows(rows.filter((r) => (!filter || r.file.toLowerCase().includes(filter.toLowerCase())) && (!changedOnly || notRun.has(r.file))), sort), [rows, sort, filter, changedOnly, notRun]);
  // the package's source files no test loaded (their paths, sorted by name)
  const notMeasured = useMemo(() => {
    if (!snapshot || !list.length) return [];
    const have = new Set(rows.map((r) => r.file));
    const dirs = list.map((x) => x.snapshot.package);
    return Object.values(snapshot.nodes)
      .filter((n) => n.kind === "module" && !n.asset && !n.missing && /\.[cm]?[jt]sx?$/.test(n.filePath) && !isTestFile(n.filePath) && !/\.d\.ts$/.test(n.filePath) && dirs.some((d) => !d || n.filePath.startsWith(`${d}/`)) && !have.has(n.filePath))
      .map((n) => n.filePath)
      .sort((a, b) => baseName(a).localeCompare(baseName(b)) || a.localeCompare(b));
  }, [snapshot, rows, list]);
  const runButton = (
    <button type="button" className="pv-covbar__btn" data-outline="" data-act="cov-tab-run" disabled={running || !canCover} onClick={() => void runAll("coverage")}>
      <IconPlay size={12} /> Run all with coverage
    </button>
  );
  if (!total)
    return (
      <div className="pv-covtab" data-testid="coverage-tab" onContextMenu={(e) => openMenu(e, coverageAreaMenu)}>
        {callout && <ProviderCallout c={callout} />}
        <div className="pv-covtab__empty" data-menu="" tabIndex={-1}>
          <EmptyState icon={<IconCoverage />} title="No coverage yet" description="Run the tests with coverage: statements, branches, functions and lines per file, and the lens in every view.">
            {runButton}
          </EmptyState>
        </div>
      </div>
    );
  const sortBy = (key: SortKey) => setSort({ key, desc: sort.key === key ? !sort.desc : false });
  const onRowKey = (e: KeyboardEvent<HTMLTableRowElement>, r: CoverageSummaryRow) => {
    if (e.key === "Enter") openWithLens(r.file);
    else if (e.key === "ArrowRight") setOpen({ ...open, [r.file]: true });
    else if (e.key === "ArrowLeft") setOpen(Object.fromEntries(Object.entries(open).filter(([k]) => k !== r.file)) as Record<string, true>);
    else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      const next = (e.key === "ArrowDown" ? e.currentTarget.nextElementSibling : e.currentTarget.previousElementSibling) as HTMLElement | null;
      const target = next?.matches("[data-row]") ? next : ((e.key === "ArrowDown" ? next?.nextElementSibling : next?.previousElementSibling) as HTMLElement | null);
      target?.focus();
    } else return;
    e.preventDefault();
  };
  return (
    <div className="pv-covtab" data-testid="coverage-tab" onContextMenu={(e) => openMenu(e, coverageAreaMenu)}>
      {callout && <ProviderCallout c={callout} />}
      <div className="pv-covtab__head">
        <RunPicker variant="tab" />
        {/* F18: compare the shown run with another (a dropdown: Compare with ▸'s entries) */}
        <button type="button" className="pv-covbar__btn" data-outline="" data-act="cov-tab-compare" aria-haspopup="menu" title="Compare this run with another: gained ▲ and lost ▼" onClick={(e) => openMenuBelow(e.currentTarget, compareWithEntries(), "Compare with")}>
          Compare ▾
        </button>
        <span className="pv-tests__spacer" />
        {runButton}
      </div>
      <FilterRow>
        <FilterField
          value={filter}
          onValueChange={setFilter}
          placeholder="Find a file"
          label="Filter files by path"
          active={changedOnly ? [{ label: "Changed files only" }] : []}
          onClearFilters={toggleChangedOnly}
          menu={
            toggleChangedOnly &&
            (() => (
              <FilterChoices
                label="Show"
                several
                choices={[{ value: "changed", label: "Changed files only", on: changedOnly, attrs: { "data-act": "cov-changed-only" }, onContextMenu: (e) => openMenu(e, () => coverageHeaderMenu(sort, setSort, { on: changedOnly, toggle: toggleChangedOnly })) }]}
                onPick={toggleChangedOnly}
              />
            ))
          }
        />
      </FilterRow>
      <div className="pv-covtab__meters" data-menu="" tabIndex={-1} onContextMenu={(e) => openMenu(e, () => metersMenu(list[0]!))}>
        <Meter label="Statements" c={total.statements} />
        <Meter label="Branches" c={total.branches} />
        <Meter label="Functions" c={total.functions} />
        <Meter label="Lines" c={total.lines} />
      </div>
      <table aria-label="Coverage by file">
        <colgroup>
          <col />
          <col style={{ width: 92 }} />
          <col style={{ width: 92 }} />
          <col style={{ width: 92 }} />
          <col style={{ width: 92 }} />
          <col style={{ width: 220 }} />
          {changedMode && <col style={{ width: 130 }} />}
        </colgroup>
        <thead onContextMenu={(e) => openMenu(e, () => coverageHeaderMenu(sort, setSort, toggleChangedOnly && { on: changedOnly, toggle: toggleChangedOnly }))}>
          <tr>
            {/* a button per header: Tab reaches it, Enter / Space sorts, ⇧F10 opens Sort by (m1) */}
            {(Object.keys(SORT_LABEL) as SortKey[]).map((k) => (
              <th key={k} aria-sort={sort.key === k ? (sort.desc ? "descending" : "ascending") : "none"}>
                <button type="button" className="pv-covtab__sort" data-menu="" data-sort={k} onClick={() => sortBy(k)}>
                  {SORT_LABEL[k]}
                  <span aria-hidden className="pv-covtab__sortmark">{sort.key === k ? (sort.desc ? " ▼" : " ▲") : ""}</span>
                </button>
              </th>
            ))}
            {changedMode && <th title="Changed lines that never ran or ran partly">Changed lines not run</th>}
          </tr>
        </thead>
        <tbody>
          {shownRows.map((r) => {
            const st = stateOfTotals(r);
            const expanded = !!open[r.file];
            return (
              <Fragment key={r.file}>
                <tr
                  data-row={r.file}
                  tabIndex={0}
                  data-menu=""
                  aria-selected={picked === r.file}
                  aria-expanded={expanded}
                  data-cov-row={st}
                  onClick={() => setPicked(r.file)}
                  onDoubleClick={() => openWithLens(r.file)}
                  onKeyDown={(e) => onRowKey(e, r)}
                  onContextMenu={(e) => openMenu(e, () => coverageRowMenu(r, missingLinesOf(r), () => openWithLens(r.file)), r.file.split("/").pop())}
                >
                  <td title={r.file}>
                    <span className="pv-covtab__file">
                      <button type="button" className="pv-tests__twisty" aria-label={expanded ? "Hide what's missing" : "Show what's missing"} onClick={(e) => (e.stopPropagation(), setOpen(expanded ? (Object.fromEntries(Object.entries(open).filter(([k]) => k !== r.file)) as Record<string, true>) : { ...open, [r.file]: true }))} style={{ all: "unset", cursor: "pointer", width: 12 }}>
                        {expanded ? "▾" : "▸"}
                      </button>
                      <CovGlyph state={st} />
                      {r.file}
                      {r.stale ? <span className="pv-covdetails__dim"> · from before your edits</span> : null}
                    </span>
                  </td>
                  <td className="num">{cell(r.statements)}</td>
                  <td className="num">{cell(r.branches)}</td>
                  <td className="num">{cell(r.functions)}</td>
                  <td className="num">{cell(r.lines)}</td>
                  <td>{r.missing ? missingWords(r.missing) : ""}</td>
                  {changedMode && <td className="num" data-act="cov-notrun">{notRun.get(r.file) ? `⚠ ${notRun.get(r.file)}` : notRun.has(r.file) ? "0" : ""}</td>}
                </tr>
                {expanded && <Expanded row={r} />}
              </Fragment>
            );
          })}
        </tbody>
      </table>
      {notMeasured.length > 0 && <NotMeasured paths={notMeasured} />}
    </div>
  );
}

const baseName = (p: string) => p.slice(p.lastIndexOf("/") + 1);
/** At most this many names in the tooltip of "+N more" (the rest: right-click → Copy list). */
const TIP_MAX = 60;

/**
 * The package's files no test loaded (T3): the first five names, then "+N more" with the rest in its
 * tooltip; right-click: Copy list / Copy paths.
 */
function NotMeasured({ paths }: { paths: string[] }) {
  const { top, rest } = topAndRest(paths, 5);
  const tip = rest.length ? (
    <span className="pv-covtab__tiplist">
      {rest.slice(0, TIP_MAX).map((p) => (
        <span key={p}>{baseName(p)}</span>
      ))}
      {rest.length > TIP_MAX && <span className="pv-covtab__tipmore">…and {rest.length - TIP_MAX} more (right-click: Copy list)</span>}
    </span>
  ) : null;
  return (
    <div className="pv-covtab__foot" data-act="cov-notmeasured" data-menu="" tabIndex={-1} title={rest.length ? undefined : paths.join("\n")} onContextMenu={(e) => openMenu(e, () => notMeasuredMenu(paths), `Not measured · ${paths.length}`)}>
      Not measured in this run ({paths.length}, no test loaded them): {top.map(baseName).join(", ")}
      {rest.length > 0 && (
        <Tooltip content={tip} placement="top">
          <span className="pv-covtab__more" tabIndex={0}>
            {" "}+{rest.length} more
          </span>
        </Tooltip>
      )}
    </div>
  );
}

/** The row's never-run lines (from the cached data when fetched; else none listed). */
function missingLinesOf(r: CoverageSummaryRow): number[] {
  const s = useCoverage.getState();
  const src = Object.values(s.summaries).find((x) => x.files.some((f) => f.file === r.file));
  const fc = src ? s.files[`${src.snapshot.id}|${r.file}`] : undefined;
  return fc ? missingOf(fc.data).lines : [];
}

import { ActionIconButton, FilterChoices, FilterField, FilterRow, PanelBar, Popover, TagChip } from "@pervidere/design-system";
import { IconCollapseAll, IconCoverage, IconDebug, IconPanelClose, IconPlay, IconRescan, IconStop } from "@pervidere/design-system/icons";
import type { TestFile, TestNode, TestPackage } from "@pervidere/schema/tests";
import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import { defaultPackage, fileKey, installRunner, loadTests, pickRow, pkgRowKey, runAll, runFailed, runFiles, runNodes, setTestsFilter, stopTests, toggleRow, useNow, usePausedSite, useRunCtx, useTests } from "../../lib/tests.ts";
import { rovingKey, countLeaves, dur, fileShown, fileView, filterNodes, filesOf, isStale, packageOfFile, packageShown, nodeStatus, type RunCtx, type Status, STATUS_WORD, type StatusFilter, shownPackages, summaryLine } from "../../lib/testsView.ts";
import { useExplorer } from "../../store.ts";
import { menuOn, openMenu } from "../../lib/menuHost.ts";
import { alsoChangedMenu, unlinkedMenu, bannerMenu, chipMenu, collapseAll, evidenceMenu, fileMenu, nodeMenu, openInCode, packageMenu, panelBarMenu, runnerMenu, treeAreaMenu } from "./testsMenu.tsx";
import "./tests.css";
import { SummaryText } from "./SummaryText.tsx";
import { StatusIcon } from "./StatusIcon.tsx";
import { WatchLine, WatchToggle } from "./WatchToggle.tsx";

/** Text that changes at most once a second while `busy` (the live region's calm budget, D9). */
function useCalm(text: string, busy: boolean): string {
  const [shown, setShown] = useState(text);
  const last = useRef(0);
  useEffect(() => {
    if (!busy) return;
    const wait = Math.max(0, 1000 - (Date.now() - last.current));
    const t = setTimeout(() => {
      last.current = Date.now();
      setShown(text);
    }, wait);
    return () => clearTimeout(t);
  }, [text, busy]);
  return busy ? shown : text;
}

const runnerLabel = (p: TestPackage) => (p.runner === "fake" ? `fake runner · ${p.name ?? (p.dir || "project")}` : `${p.runner}${p.version ? ` ${p.version}` : ""}`);

/** The Tests side panel (F4, design §2.2): toolbar, filter, the summary line, the tree. */
export function TestsSidePanel() {
  const info = useTests((s) => s.info);
  const loading = useTests((s) => s.loading);
  const error = useTests((s) => s.error);
  const filter = useTests((s) => s.filter);
  const folded = useTests((s) => s.folded);
  const picked = useTests((s) => s.picked);
  const starting = useTests((s) => s.starting);
  const setupFor = useTests((s) => s.setupFor);
  const c = useRunCtx();
  const paused = usePausedSite();
  const busy = c.run?.status === "running" || !!starting;
  const now = useNow();
  useEffect(() => {
    if (!info && !loading) void loadTests();
  }, [info, loading]);

  const packages = shownPackages(info);
  const ready = packages.filter((p) => p.state === "ready");
  const defaultDir = defaultPackage();
  const chip = ready.find((p) => p.dir === defaultDir) ?? ready[0];
  const allFiles = useMemo(() => info?.files ?? [], [info]);
  const counts = useMemo(() => countLeaves(allFiles, c), [allFiles, c]);
  const summary = useCalm(summaryLine(c.run, c, now, paused), busy);
  const anyFailed = counts.failed > 0 || Object.values(c.fileResults).some((f) => f.status === "failed" && f.errors?.length);
  const setupPkg = setupFor !== undefined ? info?.packages.find((p) => pkgRowKey(p) === setupFor) : undefined;

  // the visible rows, in order (keyboard moves through them)
  const rows: { key: string; level: number; el: (tab: boolean) => React.ReactNode }[] = [];
  // a package row only when there are 2 or more (spec F4, impl review N6); one that can't run keeps its row (its why, Install)
  const lone = packages.length === 1 && packages[0]!.state === "ready";
  for (const p of packages) {
    const key = pkgRowKey(p);
    const files = filesOf(info, p);
    const open = lone || !folded[key];
    const shownFiles = files.map((f) => ({ f, fv: fileView(f, c) })).filter(({ f, fv }) => fileShown(fv, f.file, c, filter));
    if (!packageShown(p, shownFiles.length, filter)) continue;
    const pStatus: Status = p.state !== "ready" ? "notrun" : rollupOf(shownFiles.map((x) => x.fv.status));
    if (!lone) rows.push({ key, level: 1, el: (tab) => <PackageRow key={key} p={p} status={pStatus} open={open} picked={picked === key} tab={tab} count={files.length} /> });
    if (!open || p.state !== "ready") continue;
    for (const { f, fv } of shownFiles) {
      const fk = fileKey(f.file);
      const fOpen = !folded[fk];
      const stale = isStale(f, c);
      const fLevel = lone ? 1 : 2;
      rows.push({ key: fk, level: fLevel, el: (tab) => <FileRow key={fk} f={f} pkg={p} level={fLevel} status={fv.status} open={fOpen} picked={picked === fk} tab={tab} stale={stale} paused={!!paused} /> });
      if (!fOpen) continue;
      const nodes = filter.text || filter.status ? filterNodes(fv.nodes, f.file, c, filter) : fv.nodes;
      const walk = (list: readonly TestNode[], level: number) => {
        for (const n of list) {
          const nOpen = !folded[n.id];
          rows.push({ key: n.id, level, el: (tab) => <NodeRow key={n.id} f={f} n={n} level={level} c={c} open={nOpen} picked={picked === n.id} tab={tab} stale={stale} paused={!!paused} /> });
          if (n.children?.length && nOpen) walk(n.children, level + 1);
        }
      };
      walk(nodes, fLevel + 1);
    }
  }

  // one tab stop (S8): the picked row when it's shown, else the first, so the tree is reachable by keyboard
  const tabKey = rovingKey(rows.map((r) => r.key), picked);

  const onTreeKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const items = [...e.currentTarget.querySelectorAll<HTMLElement>("[role=treeitem]")];
    const i = items.indexOf(document.activeElement as HTMLElement);
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const next = items[Math.max(0, Math.min(items.length - 1, i + (e.key === "ArrowDown" ? 1 : -1)))];
      next?.focus();
      if (next?.dataset.key) pickRow(next.dataset.key);
    }
  };

  return (
    <>
      {/* the bar's label, gaps and Hide button (R3); data-menu: ⇧F10 on the Hide button */}
      <div style={{ display: "contents" }} data-menu="" data-testid="tests-panelbar" onContextMenu={menuOn(panelBarMenu)}>
      <PanelBar label="Tests">
        {/* the runner of the package Run all means; the others are in the tree (and their setup) */}
        {chip && (
          <span className="pv-tests__runner">
          <TagChip color="fg.muted" mono title={`${ready.map(runnerLabel).join(", ")}. Click for the setup.`} onClick={() => useTests.setState({ setupFor: pkgRowKey(chip) })} onContextMenu={(e) => openMenu(e, () => runnerMenu(chip))}>
            {runnerLabel(chip)}
            {ready.length > 1 ? ` +${ready.length - 1}` : ""}
          </TagChip>
          </span>
        )}
        <ActionIconButton label="Refresh tests" icon={<IconRescan />} size="2xs" color="fg.subtle" onClick={() => void loadTests(true)} />
        <ActionIconButton label="Collapse all" icon={<IconCollapseAll />} size="2xs" color="fg.subtle" onClick={collapseAll} />
        <ActionIconButton label="Hide the side panel" icon={<IconPanelClose />} size="2xs" color="fg.subtle" onClick={() => useExplorer.getState().setTreeOpen(false)} />
      </PanelBar>
      </div>
      {info?.fake && (
        <div className="pv-tests__banner" role="note" onContextMenu={menuOn(bannerMenu)}>
          Test runner: fake
        </div>
      )}
      <div className="pv-tests__toolbar" role="toolbar" aria-label="Tests" onContextMenu={menuOn(treeAreaMenu)}>
        <button type="button" className="pv-tests__btn" data-act="run-all" disabled={busy || !ready.length} title={busy ? "A run is in progress" : "Run all"} onClick={() => void runAll()}>
          <IconPlay size={13} /> Run all
        </button>
        <button type="button" className="pv-tests__btn" data-act="run-failed" disabled={busy || !anyFailed} title={busy ? "A run is in progress" : "Run failed"} onClick={() => void runFailed()}>
          Run failed
        </button>
        <span className="pv-tests__spacer" />
        <ActionIconButton label="Run all with coverage" data-act="run-coverage" icon={<IconCoverage />} size="2xs" color="fg.muted" disabled={busy || !ready.some((p) => p.can.coverage)} onClick={() => void runAll("coverage")} />
        {/* watch mode (spec test-watch F3): the toggle and its ▾; what it does is said under the tools while it's on */}
        <WatchToggle />
        <ActionIconButton label="Stop" icon={<IconStop />} size="2xs" color={busy ? "tests.failed.fg" : "fg.subtle"} disabled={c.run?.status !== "running"} onClick={() => void stopTests()} />
      </div>
      <WatchLine />
      <FilterRow onContextMenu={(e) => !(e.target as HTMLElement).closest("input, button") && openMenu(e, treeAreaMenu)}>
        <FilterField
          value={filter.text}
          onValueChange={(text) => setTestsFilter({ ...filter, text })}
          placeholder="Find a test or file"
          label="Filter tests and files"
          active={filter.status ? [{ label: STATUS_NAME[filter.status], color: STATUS_COLOR[filter.status] }] : []}
          onClearFilters={() => setTestsFilter({ ...filter, status: undefined })}
          menu={(close) => (
            <FilterChoices
              label="Show"
              title="Show only"
              choices={(Object.keys(STATUS_NAME) as StatusFilter[]).map((st) => {
                const count = st === "skipped" ? counts.skipped + counts.todo : counts[st];
                return { value: st, label: STATUS_NAME[st], on: filter.status === st, count, color: count ? STATUS_COLOR[st] : undefined, attrs: { "data-st": st }, onContextMenu: (e) => openMenu(e, () => chipMenu(st)) };
              })}
              onPick={(st) => (setTestsFilter({ ...filter, status: filter.status === st ? undefined : (st as StatusFilter) }), close())}
            />
          )}
        />
      </FilterRow>
      <div className="pv-tests__summary" aria-live="polite" data-st={c.run?.status} data-menu="" tabIndex={-1} onContextMenu={menuOn(treeAreaMenu)}>
        <SummaryText text={summary} />
      </div>
      <ChangedNote />
      <div
        className="pv-tests__tree"
        role="tree"
        aria-label="Tests"
        onKeyDown={onTreeKey}
        onContextMenu={(e) => {
          if ((e.target as HTMLElement).closest("[role=treeitem]")) return;
          openMenu(e, treeAreaMenu);
        }}
      >
        {error && <div className="pv-tests__empty">Couldn't read the tests: {error}</div>}
        {!error && info && !allFiles.length && (
          <div className="pv-tests__empty">
            <b>No test files yet</b>
            <span>Looked for *.test.* / *.spec.* / __tests__/</span>
          </div>
        )}
        {!info && !error && <div className="pv-tests__empty">Looking for tests…</div>}
        {rows.map((r) => r.el(r.key === tabKey))}
      </div>
      {setupPkg && <SetupPopover p={setupPkg} onClose={() => useTests.setState({ setupFor: undefined })} />}
    </>
  );
}

const STATUS_NAME: Record<StatusFilter, string> = { failed: "Failed", passed: "Passed", skipped: "Skipped", notrun: "Not run" };
const STATUS_COLOR: Partial<Record<StatusFilter, string>> = { failed: "tests.failed.fg", passed: "tests.passed.fg", skipped: "tests.skipped.fg" };

function rollupOf(list: Status[]): Status {
  if (!list.length) return "notrun";
  if (list.includes("failed") || list.includes("error")) return "failed";
  if (list.includes("running")) return "running";
  if (list.includes("passed")) return "passed";
  if (list.every((s) => s === "skipped" || s === "todo")) return "skipped";
  return "notrun";
}

function rowKeys(e: KeyboardEvent<HTMLElement>, key: string, act: { run: () => void; open: () => void; toggle?: (open?: boolean) => void }) {
  if ((e.metaKey || e.ctrlKey) && e.key === "Enter") return (e.preventDefault(), act.run());
  if (e.key === "F4" || e.key === "Enter") return (e.preventDefault(), e.key === "Enter" ? pickRow(key) : act.open());
  if (e.key === "ArrowRight" && act.toggle) return (e.preventDefault(), act.toggle(true));
  if (e.key === "ArrowLeft" && act.toggle) return (e.preventDefault(), act.toggle(false));
}

function PackageRow({ p, status, open, picked, tab, count }: { p: TestPackage; status: Status; open: boolean; picked: boolean; tab: boolean; count: number }) {
  const key = pkgRowKey(p);
  const name = p.name ?? (p.dir || "project");
  if (p.state !== "ready")
    return (
      <div className="pv-tests__row" data-key={key} data-dim="" role="treeitem" aria-level={1} aria-selected={picked} tabIndex={tab ? 0 : -1} data-menu="" style={{ paddingLeft: 6 }} onClick={() => pickRow(key)} onContextMenu={(e) => openMenu(e, () => packageMenu(p), name)}>
        <span className="pv-tests__name">{name}</span>
        <span className="pv-tests__why">{p.why}</span>
        {p.state === "notInstalled" && (
          <button type="button" className="pv-tests__link" data-act="row-install" onClick={(e) => (e.stopPropagation(), installRunner())}>
            Install
          </button>
        )}
      </div>
    );
  return (
    <div
      className="pv-tests__row"
      data-key={key}
      data-kind="package"
      role="treeitem"
      aria-level={1}
      aria-expanded={open}
      aria-selected={picked}
      aria-label={`${name}, ${STATUS_WORD[status]}`}
      tabIndex={tab ? 0 : -1}
      data-menu=""
      style={{ paddingLeft: 6 }}
      onClick={() => pickRow(key)}
      onKeyDown={(e) => rowKeys(e, key, { run: () => void runAll("run", p.dir), open: () => openInCode(p.dir ? `${p.dir}/package.json` : "package.json"), toggle: (o) => toggleRow(key, o) })}
      onContextMenu={(e) => openMenu(e, () => packageMenu(p), name)}
    >
      <Twisty open={open} onClick={() => toggleRow(key)} />
      <StatusIcon status={status} />
      <span className="pv-tests__name pv-tests__pkg">{name}</span>
      <span className="pv-tests__dim">{count} {count === 1 ? "file" : "files"}</span>
      <RowActions run={() => void runAll("run", p.dir)} debug={p.can.debug ? () => void runAll("debug", p.dir) : undefined} what={name} />
    </div>
  );
}

function FileRow({ f, pkg, level, status, open, picked, tab, stale, paused }: { f: TestFile; pkg: TestPackage; level: number; status: Status; open: boolean; picked: boolean; tab: boolean; stale: boolean; paused: boolean }) {
  const key = fileKey(f.file);
  const rel = pkg.dir ? f.file.slice(pkg.dir.length + 1) : f.file;
  const cut = rel.lastIndexOf("/");
  const fr = useTests((s) => s.fileResults[f.file]);
  return (
    <div
      className="pv-tests__row"
      data-key={key}
      data-kind="file"
      data-file={f.file}
      role="treeitem"
      aria-level={level}
      aria-expanded={f.nodes.length ? open : undefined}
      aria-selected={picked}
      aria-label={`${rel}, ${STATUS_WORD[status]}`}
      tabIndex={tab ? 0 : -1}
      data-menu=""
      style={{ paddingLeft: 6 + (level - 1) * 16 }}
      onClick={() => pickRow(key)}
      onDoubleClick={() => openInCode(f.file)}
      onKeyDown={(e) => rowKeys(e, key, { run: () => void runFiles([f.file]), open: () => openInCode(f.file), toggle: (o) => toggleRow(key, o) })}
      onContextMenu={(e) => openMenu(e, () => fileMenu(f), f.file)}
    >
      {f.nodes.length ? <Twisty open={open} onClick={() => toggleRow(key)} /> : <span className="pv-tests__twisty" />}
      <StatusIcon status={status} stale={stale} paused={paused} />
      <span className="pv-tests__name">
        {cut >= 0 && <span className="pv-tests__dim">{rel.slice(0, cut + 1)}</span>}
        {rel.slice(cut + 1)}
      </span>
      {f.parseError && <span className="pv-tests__why" title={f.parseError}>can't be read</span>}
      <span className="pv-tests__dur">{fr?.durationMs !== undefined ? dur(fr.durationMs) : ""}</span>
      <RowActions run={() => void runFiles([f.file])} debug={pkg.can.debug ? () => void runFiles([f.file], "debug") : undefined} what={rel} />
    </div>
  );
}

function NodeRow({ f, n, level, c, open, picked, tab, stale, paused }: { f: TestFile; n: TestNode; level: number; c: RunCtx; open: boolean; picked: boolean; tab: boolean; stale: boolean; paused: boolean }) {
  const status = nodeStatus(n, f.file, c);
  const r = c.results[n.id];
  const pkg = useTests((s) => packageOfFile(s.info, f));
  const label = `${n.title}, ${STATUS_WORD[status]}${r?.durationMs !== undefined ? `, ${dur(r.durationMs)}` : ""}`;
  return (
    <div
      className="pv-tests__row"
      data-key={n.id}
      data-kind={n.kind}
      role="treeitem"
      aria-level={level}
      aria-expanded={n.children?.length ? open : undefined}
      aria-selected={picked}
      aria-label={label}
      tabIndex={tab ? 0 : -1}
      data-menu=""
      style={{ paddingLeft: 6 + (level - 1) * 16 }}
      onClick={() => pickRow(n.id)}
      onDoubleClick={() => openInCode(f.file, n.line)}
      onKeyDown={(e) => rowKeys(e, n.id, { run: () => void runNodes([n.id]), open: () => openInCode(f.file, n.line), ...(n.children?.length ? { toggle: (o?: boolean) => toggleRow(n.id, o) } : {}) })}
      onContextMenu={(e) => openMenu(e, () => nodeMenu(f, n, r), n.title)}
    >
      {n.children?.length ? <Twisty open={open} onClick={() => toggleRow(n.id)} /> : <span className="pv-tests__twisty" />}
      <StatusIcon status={status} stale={stale} paused={paused} />
      <span className="pv-tests__name" data-mode={n.mode}>
        {n.title}
      </span>
      <span className="pv-tests__dur" data-slow={(r?.durationMs ?? 0) >= 300 || undefined}>
        {r?.durationMs !== undefined ? dur(r.durationMs) : ""}
      </span>
      <RowActions run={() => void runNodes([n.id])} debug={pkg?.can.debug ? () => void runNodes([n.id], "debug") : undefined} what={n.title} />
    </div>
  );
}

function Twisty({ open, onClick }: { open: boolean; onClick: () => void }) {
  return (
    <span
      className="pv-tests__twisty"
      data-open={open || undefined}
      aria-hidden
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
    >
      ›
    </span>
  );
}

function RowActions({ run, debug, what }: { run: () => void; debug?: () => void; what: string }) {
  const busy = useTests((s) => s.run?.status === "running" || !!s.starting);
  return (
    <span className="pv-tests__acts" onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
      <ActionIconButton label={busy ? "A run is in progress" : `Run ${what}`} tooltip="native" icon={<IconPlay />} size="2xs" color="tests.passed.fg" disabled={busy} onClick={run} />
      {debug && <ActionIconButton label={busy ? "A run is in progress" : `Debug ${what}`} tooltip="native" icon={<IconDebug />} size="2xs" color="fg.subtle" disabled={busy} onClick={debug} />}
    </span>
  );
}

/** Setup: the runner, why we think so, the config carried, what isn't (F1). */
function SetupPopover({ p, onClose }: { p: TestPackage; onClose: () => void }) {
  const name = p.name ?? (p.dir || "project");
  return (
    <Popover open onOpenChange={(o) => !o && onClose()} at={{ x: 260, y: 90 }} label={`Test setup of ${name}`} width="380px">
      <div className="pv-tests__setup" data-menu="" tabIndex={-1} onContextMenu={(e) => openMenu(e, () => evidenceMenu(p))}>
        <div className="pv-tests__setup-title">
          {name} · {runnerLabel(p)}
        </div>
        {p.why && <div className="pv-tests__why">{p.why}</div>}
        <div className="pv-tests__setup-h">Found by</div>
        {p.evidence.map((line) => (
          <div key={line} className="pv-tests__setup-line" onContextMenu={(e) => (e.stopPropagation(), openMenu(e, () => evidenceMenu(p, line)))}>
            {line}
          </div>
        ))}
        {p.config && (
          <>
            <div className="pv-tests__setup-h">Config</div>
            <div className="pv-tests__setup-line">{p.config}</div>
          </>
        )}
        {p.notCarried?.length ? (
          <>
            <div className="pv-tests__setup-h">Not carried from the script</div>
            <div className="pv-tests__setup-line">{p.notCarried.join(" ")}</div>
          </>
        ) : null}
        {p.state === "notInstalled" && (
          <div className="pv-tests__setup-line">
            <button type="button" className="pv-tests__btn" data-act="setup-install" onClick={() => installRunner()}>
              Install
            </button>{" "}
            runs the folder's install in the Scripts console; the tests are read again when it ends.
          </div>
        )}
      </div>
    </Popover>
  );
}

/**
 * After "Run tests for my changes" (F17): the other packages the changes touch ("Also changed: lcov ·
 * Run", a run each, never started by itself) and the changed files no test is linked to. Each has its
 * menu (A42).
 */
function ChangedNote() {
  const note = useTests((s) => s.changedNote);
  const busy = useTests((s) => s.run?.status === "running" || !!s.starting);
  if (!note || (!note.more.length && !note.unlinked.length)) return null;
  const n = note.unlinked.length;
  return (
    <div className="pv-tests__changed">
      {note.more.map((pkg) => (
        <span key={pkg} className="pv-tests__changed-row" data-menu="" tabIndex={-1} data-act="also-changed" onContextMenu={menuOn(() => alsoChangedMenu(pkg))}>
          Also changed: <code>{pkg.split("/").pop() || pkg}</code> ·{" "}
          <button type="button" className="pv-tests__link" disabled={busy} onClick={() => void runAll("run", pkg)}>
            Run
          </button>
        </span>
      ))}
      {n > 0 && (
        <span className="pv-tests__changed-row" data-menu="" tabIndex={-1} data-act="no-linked" onContextMenu={menuOn(() => unlinkedMenu(note.unlinked))}>
          {n} changed {n === 1 ? "file has" : "files have"} no linked test:{" "}
          {note.unlinked.map((f, i) => (
            <span key={f}>
              {i > 0 && ", "}
              <button type="button" className="pv-tests__link" title={`Open ${f} in Code`} onClick={() => openInCode(f)}>
                {f.split("/").pop()}
              </button>
            </span>
          ))}
        </span>
      )}
    </div>
  );
}

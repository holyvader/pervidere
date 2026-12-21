import { Alert, Popover, SegmentedControl } from "@rae/design-system";
import { IconClose, IconCopy, IconCoverage, IconPlay, IconRestart } from "@rae/design-system/icons";
import { addTotals, type CoverageMode, patchLine, patchRuleLine, pctText } from "@rae/schema/coverage";
import { useState } from "react";
import { ago, gitLabel, type ProviderCallout as Callout, setCoverageMode, showSnapshot, shownSummaries, useCoverage, useFileCoverage } from "../../lib/coverage.ts";
import { runAll, useNow, useTests } from "../../lib/tests.ts";
import { useExplorer } from "../../store.ts";
import { copyText } from "../menus/elementMenu.tsx";
import { openMenu } from "../menus/menuHost.ts";
import { CovGlyph } from "./CovGlyph.tsx";
import { openInCode } from "../tests/testsMenu.tsx";
import { calloutMenu, coverageAreaMenu, coverageBarMenu, legendHelpMenu, legendKeyMenu, runAgain, runPickerRowMenu } from "./coverageMenus.tsx";
import { MissingList } from "./MissingList.tsx";
import { LEGEND_KEYS, LEGEND_NOTES, LEGEND_UNMARKED, lensModes, runLabel } from "../../lib/coverageView.ts";
import { totalPatch, useChangedFiles, useChangedLines } from "../../lib/coverageChanged.ts";
import { SPLIT_LABEL } from "../../lib/coverageSplit.ts";
import { followInView } from "../views/follow.ts";
import { openMenuBelow, sideBySideEntries } from "./coverageMenus.tsx";
import { setCoverageSync } from "../../lib/coverage.ts";
import { compareWithEntries } from "./compareWith.tsx";
import "./coverage.css";

/** A legend swatch (T2): a piece of a code line, its background and its gutter strip, as the editor draws them. */
function Swatch({ state }: { state: (typeof LEGEND_KEYS)[number]["state"] }) {
  return (
    <span className="rae-cov-swatch" data-cov={state} aria-hidden>
      <span className="rae-cov-strip" data-cov={state} />
    </span>
  );
}

/** The legend's rows (the ? popover): swatch + word + what it means. */
function LegendRows() {
  return (
    <div className="rae-covbar__keys" role="list" aria-label="What the backgrounds under the code mean">
      {LEGEND_KEYS.map((k) => (
        <div key={k.state} className="rae-covbar__keyrow" role="listitem" data-legend={k.state} data-menu="" tabIndex={-1} onContextMenu={(e) => openMenu(e, () => legendKeyMenu(k.meaning))}>
          <Swatch state={k.state} />
          <span>
            <b>{k.word}</b> {k.meaning.slice(k.meaning.indexOf(":") + 1).trim()}
          </span>
        </div>
      ))}
      <div className="rae-covbar__keyrow" role="listitem" data-legend="unmarked" data-menu="" tabIndex={-1} onContextMenu={(e) => openMenu(e, () => legendKeyMenu(LEGEND_UNMARKED))}>
        <span className="rae-cov-swatch" aria-hidden />
        <span>{LEGEND_UNMARKED}</span>
      </div>
    </div>
  );
}

/** The run picker (F11): which run each package's marks come from. */
export function RunPicker({ variant = "bar" }: { variant?: "bar" | "tab" }) {
  const [open, setOpen] = useState(false);
  const snapshots = useCoverage((s) => s.snapshots);
  const summaries = useCoverage((s) => s.summaries);
  const now = useNow();
  const list = Object.values(summaries).sort((a, b) => b.snapshot.at - a.snapshot.at);
  const shownIds = new Set(list.map((x) => x.snapshot.id));
  const git = list.length === 1 ? gitLabel(list[0]!.snapshot) : "";
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      label="Coverage runs"
      width="360px"
      placement="bottom-start"
      trigger={
        <button type="button" className="rae-covbar__btn" data-act="cov-runs" data-outline={variant === "tab" ? "" : undefined} title="Which run the marks come from" onClick={() => setOpen(!open)}>
          {runLabel(list, now)}
          {variant === "tab" && git ? ` · ${git}` : ""} ▾
        </button>
      }
    >
      <div className="rae-covpick" role="list" style={{ padding: 6, maxHeight: 360, overflowY: "auto" }} onContextMenu={(e) => openMenu(e, coverageAreaMenu)}>
        {!snapshots.length && <div className="rae-covmiss__empty">No coverage runs kept yet.</div>}
        {snapshots.map((s) => (
          <button
            key={s.id}
            type="button"
            role="listitem"
            className="rae-covpick__row"
            data-menu=""
            aria-current={shownIds.has(s.id)}
            onClick={() => {
              setOpen(false);
              void showSnapshot(s.id, true);
            }}
            onContextMenu={(e) => openMenu(e, () => runPickerRowMenu(s, shownIds.has(s.id)))}
          >
            <span>
              {s.pinned ? `★ ${s.pinned} · ` : ""}
              {s.scope.label}
            </span>
            <span className="rae-covpick__sub">
              {ago(s.at, now)}
              {gitLabel(s) ? ` · ${gitLabel(s)}` : ""} · Statements {pctText(s.total.statements)}% · Branches {s.total.branches ? `${pctText(s.total.branches)}%` : "–"}
            </span>
          </button>
        ))}
      </div>
    </Popover>
  );
}

/** "Coverage needs @vitest/coverage-v8, which isn't installed in packages/nocov." + the command (F8, A21). */
export function ProviderCallout({ c }: { c: Callout }) {
  return (
    <div className="rae-covcallout" data-menu="" tabIndex={-1} role="note" aria-label="Coverage can't run" onContextMenu={(e) => openMenu(e, () => calloutMenu(c))}>
      <Alert status="warning" title={<>Coverage needs <code>{c.provider}</code>, which isn't installed {c.package ? <>in <code>{c.package}</code></> : "in this project"}.</>}>
        <span style={{ display: "inline-flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <code data-act="cov-install">{c.install}</code>
          <button type="button" className="rae-covbar__btn" data-outline="" data-act="cov-copy-command" onClick={() => copyText(c.install, "the command")}>
            <IconCopy size={12} /> Copy command
          </button>
          <span>Then press Coverage again.</span>
        </span>
      </Alert>
    </div>
  );
}

function LegendHelp() {
  const [open, setOpen] = useState(false);
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      label="Coverage legend"
      width="340px"
      trigger={
        <button type="button" className="rae-covbar__btn rae-covbar__q" data-act="cov-legend-help" aria-label="What the colours mean" title="What the backgrounds under the code mean" onClick={() => setOpen(!open)}>
          ?
        </button>
      }
    >
      <div className="rae-covbar__help" style={{ padding: 10 }}>
        <LegendRows />
        {LEGEND_NOTES.map((n) => (
          <p key={n} data-menu="" tabIndex={-1} onContextMenu={(e) => openMenu(e, () => legendHelpMenu(n))}>
            {n}
          </p>
        ))}
      </div>
    </Popover>
  );
}

/**
 * The Coverage bar (F12, design §2.6): under the Git bar while the lens is on, in every view. Which run,
 * its totals, the legend, the switch, Run again and ✕. One right-click region (`data-menu`).
 */
export function CoverageBar() {
  const mode = useCoverage((s) => s.mode);
  const summaries = useCoverage((s) => s.summaries);
  const callout = useCoverage((s) => s.callout);
  const project = useExplorer((s) => !!s.snapshot);
  const running = useTests((s) => s.run?.status === "running" || !!s.starting);
  const canCover = useTests((s) => !!s.info?.packages.some((p) => p.state === "ready" && p.can.coverage));
  const reason = useChangedLines((s) => s.reason);
  const changedFiles = useChangedFiles();
  const cache = useCoverage((s) => s.files);
  const sync = useCoverage((s) => s.sync);
  const away = useCoverage((s) => s.away);
  if (mode === "off" || !project) return null;
  const list = shownSummaries({ summaries });
  const total = list.length ? addTotals(list.map((x) => x.snapshot.total)) : undefined;
  const patch = mode === "changed" && total ? totalPatch(changedFiles, { summaries, files: cache }) : undefined;
  return (
    <div className="rae-covbar" role="region" aria-label="Coverage" data-menu="" tabIndex={-1} onContextMenu={(e) => openMenu(e, coverageBarMenu, "Coverage")}>
      <span className="rae-covbar__title">
        <IconCoverage size={14} aria-hidden /> Coverage
      </span>
      <RunPicker />
      {callout ? (
        // the last coverage run couldn't run (F8): said here first, whatever an older run shows
        <span className="rae-covbar__note" role="note" aria-label="Coverage can't run" data-menu="" tabIndex={-1} onContextMenu={(e) => openMenu(e, () => calloutMenu(callout))}>
          Coverage needs <code>{callout.provider}</code>, which isn't installed {callout.package ? <>in <code>{callout.package}</code></> : "in this project"}.{" "}
          {callout.install && (
            <button type="button" className="rae-covbar__btn" data-outline="" data-act="cov-bar-copy-command" onClick={() => copyText(callout.install, "the command")}>
              <IconCopy size={12} /> Copy <code>{callout.install}</code>
            </button>
          )}
        </span>
      ) : mode === "changed" && reason ? (
        <span className="rae-covbar__note" role="note">
          {reason}
        </span>
      ) : patch ? (
        // Changed lines (F17): the patch line, the runner's rule in the tooltip
        <span className="rae-covbar__totals" data-act="cov-patch" title={patchRuleLine(patch)}>
          <b>{patchLine(patch).split(" · ")[0]}</b>
          {patch.never > 0 && (
            <>
              {" · "}
              <span className="rae-cov-risk">⚠</span> {patch.never} never ran
            </>
          )}
          {patch.partly > 0 && ` · ${patch.partly} partly`}
          {patch.ran > 0 && ` · ${patch.ran} ran`}
          {patch.stale > 0 && ` · ${patch.stale} not measured yet`}
        </span>
      ) : total ? (
        <span className="rae-covbar__totals" data-act="cov-totals">
          <span>
            Statements <b>{pctText(total.statements)}%</b>
          </span>
          ·
          <span>
            Branches <b>{total.branches ? `${pctText(total.branches)}%` : "–"}</b>
          </span>
          ·
          <span>
            Functions <b>{pctText(total.functions)}%</b>
          </span>
        </span>
      ) : (
        <>
          <span className="rae-covbar__note">No coverage yet</span>
          <button type="button" className="rae-covbar__btn" data-outline="" data-act="cov-run-all" disabled={running || !canCover} onClick={() => void runAll("coverage")}>
            <IconPlay size={12} /> Run all with coverage
          </button>
        </>
      )}
      <span className="rae-covbar__legend" aria-label="Legend: the backgrounds under the code">
        {LEGEND_KEYS.map((k) => (
          // the words fold away when the bar is narrow (a container query); the ? popover always has them
          <span key={k.state} className="rae-covbar__key" data-legend={k.state} title={k.meaning} data-menu="" tabIndex={-1} onContextMenu={(e) => openMenu(e, () => legendKeyMenu(k.meaning))}>
            <Swatch state={k.state} />
            <span className="rae-covbar__word">{k.word}</span>
          </span>
        ))}
        <LegendHelp />
      </span>
      <span className="rae-covbar__spacer" />
      {away && (
        // F16 AC 7: the focus isn't in the part shown: a plain one-action button (exempt from the menu rule, said in the PR)
        <button type="button" className="rae-covbar__btn" data-outline="" data-act="cov-away" onClick={() => (useCoverage.setState({ away: undefined }), away.view === "diagram" ? useExplorer.getState().addNodes([away.id], { focus: away.id }) : followInView(away.id))}>
          Show <code>{away.name}</code> in the {away.view === "diagram" ? "diagram" : "tree"}
        </button>
      )}
      <SegmentedControl label="Coverage" tone="coverage.covered" value={mode} options={lensModes(reason)} onValueChange={(v) => setCoverageMode(v as CoverageMode)} />
      <button type="button" className="rae-covbar__btn" data-act="cov-split" aria-haspopup="menu" title={`Side by side: ${Object.values(SPLIT_LABEL).join(", ")} beside Code`} onClick={(e) => openMenuBelow(e.currentTarget, sideBySideEntries(), "Side by side")}>
        Side by side ▾
      </button>
      <button type="button" className="rae-covbar__btn" data-act="cov-compare" aria-haspopup="menu" title="Compare this run with another: gained ▲ and lost ▼, side by side" onClick={(e) => openMenuBelow(e.currentTarget, compareWithEntries(), "Compare with")}>
        Compare ▾
      </button>
      <button type="button" className="rae-covbar__btn rae-covbar__follow" data-act="cov-follow" aria-pressed={sync} title="Follow between the panes: a pick in one marks the other" onClick={() => setCoverageSync(!sync)}>
        Follow
      </button>
      <button type="button" className="rae-covbar__btn" data-act="cov-run-again" disabled={running || !canCover} title="Run again with coverage (the shown run's tests)" onClick={() => runAgain(list[0])}>
        <IconRestart size={12} /> Run again
      </button>
      <button type="button" className="rae-covbar__btn" aria-label="Turn the coverage lens off" title="Turn the coverage lens off" onClick={() => setCoverageMode("off")}>
        <IconClose size={13} />
      </button>
    </div>
  );
}

/** What's missing in a file, as a popover at a point (the test bar's link, the strip's menu). */
export function MissingPopover() {
  const at = useCoverage((s) => s.missingFor);
  const fc = useFileCoverage(at?.file);
  if (!at) return null;
  const close = () => useCoverage.setState({ missingFor: undefined });
  return (
    <Popover open={!!at} onOpenChange={(o) => !o && close()} at={{ x: at.x, y: at.y }} label={`What's missing in ${at.file.split("/").pop()}`} width="360px" placement="bottom-start">
      <div style={{ padding: 10, maxHeight: 420, overflowY: "auto" }}>
        {fc ? (
          <MissingList
            file={at.file}
            fc={fc}
            go={(line, col) => {
              close();
              openInCode(at.file, line);
              void col;
            }}
          />
        ) : (
          <div className="rae-covmiss__empty">{fc === null ? "This file isn't in the coverage run." : "Reading coverage…"}</div>
        )}
      </div>
    </Popover>
  );
}

export { CovGlyph };

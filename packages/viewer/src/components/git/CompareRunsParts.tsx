import { Popover, SegmentedControl } from "@rae/design-system";
import { IconChevronDown, IconChevronRight } from "@rae/design-system/icons";
import type { CoverageSnapshotInfo } from "@rae/schema/coverage";
import { type RefObject, useState } from "react";
import type { ChangesScope } from "../../lib/allChanges.ts";
import { ago, gitLabel } from "../../lib/coverage.ts";
import { ARROW, type CompareFile, type ElementRow, FLAG_WORD, type TotalDelta } from "../../lib/coverageCompare.ts";
import { useNow } from "../../lib/tests.ts";
import { openMenu } from "../menus/menuHost.ts";
import { compareBannerMenu, compareElementMenu, compareFileMenu, type CompareFilter, type CompareMenuContext, compareRunMenu, compareTotalsMenu, compareWindowMenu, FILTER_LABEL, noChangeMenu, runWords } from "../coverage/compareMenus.tsx";

/*
 * Comparing two coverage runs (F18), the window's parts that aren't views: the header (both runs,
 * the totals with ▲ / ▼, the banners) and the file list (filters All · Gained · Lost · By element,
 * losses first, "only in one run", the folded "No change (n)"). Each has its right-click menu.
 */

const baseName = (p: string) => p.slice(p.lastIndexOf("/") + 1);

function Arrow({ dir }: { dir: TotalDelta["dir"] | ElementRow["delta"] }) {
  if (!dir || dir === "same") return null;
  if (dir === "mixed")
    return (
      <span className="rae-cdelta" data-delta="mixed" aria-label="gained and lost">
        ▲▼
      </span>
    );
  return (
    <span className="rae-cdelta" data-delta={dir} aria-label={dir}>
      {ARROW[dir]}
    </span>
  );
}

/** One run named in the header: a button that opens the run chooser for its side, with its menu. */
function RunButton({ ctx, side, run, others, onPick, container }: { ctx: CompareMenuContext; side: "base" | "head"; run: CoverageSnapshotInfo; others: CoverageSnapshotInfo[]; onPick: (side: "base" | "head", id: string) => void; container: RefObject<HTMLElement | null> }) {
  const now = useNow();
  const [open, setOpen] = useState(false);
  const chooser = ctx.chooser === side;
  const shown = open || chooser;
  const close = () => (setOpen(false), chooser && ctx.choose(undefined));
  return (
    <Popover
      open={shown}
      onOpenChange={(o) => (o ? setOpen(true) : close())}
      label={side === "base" ? "Choose the older run" : "Choose the newer run"}
      width="380px"
      placement="bottom-start"
      container={container}
      trigger={
        <button type="button" data-act={`cmp-run-${side}`} data-menu="" title="Choose another run" onClick={() => setOpen(!shown)} onContextMenu={(e) => openMenu(e, () => compareRunMenu(ctx, side), side === "base" ? "Older run" : "Newer run")}>
          {run.pinned ? `★ ${run.pinned} · ` : ""}
          {run.scope.label} · {ago(run.at, now)}
          {gitLabel(run) && <code> {gitLabel(run)}</code>}
        </button>
      }
    >
      <div className="rae-ccmp-chooser" role="list" onContextMenu={(e) => openMenu(e, () => compareWindowMenu(ctx))}>
        {!others.length && <div className="rae-covmiss__empty">No other run of this package is kept.</div>}
        {others.map((s) => (
          <button
            key={s.id}
            type="button"
            role="listitem"
            className="rae-covpick__row"
            data-menu=""
            onClick={() => {
              close();
              onPick(side, s.id);
            }}
            onContextMenu={(e) =>
              openMenu(e, () => [
                { type: "item", value: "use", label: side === "base" ? "Use as the older run" : "Use as the newer run", onSelect: () => (close(), onPick(side, s.id)) },
                { type: "item", value: "copy", label: "Copy run name", onSelect: () => void navigator.clipboard?.writeText(runWords(s, now)) },
              ])
            }
          >
            <span>{runWords(s, now)}</span>
          </button>
        ))}
      </div>
    </Popover>
  );
}

/** The header: older run → newer run, Swap sides; the totals with arrows; the banners. */
export function CompareHeader({
  ctx,
  totals,
  banners,
  counts,
  others,
  onPick,
  container,
}: {
  ctx: CompareMenuContext;
  totals: TotalDelta[];
  banners: { scopes?: string; texts?: string };
  counts: { gained: number; lost: number };
  others: CoverageSnapshotInfo[];
  onPick: (side: "base" | "head", id: string) => void;
  container: RefObject<HTMLElement | null>;
}) {
  return (
    <div className="rae-ccmp-headwrap">
      <div className="rae-ccmp-head">
        <span className="rae-ccmp-runs" aria-label="The two runs">
          <RunButton ctx={ctx} side="base" run={ctx.base} others={others} onPick={onPick} container={container} />→
          <RunButton ctx={ctx} side="head" run={ctx.head} others={others} onPick={onPick} container={container} />
        </span>
        <button type="button" className="rae-covbar__btn" data-act="cmp-swap" title="Swap the two runs' sides" onClick={ctx.swap}>
          Swap sides
        </button>
      </div>
      <div className="rae-ccmp-head">
        <span className="rae-ccmp-head__totals" data-act="cmp-totals" data-menu="" tabIndex={-1} onContextMenu={(e) => openMenu(e, () => compareTotalsMenu(ctx), "Totals")}>
          {totals.map((t) => (
            <span key={t.label} data-total={t.label} data-dir={t.dir}>
              {t.label}{" "}
              <b>
                {t.from} → {t.to}
              </b>{" "}
              <Arrow dir={t.dir} />
            </span>
          ))}
        </span>
        <span className="rae-ccmp-head__count" data-act="cmp-count">
          {counts.gained} {counts.gained === 1 ? "file" : "files"} gained · {counts.lost} lost
        </span>
      </div>
      {banners.scopes && (
        <div className="rae-ccmp-banner" role="note" data-act="cmp-banner-scopes" data-menu="" tabIndex={-1} onContextMenu={(e) => openMenu(e, () => compareBannerMenu(ctx, banners.scopes!))}>
          {banners.scopes}
        </div>
      )}
      {banners.texts && (
        <div className="rae-ccmp-banner" role="note" data-act="cmp-banner-texts" data-menu="" tabIndex={-1} onContextMenu={(e) => openMenu(e, () => compareBannerMenu(ctx, banners.texts!))}>
          {banners.texts}
        </div>
      )}
    </div>
  );
}

/** The file list (left): filters, files with their figure and arrow, the folded "No change (n)". */
export function CompareFileList({ ctx, files, elements }: { ctx: CompareMenuContext; files: CompareFile[]; elements: ElementRow[] }) {
  const [openSame, setOpenSame] = useState(false);
  const pickedFile = ctx.scope.kind === "all" ? undefined : ctx.scope.path;
  const pickedEl = ctx.scope.kind === "el" ? ctx.scope.id : undefined;
  const pick = (s: ChangesScope) => ctx.go({ scope: s });
  const listed = files.filter((f) => f.flag !== "same" && (ctx.filter === "all" || (ctx.filter === "gained" && (f.flag === "gained" || f.flag === "mixed")) || (ctx.filter === "lost" && (f.flag === "lost" || f.flag === "mixed"))));
  const same = files.filter((f) => f.flag === "same");
  const count = (k: CompareFilter) => (k === "gained" ? files.filter((f) => f.flag === "gained" || f.flag === "mixed").length : k === "lost" ? files.filter((f) => f.flag === "lost" || f.flag === "mixed").length : undefined);
  const fileRow = (f: CompareFile) => (
    <button
      key={f.file}
      type="button"
      className="rae-ccmp-list__row"
      data-m-cmpfile={f.file}
      data-flag={f.flag}
      data-menu=""
      aria-current={pickedFile === f.file && !pickedEl}
      title={`${f.file} · ${FLAG_WORD[f.flag]}${f.textChanged ? " · text changed" : ""}`}
      onClick={() => pick(pickedFile === f.file && !pickedEl ? { kind: "all" } : { kind: "file", path: f.file })}
      onContextMenu={(e) => openMenu(e, () => compareFileMenu(ctx, f), baseName(f.file))}
    >
      <Arrow dir={f.flag === "mixed" ? "mixed" : f.flag === "gained" || f.flag === "lost" ? f.flag : undefined} />
      <span className="rae-ccmp-list__name">{baseName(f.file)}</span>
      {f.flag === "only-old" || f.flag === "only-new" ? (
        <span className="rae-ccmp-list__note">{FLAG_WORD[f.flag]}</span>
      ) : (
        <span className="rae-ccmp-list__pct">
          {f.from} → {f.to}
        </span>
      )}
      {f.flag === "text" && <span className="rae-ccmp-list__note">text changed</span>}
    </button>
  );
  return (
    <>
      <div className="rae-ccmp-filters" onContextMenu={(e) => openMenu(e, () => compareWindowMenu(ctx))}>
        <SegmentedControl
          label="Files listed"
          value={ctx.filter}
          onValueChange={(v) => ctx.setFilter(v as CompareFilter)}
          options={(Object.keys(FILTER_LABEL) as CompareFilter[]).map((k) => ({ value: k, label: count(k) === undefined ? FILTER_LABEL[k] : `${FILTER_LABEL[k]} ${count(k)}` }))}
        />
      </div>
      <div className="rae-ccmp-list" role="list" aria-label="Files compared" onContextMenu={(e) => openMenu(e, () => compareWindowMenu(ctx))}>
        {ctx.filter === "elements" ? (
          elements.length ? (
            elements.map((el) => (
              <button
                key={el.id}
                type="button"
                className="rae-ccmp-list__row"
                data-m-el={el.id}
                data-menu=""
                aria-current={pickedEl === el.id}
                title={`${el.file}:${el.line}`}
                onClick={() => pick(pickedEl === el.id ? { kind: "all" } : { kind: "el", id: el.id, path: el.file })}
                onContextMenu={(e) => openMenu(e, () => compareElementMenu(ctx, el.id, `${el.name}  ${el.text}`), el.name)}
              >
                <Arrow dir={el.delta} />
                <span className="rae-ccmp-list__name">
                  <b>{el.name}</b> <span className="rae-ccmp-list__sub">{el.text}</span>
                </span>
              </button>
            ))
          ) : (
            <div className="rae-covmiss__empty">No element's numbers changed.</div>
          )
        ) : (
          <>
            {listed.map(fileRow)}
            {!listed.length && <div className="rae-covmiss__empty">{ctx.filter === "all" ? "No file's coverage changed." : `No file ${ctx.filter === "gained" ? "gained" : "lost"} coverage.`}</div>}
            {ctx.filter === "all" && same.length > 0 && (
              <>
                <button type="button" className="rae-ccmp-list__group" data-act="cmp-nochange" data-menu="" aria-expanded={openSame} onClick={() => setOpenSame(!openSame)} onContextMenu={(e) => openMenu(e, () => noChangeMenu(openSame, () => setOpenSame(!openSame), same))}>
                  {openSame ? <IconChevronDown size={12} /> : <IconChevronRight size={12} />} No change ({same.length})
                </button>
                {openSame && same.map(fileRow)}
              </>
            )}
          </>
        )}
      </div>
    </>
  );
}

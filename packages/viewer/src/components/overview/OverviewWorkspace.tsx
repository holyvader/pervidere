import { ActionIconButton, FilterChoices, FilterField, FilterRow, Spinner, StateDot } from "@pervidere/design-system";
import { IconRescan } from "@pervidere/design-system/icons";
import { ReactFlowProvider } from "@xyflow/react";
import { type KeyboardEvent, useEffect, useMemo, useRef } from "react";
import { useBranchRequestsOf } from "../../lib/branchRequests.ts";
import { openCloneDialog } from "../../lib/cloneRepo.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { useOpenProjects } from "../../lib/openProjects.ts";
import { filterUnits, findCard, type OverviewUnit, overviewTotals, overviewUnits, type Show, SHOW_NAME, unpick, useOverview, useOverviewProjects } from "../../lib/overview.ts";
import { forgetChanges, readDue } from "../../lib/overviewChanges.ts";
import { leaveOverview } from "../../lib/overviewSpace.ts";
import { panelModel, useProjectsPanel } from "../../lib/projectsPanel.ts";
import { useExplorer } from "../../store.ts";
import { newWorktree, usePanelContext } from "../projects/panelRows.ts";
import { readAgain, refreshNow } from "../projects/projectActions.ts";
import "../projects/projects.css";
import "../picker/picker.css";
import { finished } from "./overviewChats.ts";
import { OverviewDialogs } from "./OverviewDialogs.tsx";
import { OverviewMap } from "./OverviewMap.tsx";
import { mapMenu } from "./overviewMenus.tsx";
import { OverviewSide } from "./OverviewSide.tsx";
import "./overview.css";

/*
 * The Overview (Bart 2026-12-31): everything in Projects on one map, grouped by ticket, with what goes on in
 * each project; a click shows beside the map what changed there, and its chat. The list is the Projects
 * panel's own (lib/projectsPanel.ts), read the same way: every 15 s, and when the window comes back.
 */

const REFRESH_MS = 15_000;
const LOOK_MS = 3_000;

function useUnits(): { units: OverviewUnit[]; loading: boolean; error?: string } {
  const list = useProjectsPanel((s) => s.list);
  const error = useProjectsPanel((s) => s.error);
  const ctx = usePanelContext();
  const model = useMemo(() => panelModel(list, { ...ctx, activity: (r) => ctx.activity(r) ?? finished(r) }), [list, ctx]);
  useBranchRequestsOf(model.groups.filter((g) => g.remoteUrl).map((g) => ({ remote: g.remoteUrl!, dir: g.path })));
  useEffect(() => useOverviewProjects.setState({ list: model.groups }), [model]);
  const units = useMemo(() => overviewUnits(model), [model]);
  return { units, loading: !list && !error, ...(error && !list ? { error } : {}) };
}

/** Reads the list while the Overview is on screen, and what changed in each of its folders. */
function useReading(units: readonly OverviewUnit[]) {
  const order = useOpenProjects((s) => s.order).join("\n");
  useEffect(() => {
    refreshNow();
    const t = setInterval(() => document.visibilityState === "visible" && refreshNow(), REFRESH_MS);
    window.addEventListener("focus", refreshNow);
    return () => {
      clearInterval(t);
      window.removeEventListener("focus", refreshNow);
    };
  }, [order]);
  const now = useRef(units);
  useEffect(() => {
    now.current = units;
  }, [units]);
  useEffect(() => {
    let live = true;
    const look = () =>
      void readDue(() => {
        if (!live || document.visibilityState !== "visible") return undefined;
        const { picked } = useOverview.getState();
        const cards = now.current.flatMap((u) => u.cards);
        const unit = now.current.find((u) => u.key === picked);
        return { rows: cards.map((c) => c.row).filter((r) => !r.discarding), picked: new Set(unit ? unit.cards.map((c) => c.key) : picked ? [picked] : []) };
      });
    look();
    const t = setInterval(look, LOOK_MS);
    const stop = useOverview.subscribe((s, p) => s.picked !== p.picked && look());
    return () => {
      live = false;
      clearInterval(t);
      stop();
    };
  }, []);
}

export function OverviewWorkspace({ onOpenFolder }: { onOpenFolder: () => void }) {
  const { units, loading, error } = useUnits();
  useReading(units);
  const reading = useProjectsPanel((s) => s.loading);
  const filter = useOverview((s) => s.filter);
  const show = useOverview((s) => s.show);
  const picked = useOverview((s) => s.picked);
  const here = useExplorer((s) => s.snapshot?.rootDir);
  const shown = useMemo(() => filterUnits(units, filter, show), [units, filter, show]);
  const totals = overviewTotals(units);
  const box = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);

  const card = findCard(units, picked);
  const unit = units.find((u) => u.key === picked) ?? (card && units.find((u) => u.cards.includes(card)));
  // what was picked is gone from the disk
  const gone = !!picked && !loading && units.length > 0 && !unit;
  useEffect(() => {
    if (gone) unpick();
  }, [gone]);

  const actions = {
    openFolder: onOpenFolder,
    cloneRepo: () => openCloneDialog(),
    ...(here ? { newWorktree: () => newWorktree(here) } : {}),
    refresh: () => {
      readAgain();
      forgetChanges();
    },
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const t = e.target as HTMLElement;
    if (t.closest("[role=menu], [role=dialog], [role=listbox]")) return;
    const typing = !!t.closest("input, textarea, select, [contenteditable=true]");
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "f" && !e.shiftKey && !e.altKey) {
      e.preventDefault();
      e.stopPropagation();
      search.current?.focus();
    } else if (e.key === "Escape" && !e.defaultPrevented) {
      e.stopPropagation();
      // one thing at a time: the field, the panel, then the Overview
      if (typing) box.current?.focus();
      else if (picked) {
        box.current?.querySelector<HTMLElement>(`[data-card="${CSS.escape(picked)}"], [data-picked] [data-ticket-head]`)?.focus();
        unpick();
      } else leaveOverview();
    }
  };
  const total = (s: Show, n: number, words: string, dot: "needs-input" | "working" | "script") =>
    n > 0 && (
      <button type="button" className="pv-ov__total" aria-pressed={show === s} title={show === s ? "Show everything" : `Show only these`} onClick={() => useOverview.setState({ show: show === s ? "all" : s })}>
        <StateDot state={dot} />
        {n} {words}
      </button>
    );
  return (
    <div ref={box} className="pv-ov" role="region" aria-label="Overview" data-own-keys="" tabIndex={-1} style={{ outline: "none" }} onKeyDown={onKeyDown}>
      <div onContextMenu={(e) => !(e.target as HTMLElement).closest("input") && openMenu(e, () => mapMenu(units, { ...actions, fit: () => box.current?.querySelector<HTMLElement>('.pv-zoombox [aria-label="Fit everything"]')?.click() }), "Overview")}>
        <FilterRow>
          <strong>Overview</strong>
          <FilterField
            inputRef={search}
            value={filter}
            onValueChange={(v) => useOverview.setState({ filter: v })}
            placeholder="Find a ticket, project or branch"
            label="Search the Overview"
            active={show === "all" ? [] : [{ label: SHOW_NAME[show], ...(show === "running" ? { color: "project.running.fg" } : {}) }]}
            onClearFilters={() => useOverview.setState({ show: "all" })}
            menu={(close) => (
              <FilterChoices
                label="Show"
                title="Show"
                choices={(Object.keys(SHOW_NAME) as Show[]).map((s) => ({ value: s, label: SHOW_NAME[s], on: show === s, ...(s === "all" ? {} : { count: totals[s] }) }))}
                onPick={(s) => (useOverview.setState({ show: s as Show }), close())}
              />
            )}
          />
          <div className="pv-ov__totals">
            {total("needs", totals.needs, totals.needs === 1 ? "needs you" : "need you", "needs-input")}
            {total("working", totals.working, "working", "working")}
            {total("running", totals.running, "running", "script")}
          </div>
          <ActionIconButton label="Read again" icon={reading ? <Spinner size="xs" /> : <IconRescan />} size="xs" onClick={actions.refresh} />
        </FilterRow>
      </div>
      <div className="pv-ov__body">
        <ReactFlowProvider>
          <OverviewMap units={shown} all={units} loading={loading} empty={error ? `Couldn't read the projects: ${error}` : units.length ? "Nothing matches" : "No projects yet"} actions={actions} />
        </ReactFlowProvider>
        {unit && <OverviewSide unit={unit} card={card} />}
      </div>
      <OverviewDialogs />
    </div>
  );
}

import { Panel } from "@pervidere/design-system";
import type { LibraryScope, LoopGraph } from "@pervidere/schema";
import { type KeyboardEvent, useState } from "react";
import { type FlowRun, runName, useFlowRuns } from "../../lib/flowRuns.ts";
import { STATE_WORDS } from "../../lib/flowRunView.ts";
import { capital, timeWords } from "../../lib/flowSchedule.ts";
import type { LoopEntry } from "../../lib/loopFiles.ts";
import { menuOn, openMenu } from "../../lib/menuHost.ts";
import { readSetting, writeSetting } from "../../lib/settings.ts";
import { columnEntries, runEntries } from "./flowsMenu.tsx";
import { useNow } from "./useFlows.ts";
import "./flows.css";

const WIDTH_KEY = "pervidere.flowRunsWidth";
const WIDTH = 280;

/** The runs of the flow picked in the list, or of all of them, the newest first (Bart, 2026-12-29: a column of their own). `name`: that flow's. */
export function RunsColumn({ root, runs, waiting, shown, name, graph, scope, loops }: { root: string; runs: FlowRun[]; waiting: ReadonlySet<string>; shown?: string; name?: string; graph?: LoopGraph; scope: LibraryScope; loops?: readonly LoopEntry[] }) {
  const [width, setWidth] = useState(() => readSetting(WIDTH_KEY, WIDTH));
  const now = useNow();
  const graphOf = (r: FlowRun) => {
    const l = loops?.find((x) => x.name === r.flow && (x.scope ?? "project") === r.scope);
    return l && "graph" in l ? l.graph : undefined;
  };
  const step = (e: KeyboardEvent<HTMLElement>) => {
    const by = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    if (!by) return;
    e.preventDefault();
    const rows = [...e.currentTarget.querySelectorAll<HTMLElement>("[data-run]")];
    rows[Math.max(0, Math.min(rows.length - 1, rows.indexOf(document.activeElement as HTMLElement) + by))]?.focus();
  };
  return (
    <Panel resize={{ width, onWidthChange: setWidth, onWidthCommit: (w) => writeSetting(WIDTH_KEY, w === WIDTH ? undefined : w), min: 200, max: 480, defaultWidth: WIDTH, side: "left" }}>
      <section className="pv-flw__col" aria-label="Runs" onContextMenu={menuOn(() => columnEntries(root, graph, scope))}>
        <h2 className="pv-flw__head" tabIndex={0} data-menu="">
          Runs <span className="pv-flw__of">of {name ?? "all flows"}</span> <span>{runs.length}</span>
        </h2>
        <div className="pv-flw__list" role="listbox" aria-label="Runs" onKeyDown={step}>
          {runs.map((r) => {
            const asks = waiting.has(r.id);
            return (
              <button key={r.id} type="button" role="option" aria-selected={r.id === shown} data-menu="" data-run={r.id} data-state={asks ? "asks" : r.state} className="pv-fl-run" title={r.detail} onClick={() => useFlowRuns.setState({ shown: r.id })} onContextMenu={(e) => openMenu(e, () => runEntries(root, r, graphOf(r)), runName(r))}>
                <span className="pv-fl-run__top">
                  <span className="pv-fl-run__state">{asks ? "Needs you" : STATE_WORDS[r.state]}</span>
                  <span className="pv-fl__quiet">{capital(timeWords(new Date(r.at), now)).replace("Today ", "")}</span>
                </span>
                {!name && <span>{runName(r)}</span>}
                <span className="pv-fl__quiet">{r.why}</span>
                {r.changes === "waiting" && r.state !== "running" && <span className="pv-fl-run__changes">Its changes wait for you</span>}
              </button>
            );
          })}
        </div>
        {!runs.length && <p className="pv-flw__none">No runs yet.</p>}
      </section>
    </Panel>
  );
}

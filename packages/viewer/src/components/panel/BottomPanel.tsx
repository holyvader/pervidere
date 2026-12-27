import { ActionIconButton } from "@pervidere/design-system";
import { IconClose, IconPanelLeft } from "@pervidere/design-system/icons";
import { useMemo, useRef } from "react";
import { openSearch, useCodeEditor } from "../../lib/codeEditor.ts";
import { keyHint } from "../../lib/keymap.ts";
import { hidePanel, isViewTab, setSearchPlace, type PanelTab, setPanelHeight, PANEL_HEIGHT, showPanel, tabOf, usePanel } from "../../lib/panel.ts";
import { usePlugins } from "../../lib/pluginsStore.ts";
import { useScripts } from "../../lib/scripts.ts";
import { ScriptsConsole } from "../scripts/ScriptsConsole.tsx";
import { DebugPanel } from "../debug/DebugPanel.tsx";
import { TerminalPanel } from "../terminal/TerminalPanel.tsx";
import { newTerminal, showTerminal } from "../../lib/terminal.ts";
import { useDebugger } from "../../lib/debugger.ts";
import { countProblems, openProblems, problemResults, useProblems } from "../../lib/problems.ts";
import { showSideView } from "../../lib/sideViews.ts";
import { ResultsPanel } from "../views/CodeView.tsx";
import "./panel.css";
import { openMenu } from "../../lib/menuHost.ts";
import { endDrag, panelTabOf, startDrag, useViewLayout, VIEW_DRAG_TYPE, viewsInContainer } from "../../lib/viewContainers.ts";
import { FIXED_NOTE } from "../../lib/viewLayout.ts";
import { HostedView } from "../containers/HostedView.tsx";
import { viewDropProps } from "../containers/viewDrop.ts";
import { tabMenuState, viewTabMenu } from "../containers/viewMenus.tsx";
import { useShallow } from "zustand/react/shallow";

const TABS: { tab: PanelTab; label: string }[] = [
  { tab: "problems", label: "Problems" },
  { tab: "usages", label: "Usages" },
  { tab: "search", label: "Search" },
  { tab: "scripts", label: "Scripts" },
  { tab: "debug", label: "Debug" },
  { tab: "terminal", label: "Terminal" },
];

/**
 * The bottom panel (VS Code's; lib/panel.ts): under the view, in every view, ⌘J. Tabs Problems ·
 * Usages · Search · Scripts · Debug · Terminal with their counts, Close on the right; drag its top edge to resize
 * (double-click resets). Opening and closing animate its height (`--pv-dur-panel`); a tab switch is instant.
 */
export function BottomPanel() {
  const { open, tab, height, last } = usePanel();
  const results = useCodeEditor((s) => s.results);
  const problems = useCodeEditor((s) => {
    const n = countProblems(openProblems(s));
    return n.errors + n.warnings;
  });
  const running = useScripts((s) => Object.values(s.runs).filter((r) => r.summary.status === "running").length);
  const paused = useDebugger((s) => !!s.status?.paused);
  const drag = useRef<{ y: number; h: number }>(undefined);
  // views moved into the panel (R5): a tab each after the panel's own
  useViewLayout((s) => s.layout);
  usePlugins((s) => s.list);
  if (!open) return null;
  const moved = viewsInContainer("bottom");

  const count = (t: PanelTab) => (t === "scripts" ? running : t === "debug" || t === "terminal" || isViewTab(t) ? undefined : t === "problems" ? problems : last[t]?.locations?.length) || undefined;
  const pick = (t: PanelTab) => {
    // Search with nothing searched yet: its field
    if (t === "search" && !last.search) openSearch();
    else if (t === "terminal") showTerminal();
    else showPanel(t);
  };
  const shown = results && tab !== "scripts" && tab !== "debug" && tab !== "terminal" && tab !== "problems" && tabOf(results.kind) === tab ? results : undefined;
  const clamp = (h: number) => Math.round(Math.min(Math.max(h, 120), window.innerHeight * 0.7));

  return (
    <section
      className="pv-bpanel"
      aria-label="Panel"
      data-container="bottom"
      {...viewDropProps("bottom")}
      style={{ height }}
    >
      <div
        role="separator"
        aria-orientation="horizontal"
        aria-label="Resize the panel (double-click to reset)"
        className="pv-bpanel__resize"
        onPointerDown={(e) => {
          drag.current = { y: e.clientY, h: height };
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => drag.current && usePanel.setState({ height: clamp(drag.current.h + drag.current.y - e.clientY) })}
        onPointerUp={() => {
          if (drag.current) setPanelHeight(usePanel.getState().height);
          drag.current = undefined;
        }}
        onDoubleClick={() => setPanelHeight(PANEL_HEIGHT)}
      />
      <header className="pv-bpanel__bar">
        <div role="tablist" aria-label="Panel" className="pv-bpanel__tabs">
          {TABS.map(({ tab: t, label }) => (
            <button
              key={t}
              type="button"
              role="tab"
              aria-selected={t === tab}
              className="pv-bpanel__tab"
              onClick={() => pick(t)}
              onContextMenu={(e) =>
                openMenu(e, [
                  { type: "item", value: "show", label: "Show", disabled: t === tab, onSelect: () => pick(t) },
                  ...(t === "terminal" ? [{ type: "item" as const, value: "new-terminal", label: "New terminal", hint: keyHint("newTerminal"), onSelect: () => void newTerminal() }] : []),
                  { type: "item", value: "close", label: "Close the panel", hint: keyHint("panel"), onSelect: hidePanel },
                  { type: "separator" },
                  { type: "item", value: "move", label: "Move to", disabled: true, note: FIXED_NOTE.panel, onSelect: () => {} },
                ])
              }
            >
              {label}
              {count(t) !== undefined && <span className="pv-bpanel__count">{count(t)}</span>}
              {t === "debug" && paused && <span className="pv-bpanel__count pv-bpanel__count--paused">paused</span>}
            </button>
          ))}
          {moved.map((v) => (
            <button
              key={v.id}
              type="button"
              role="tab"
              aria-selected={tab === panelTabOf(v.id)}
              className="pv-bpanel__tab"
              data-menu=""
              data-view={v.id}
              draggable
              title={`${v.title} (drag to move)`}
              onClick={() => showPanel(panelTabOf(v.id))}
              onContextMenu={(e) =>
                openMenu(e, () => {
                  const st = tabMenuState("bottom", v.id, isViewTab(tab) ? [tab.slice(5)] : []);
                  return st ? viewTabMenu(st) : [];
                }, v.title)
              }
              onDragStart={(e) => {
                e.dataTransfer.setData(VIEW_DRAG_TYPE, v.id);
                e.dataTransfer.effectAllowed = "move";
                startDrag(v.id);
              }}
              onDragEnd={endDrag}
            >
              {v.title}
            </button>
          ))}
        </div>
        <ActionIconButton label={`Close the panel (${keyHint("panel")})`} icon={<IconClose />} size="2xs" color="fg.subtle" onClick={hidePanel} />
      </header>
      <div className="pv-bpanel__body">
        {isViewTab(tab) ? (
          moved.some((v) => panelTabOf(v.id) === tab) ? <HostedView key={tab} id={tab.slice(5)} container="bottom" /> : <p className="pv-bpanel__empty">This view moved to another place.</p>
        ) : tab === "scripts" ? (
          <ScriptsConsole />
        ) : tab === "debug" ? (
          <DebugPanel />
        ) : tab === "terminal" ? (
          <TerminalPanel />
        ) : tab === "problems" ? (
          <ProblemsTab />
        ) : shown ? (
          <ResultsPanel results={shown} tools={shown.kind === "search" ? <ActionIconButton label="Show the search in the side panel" icon={<IconPanelLeft />} size="2xs" onClick={() => (hidePanel(), setSearchPlace("side"), showSideView("search"))} /> : undefined} />
        ) : (
          <p className="pv-bpanel__empty">
            {tab === "usages"
                ? `Find usages of a name (${keyHint("usages")}, or its right-click menu): they show here.`
                : "Search the project's files."}
          </p>
        )}
      </div>
    </section>
  );
}

/** TypeScript's problems in the open files, live (lib/problems.ts). */
function ProblemsTab() {
  const { problems, tabs, active, other } = useCodeEditor(useShallow((s) => ({ problems: s.problems, tabs: s.tabs, active: s.active, other: s.other })));
  const onlyFile = useProblems((s) => s.onlyFile);
  const results = useMemo(() => problemResults(openProblems({ problems, tabs, active, other }, onlyFile), "the open files"), [problems, tabs, active, other, onlyFile]);
  if (!tabs.length && !other) return <p className="pv-bpanel__empty">TypeScript's errors and warnings in the files you have open show here.</p>;
  return <ResultsPanel results={results} />;
}

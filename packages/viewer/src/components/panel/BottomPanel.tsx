import { ActionIconButton } from "@rae/design-system";
import { IconClose } from "@rae/design-system/icons";
import { useRef } from "react";
import { openSearch, showProblems, useCodeEditor } from "../../lib/codeEditor.ts";
import { keyHint } from "../../lib/keymap.ts";
import { hidePanel, isViewTab, type PanelTab, setPanelHeight, PANEL_HEIGHT, showPanel, tabOf, usePanel } from "../../lib/panel.ts";
import { useScripts } from "../../lib/scripts.ts";
import { ScriptsConsole } from "../scripts/ScriptsConsole.tsx";
import { DebugPanel } from "../debug/DebugPanel.tsx";
import { useDebugger } from "../../lib/debugger.ts";
import { ResultsPanel } from "../views/CodeView.tsx";
import "./panel.css";
import { openMenu } from "../menus/menuHost.ts";
import { endDrag, panelTabOf, startDrag, useViewLayout, VIEW_DRAG_TYPE, viewsInContainer } from "../../lib/viewContainers.ts";
import { FIXED_NOTE } from "../../lib/viewLayout.ts";
import { HostedView } from "../containers/HostedView.tsx";
import { viewDropProps } from "../containers/viewDrop.ts";
import { tabMenuState, viewTabMenu } from "../containers/viewMenus.tsx";
import { usePlugins } from "../../lib/plugins.ts";

const TABS: { tab: PanelTab; label: string }[] = [
  { tab: "problems", label: "Problems" },
  { tab: "usages", label: "Usages" },
  { tab: "search", label: "Search" },
  { tab: "scripts", label: "Scripts" },
  { tab: "debug", label: "Debug" },
];

/**
 * The bottom panel (VS Code's; lib/panel.ts): under the view, in every view, ⌘J. Tabs Problems ·
 * Usages · Search · Scripts with their counts, Close on the right; drag its top edge to resize
 * (double-click resets). Opening and closing animate its height (`--rae-dur-panel`); a tab switch is instant.
 */
export function BottomPanel() {
  const { open, tab, height, last } = usePanel();
  const results = useCodeEditor((s) => s.results);
  const active = useCodeEditor((s) => s.active);
  const running = useScripts((s) => Object.values(s.runs).filter((r) => r.summary.status === "running").length);
  const paused = useDebugger((s) => !!s.status?.paused);
  const drag = useRef<{ y: number; h: number }>(undefined);
  // views moved into the panel (R5): a tab each after the panel's own
  useViewLayout((s) => s.layout);
  usePlugins((s) => s.list);
  if (!open) return null;
  const moved = viewsInContainer("bottom");

  const count = (t: PanelTab) => (t === "scripts" ? running : t === "debug" || isViewTab(t) ? undefined : last[t]?.locations?.length) || undefined;
  const pick = (t: PanelTab) => {
    // Problems: the open file's, fresh; Search with nothing searched yet: its field
    if (t === "problems" && active) showProblems(active);
    else if (t === "search" && !last.search) openSearch();
    else showPanel(t);
  };
  const shown = results && tab !== "scripts" && tab !== "debug" && tabOf(results.kind) === tab ? results : undefined;
  const clamp = (h: number) => Math.round(Math.min(Math.max(h, 120), window.innerHeight * 0.7));

  return (
    <section
      className="rae-bpanel"
      aria-label="Panel"
      data-container="bottom"
      {...viewDropProps("bottom")}
      style={{ height }}
    >
      <div
        role="separator"
        aria-orientation="horizontal"
        aria-label="Resize the panel (double-click to reset)"
        className="rae-bpanel__resize"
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
      <header className="rae-bpanel__bar">
        <div role="tablist" aria-label="Panel" className="rae-bpanel__tabs">
          {TABS.map(({ tab: t, label }) => (
            <button
              key={t}
              type="button"
              role="tab"
              aria-selected={t === tab}
              className="rae-bpanel__tab"
              onClick={() => pick(t)}
              onContextMenu={(e) =>
                openMenu(e, [
                  { type: "item", value: "show", label: "Show", disabled: t === tab, onSelect: () => pick(t) },
                  { type: "item", value: "close", label: "Close the panel", hint: keyHint("panel"), onSelect: hidePanel },
                  { type: "separator" },
                  { type: "item", value: "move", label: "Move to", disabled: true, note: FIXED_NOTE.panel, onSelect: () => {} },
                ])
              }
            >
              {label}
              {count(t) !== undefined && <span className="rae-bpanel__count">{count(t)}</span>}
              {t === "debug" && paused && <span className="rae-bpanel__count rae-bpanel__count--paused">paused</span>}
            </button>
          ))}
          {moved.map((v) => (
            <button
              key={v.id}
              type="button"
              role="tab"
              aria-selected={tab === panelTabOf(v.id)}
              className="rae-bpanel__tab"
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
      <div className="rae-bpanel__body">
        {isViewTab(tab) ? (
          moved.some((v) => panelTabOf(v.id) === tab) ? <HostedView key={tab} id={tab.slice(5)} container="bottom" /> : <p className="rae-bpanel__empty">This view moved to another place.</p>
        ) : tab === "scripts" ? (
          <ScriptsConsole />
        ) : tab === "debug" ? (
          <DebugPanel />
        ) : shown ? (
          <ResultsPanel results={shown} />
        ) : (
          <p className="rae-bpanel__empty">
            {tab === "problems"
              ? "Open a file in the Code view: TypeScript's problems in it show here."
              : tab === "usages"
                ? `Find usages of a name (${keyHint("usages")}, or its right-click menu): they show here.`
                : "Search the project's files."}
          </p>
        )}
      </div>
    </section>
  );
}

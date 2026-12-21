import { ActionIconButton } from "@rae/design-system";
import { IconClose, IconMaximize, IconMinimize } from "@rae/design-system/icons";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { openSearch, showProblems, useCodeEditor } from "../../lib/codeEditor.ts";
import { keyHint } from "../../lib/keymap.ts";
import { hidePanel, isMaximized, isViewTab, type PanelTab, setMaximized, setPanelHeight, PANEL_HEIGHT, showPanel, tabOf, usePanel } from "../../lib/panel.ts";
import { useScripts } from "../../lib/scripts.ts";
import { ScriptsConsole } from "../scripts/ScriptsConsole.tsx";
import { DebugPanel } from "../debug/DebugPanel.tsx";
import { useDebugger } from "../../lib/debugger.ts";
import { ResultsPanel } from "../views/CodeView.tsx";
import "./panel.css";
import { openMenu } from "../menus/menuHost.ts";
import { GitPanel } from "../gitlog/GitPanel.tsx";
import { ErrorBoundary } from "../errors/ErrorBoundary.tsx";
import { RECOVERY } from "../errors/recovery.ts";
import { panelTabMenu } from "../gitlog/gitLogMenus.tsx";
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
  { tab: "git", label: "Git" },
  { tab: "debug", label: "Debug" },
];

/**
 * The bottom panel (VS Code's; lib/panel.ts): under the view, in every view, ⌘J. Tabs Problems ·
 * Usages · Search · Scripts with their counts, Close on the right; drag its top edge to resize
 * (double-click resets). Opening and closing animate its height (`--rae-dur-panel`); a tab switch is instant.
 */
export function BottomPanel() {
  const { open, tab, height, last } = usePanel();
  const maximized = usePanel((s) => isMaximized(s));
  const box = useWorkbenchBox(maximized);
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

  const count = (t: PanelTab) => (t === "scripts" ? running : t === "debug" || t === "git" || isViewTab(t) ? undefined : last[t]?.locations?.length) || undefined;
  const pick = (t: PanelTab) => {
    // Problems: the open file's, fresh; Search with nothing searched yet: its field
    if (t === "problems" && active) showProblems(active);
    else if (t === "search" && !last.search) openSearch();
    else showPanel(t);
  };
  const shown = results && tab !== "scripts" && tab !== "debug" && tab !== "git" && tabOf(results.kind) === tab ? results : undefined;
  const clamp = (h: number) => Math.round(Math.min(Math.max(h, 120), window.innerHeight * 0.7));

  return (
    <section
      className="rae-bpanel"
      data-maximized={maximized || undefined}
      aria-label="Panel"
      data-container="bottom"
      {...viewDropProps("bottom")}
      // maximized (D1): over the whole workbench, the 70 % clamp and the saved height untouched (F3.6)
      style={maximized && box ? { position: "fixed", left: box.left, top: box.top, width: box.width, height: box.height, zIndex: 20 } : { height }}
    >
      {!maximized && <div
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
      />}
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
                openMenu(
                  e,
                  t === "git"
                    ? panelTabMenu({ shown: t === tab, maximized, show: () => pick(t), toggleMax: () => setMaximized(!maximized), close: hidePanel })
                    : [
                        { type: "item", value: "show", label: "Show", disabled: t === tab, onSelect: () => pick(t) },
                        { type: "item", value: "close", label: "Close the panel", hint: keyHint("panel"), onSelect: hidePanel },
                        { type: "separator" },
                        { type: "item", value: "move", label: "Move to", disabled: true, note: FIXED_NOTE.panel, onSelect: () => {} },
                      ],
                )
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
        {tab === "git" && (
          <ActionIconButton
            label={maximized ? "Restore the panel" : "Maximize the panel (Esc restores)"}
            icon={maximized ? <IconMinimize /> : <IconMaximize />}
            size="2xs"
            color="fg.subtle"
            onClick={() => setMaximized(!maximized)}
          />
        )}
        <ActionIconButton label={`Close the panel (${keyHint("panel")})`} icon={<IconClose />} size="2xs" color="fg.subtle" onClick={hidePanel} />
      </header>
      <div className="rae-bpanel__body">
        {isViewTab(tab) ? (
          moved.some((v) => panelTabOf(v.id) === tab) ? <HostedView key={tab} id={tab.slice(5)} container="bottom" /> : <p className="rae-bpanel__empty">This view moved to another place.</p>
        ) : tab === "scripts" ? (
          <ScriptsConsole />
        ) : tab === "debug" ? (
          <DebugPanel />
        ) : tab === "git" ? (
          <ErrorBoundary area="Git panel" kind="panel" recovery={RECOVERY.gitlog}>
            <GitPanel />
          </ErrorBoundary>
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

/**
 * Maximized, the box the panel covers (D1): the workbench right of the activity bar, between the
 * title bar and the status bar; and everything else in it inert (the bars stay usable).
 */
function useWorkbenchBox(on: boolean) {
  const [box, setBox] = useState<{ left: number; top: number; width: number; height: number }>();
  useLayoutEffect(() => {
    if (!on) return;
    const bench = document.querySelector<HTMLElement>("[data-workbench]");
    if (!bench) return;
    const measure = () => {
      const r = bench.getBoundingClientRect();
      const bar = bench.querySelector<HTMLElement>("[data-activity-bar]")?.getBoundingClientRect();
      const left = bar ? bar.right : r.left;
      setBox((b) => (b && b.left === left && b.top === r.top && b.width === r.right - left && b.height === r.height ? b : { left, top: r.top, width: r.right - left, height: r.height }));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(bench);
    window.addEventListener("resize", measure);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [on]);
  useEffect(() => {
    if (!on) return;
    const panel = document.querySelector<HTMLElement>(".rae-bpanel");
    const bench = document.querySelector<HTMLElement>("[data-workbench]");
    if (!panel || !bench) return;
    const made: HTMLElement[] = [];
    for (let node: HTMLElement | null = panel; node && node !== bench; node = node.parentElement) {
      for (const sib of Array.from(node.parentElement?.children ?? [])) {
        if (sib === node || !(sib instanceof HTMLElement) || sib.hasAttribute("data-activity-bar") || sib.inert) continue;
        sib.inert = true;
        made.push(sib);
      }
    }
    return () => made.forEach((el) => (el.inert = false));
  }, [on]);
  return on ? box : undefined;
}

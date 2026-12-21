import { Fragment, type KeyboardEvent, type MouseEvent, useEffect, useMemo, useRef, useState } from "react";
import { type Endpoint, type EndpointSite, methodTone, type PathStep, routeEndpoints, routesCalling, sideWord, stepLabel, summaryLine, whenWord } from "../../graph/routeEndpoints.ts";
import { usePersistentState } from "../../lib/settings.ts";
import { showEndpoints, useEndpointsFocus } from "../../lib/showEndpoints.ts";
import { useExplorer, useRelationFilter } from "../../store.ts";
import { ElementMenuTitle } from "../menus/ElementMenuTitle.tsx";
import { openMenu } from "../menus/menuHost.ts";
import { endpointEntries, headlineEntries, stepOwnEntries } from "./endpointsMenu.tsx";
import { showDetails } from "./showDetails.ts";
import { viewMenuEntries } from "./viewMenu.tsx";
import "./endpoints.css";


/** Opens a step: its line (where it calls the next step) in the code, else its details. */
function openStep(step: PathStep) {
  if (step.line && step.via !== "route") useExplorer.getState().showCode(step.id, step.line);
  else showDetails(step.id);
}

/**
 * The Endpoints section at the top of a route's Call tree and Render tree (CT1): the headline ("6
 * backend requests (4 on load, 2 on actions) · 3 server, 4 client") and a row per endpoint (method,
 * URL template, call sites, where and when it runs); a row unfolds into the call paths, each step
 * opening its file at the line. Right-click on the headline, a row or a step (⇧F10 too).
 */
export function EndpointsSection({ routeId }: { routeId: string }) {
  const snapshot = useExplorer((s) => s.snapshot);
  const index = useExplorer((s) => s.index);
  const filter = useRelationFilter({ allGroups: true }).libraries;
  const data = useMemo(() => (snapshot && index && snapshot.nodes[routeId] ? routeEndpoints(snapshot, index, routeId, filter) : undefined), [snapshot, index, routeId, filter]);
  const [open, setOpen] = usePersistentState<boolean>("rae.endpointsOpen", true);
  const [unfolded, setUnfolded] = useState<{ of?: string; keys: ReadonlySet<string> }>({ keys: new Set() });
  const keys = unfolded.of === routeId ? unfolded.keys : new Set<string>();
  const setKeys = (k: ReadonlySet<string>) => setUnfolded({ of: routeId, keys: k });
  const [usages, setUsages] = useState<{ of?: string; key?: string }>({});
  const usageKey = usages.of === routeId ? usages.key : undefined;
  const box = useRef<HTMLElement>(null);
  // "Show endpoints" from elsewhere: open and scroll here
  const focus = useEndpointsFocus();
  const [seenFocus, setSeenFocus] = useState(focus.seq);
  if (focus.seq !== seenFocus) {
    setSeenFocus(focus.seq);
    if (focus.route === routeId && !open) setOpen(true);
  }
  useEffect(() => {
    if (focus.route === routeId && focus.seq) box.current?.scrollIntoView({ block: "start" });
  }, [focus.seq, focus.route, routeId]);

  if (!snapshot || !data) return null;
  const toggle = (key: string) => {
    const next = new Set(keys);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    setKeys(next);
  };
  const actionsFor = (ep: Endpoint) => ({
    showSites: () => setKeys(new Set([...keys, ep.key])),
    openSite: () => ep.sites[0] && useExplorer.getState().showCode(ep.sites[0].owner, ep.sites[0].line),
    findUsages: () => setUsages({ of: routeId, key: usageKey === ep.key ? undefined : ep.key }),
  });
  const headMenu = (e: MouseEvent) =>
    openMenu(e, headlineEntries(snapshot, data, { expandAll: () => setKeys(new Set(data.endpoints.map((x) => x.key))), collapseAll: () => setKeys(new Set()), showRoute: () => showDetails(routeId) }), "Endpoints");
  const rowKey = (e: KeyboardEvent, ep: Endpoint) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      toggle(ep.key);
    } else if (e.key === "ArrowRight" && !keys.has(ep.key)) toggle(ep.key);
    else if (e.key === "ArrowLeft" && keys.has(ep.key)) toggle(ep.key);
  };
  const stepMenu = (e: MouseEvent, step: PathStep, path: PathStep[], ep: Endpoint) => openMenu(e, viewMenuEntries(step.id, stepOwnEntries(snapshot, step, path, ep, () => openStep(step))), <ElementMenuTitle id={step.id} />);
  const site = (ep: Endpoint, x: EndpointSite, i: number) =>
    x.paths.map((path, j) => (
      <div key={`${i}.${j}`} className="rae-endpoints__path" role="group" aria-label={`Call path ${j + 1}`}>
        <span className="rae-endpoints__badge" data-side={x.side}>
          {x.side}
        </span>
        <span className="rae-endpoints__when" data-when={x.when}>
          {whenWord(x.when)}
        </span>
        {path.map((step, k) => (
          <Fragment key={k}>
            {k > 0 && <span className="rae-endpoints__arrow" aria-hidden>→</span>}
            <button
              type="button"
              className="rae-endpoints__step"
              data-via={step.via}
              data-menu=""
              title={step.line && step.via !== "route" ? `${snapshot.nodes[step.id]?.filePath}:${step.line} — open the code here` : "Show its details"}
              onClick={() => openStep(step)}
              onContextMenu={(e) => stepMenu(e, step, path, ep)}
            >
              {stepLabel(snapshot, step)}
              {step.line && step.via !== "route" ? <span className="rae-endpoints__line">:{step.line}</span> : null}
            </button>
          </Fragment>
        ))}
      </div>
    ));

  return (
    <section ref={box} className="rae-endpoints" aria-label="Endpoints">
      <div className="rae-endpoints__head" role="button" tabIndex={0} data-menu="" aria-expanded={open} onClick={() => setOpen(!open)} onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), setOpen(!open))} onContextMenu={headMenu}>
        <span className="rae-endpoints__fold" data-open={open} aria-hidden />
        <span className="rae-endpoints__title">Endpoints</span>
        <span className="rae-endpoints__summary">{summaryLine(data)}</span>
      </div>
      {open && data.endpoints.length > 0 && (
        <div className="rae-endpoints__list" role="tree" aria-label="Endpoints of this route">
          {data.endpoints.map((ep) => {
            const isOpen = keys.has(ep.key);
            const routes = usageKey === ep.key && index ? routesCalling(snapshot, index, ep.key, filter) : undefined;
            return (
              <Fragment key={ep.key}>
                <div
                  className="rae-endpoints__row"
                  role="treeitem"
                  aria-expanded={isOpen}
                  aria-label={`${ep.method} ${ep.url}`}
                  tabIndex={0}
                  data-menu=""
                  data-key={ep.key}
                  onClick={() => toggle(ep.key)}
                  onKeyDown={(e) => rowKey(e, ep)}
                  onContextMenu={(e) => openMenu(e, endpointEntries(snapshot, data, ep, actionsFor(ep)), `${ep.method} ${ep.url}`)}
                  title={`${ep.method} ${ep.url}${ep.client ? ` · ${ep.client}` : ""} — ${ep.sites.length} call site${ep.sites.length === 1 ? "" : "s"}; click for the call paths`}
                >
                  <span className="rae-endpoints__fold" data-open={isOpen} aria-hidden />
                  <span className="rae-endpoints__method" data-tone={methodTone(ep.method)}>
                    {ep.method}
                  </span>
                  <span className="rae-endpoints__url">{ep.url}</span>
                  <span className="rae-endpoints__count" title={`${ep.sites.length} call site${ep.sites.length === 1 ? "" : "s"}`}>
                    ×{ep.sites.length}
                  </span>
                  <span className="rae-endpoints__badge" data-side={ep.side}>
                    {sideWord(ep.side)}
                  </span>
                  <span className="rae-endpoints__when" data-when={ep.when}>
                    {whenWord(ep.when)}
                  </span>
                </div>
                {isOpen && <div className="rae-endpoints__sites">{ep.sites.map((x, i) => site(ep, x, i))}</div>}
                {routes && (
                  <div className="rae-endpoints__usages" role="group" aria-label="Routes calling it">
                    <span className="rae-endpoints__usages-title">Called by {routes.length === 1 ? "1 route" : `${routes.length} routes`}:</span>
                    {routes.map((u) => (
                      <button
                        key={u.route}
                        type="button"
                        className="rae-endpoints__step"
                        data-menu=""
                        aria-current={u.route === routeId || undefined}
                        onClick={() => (u.route === routeId ? undefined : showEndpoints(u.route))}
                        onContextMenu={(e) => openMenu(e, viewMenuEntries(u.route), <ElementMenuTitle id={u.route} />)}
                      >
                        {snapshot.nodes[u.route]?.route?.url ?? u.route} <span className="rae-endpoints__line">×{u.sites}</span>
                      </button>
                    ))}
                  </div>
                )}
              </Fragment>
            );
          })}
        </div>
      )}
    </section>
  );
}

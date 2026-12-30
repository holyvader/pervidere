import { Fragment, type KeyboardEvent, type MouseEvent, useEffect, useMemo, useRef, useState } from "react";
import { aroundLabel, type Endpoint, type EndpointGroup, endpointGroups, type EndpointWay, fromLabel, methodTone, type PathStep, routeEndpoints, routesCalling, sideWord, stepLabel, stepPlace, summaryLine, whenWord } from "../../graph/routeEndpoints.ts";
import { usePersistentState } from "../../lib/settings.ts";
import { showEndpoints, useEndpointsFocus } from "../../lib/showEndpoints.ts";
import { showNodeCode } from "../../lib/codeEditor.ts";
import { useExplorer, useRelationFilter } from "../../store.ts";
import { ElementMenuTitle } from "../menus/ElementMenuTitle.tsx";
import { openMenu } from "../../lib/menuHost.ts";
import { endpointEntries, headlineEntries, stepOwnEntries, wayEntries } from "./endpointsMenu.tsx";
import { type At, useBackendsOf, useConnectorsOf } from "../backends/useAnswer.ts";
import { showDetails } from "../../lib/showDetails.ts";
import { viewMenuEntries } from "./viewMenu.tsx";
import { BackendAnswer, BackendChip, backendEntriesOf } from "../backends/BackendAnswer.tsx";
import { connectAll, useConnectOffer } from "../../lib/connectorsDraft.ts";
import { ConnectAll } from "../backends/ConnectAll.tsx";
import { useEngine } from "../../lib/agent.ts";
import { nameOf } from "../../lib/assistants.ts";
import "./endpoints.css";


/** Opens a step: its line (where it calls the next step) in the code, else its details. */
function openStep(step: PathStep) {
  if (step.line && step.via !== "route") showNodeCode(step.id, step.line);
  else showDetails(step.id);
}

/** Where and when it runs, in columns that line up from row to row. */
const marks = (side: Endpoint["side"], when: Endpoint["when"]) => (
  <>
    <span className="pv-endpoints__side">
      <span className="pv-endpoints__badge" data-side={side}>
        {sideWord(side)}
      </span>
    </span>
    <span className="pv-endpoints__when">{whenWord(when)}</span>
  </>
);

/**
 * The Endpoints section at the top of a route's Call tree and Render tree (CT1): the headline ("6
 * backend requests (4 on load, 2 on actions) · 3 server, 4 client") and a row per endpoint (method,
 * URL template, the component it starts from, where and when it runs). A row unfolds into one line per
 * call, under the component that starts it; a line unfolds into its steps, each opening its file at the
 * line. Right-click on the headline, a row, a line or a step (⇧F10 too).
 */
export function EndpointsSection({ routeId }: { routeId: string }) {
  const snapshot = useExplorer((s) => s.snapshot);
  const index = useExplorer((s) => s.index);
  const filter = useRelationFilter({ allGroups: true }).libraries;
  const offer = useConnectOffer();
  const engine = useEngine();
  const ai = engine && nameOf(engine);
  // (the project's connectors tell some requests: worked out again when they change)
  const connectors = useConnectorsOf(snapshot);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- routeEndpoints reads the connectors kept with the snapshot
  const data = useMemo(() => (snapshot && index && snapshot.nodes[routeId] ? routeEndpoints(snapshot, index, routeId, filter) : undefined), [snapshot, index, routeId, filter, connectors]);
  const [open, setOpen] = usePersistentState<boolean>("pervidere.endpointsOpen", true);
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

  useBackendsOf(snapshot?.rootDir, snapshot);

  if (!snapshot || !data || !index) return null;
  const at: At = { root: snapshot.rootDir, snapshot, index, chain: [] };
  const toggle = (key: string) => {
    const next = new Set(keys);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    setKeys(next);
  };
  const actionsFor = (ep: Endpoint) => ({
    showSites: () => setKeys(new Set([...keys, ep.key])),
    openSite: () => ep.sites[0] && showNodeCode(ep.sites[0].owner, ep.sites[0].line),
    findUsages: () => setUsages({ of: routeId, key: usageKey === ep.key ? undefined : ep.key }),
  });
  const headMenu = (e: MouseEvent) =>
    openMenu(e, headlineEntries(snapshot, data, { expandAll: () => setKeys(new Set(data.endpoints.map((x) => x.key))), collapseAll: () => setKeys(new Set()), showRoute: () => showDetails(routeId), connect: offer && ai ? { offer, run: connectAll } : undefined }), "Endpoints");
  const rowKey = (e: KeyboardEvent, key: string) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      toggle(key);
    } else if (e.key === "ArrowRight" && !keys.has(key)) toggle(key);
    else if (e.key === "ArrowLeft" && keys.has(key)) toggle(key);
  };
  const stepMenu = (e: MouseEvent, step: PathStep, path: PathStep[], ep: Endpoint) => openMenu(e, viewMenuEntries(step.id, stepOwnEntries(snapshot, step, path, ep, () => openStep(step))), <ElementMenuTitle id={step.id} />);
  const stepButton = (step: PathStep, path: PathStep[], ep: Endpoint, place = false) => (
    <button
      type="button"
      className="pv-endpoints__step"
      data-via={step.via}
      data-menu=""
      title={step.line && step.via !== "route" ? `${snapshot.nodes[step.id]?.filePath}:${step.line} — open the code here` : "Show its details"}
      onClick={() => openStep(step)}
      onContextMenu={(e) => stepMenu(e, step, path, ep)}
    >
      {stepLabel(snapshot, step)}
      {place && <span className="pv-endpoints__line">{stepPlace(snapshot, step)}</span>}
    </button>
  );
  const wayLine = (ep: Endpoint, group: EndpointGroup, way: EndpointWay) => {
    const key = `${ep.key}|${group.start.id}|${way.key}`;
    const isOpen = keys.has(key);
    const calls = way.steps.length > 1 ? way.steps.slice(1) : way.steps;
    const first = calls[0]!;
    const last = calls.at(-1)!;
    const between = calls.length - 2;
    return (
      <Fragment key={key}>
        <div
          className="pv-endpoints__way"
          role="treeitem"
          aria-level={2}
          aria-expanded={isOpen}
          tabIndex={0}
          data-menu=""
          onClick={() => toggle(key)}
          onKeyDown={(e) => rowKey(e, key)}
          onContextMenu={(e) => openMenu(e, wayEntries(snapshot, way, ep, { open: isOpen, toggle: () => toggle(key), openRequest: () => openStep(last) }), `${ep.method} ${ep.url}`)}
          title={isOpen ? "Hide the steps" : "Show each step with its file and line"}
        >
          <span className="pv-endpoints__fold" data-open={isOpen} aria-hidden />
          <span className="pv-endpoints__calls">
            <span className="pv-endpoints__name">{stepLabel(snapshot, first)}</span>
            {first === last ? (
              last.line ? <span className="pv-endpoints__note">sends it at line {last.line}</span> : null
            ) : (
              <>
                <span className="pv-endpoints__arrow" aria-hidden>→</span>
                {between > 0 && (
                  <>
                    <span className="pv-endpoints__chip">{between === 1 ? "1 call" : `${between} calls`}</span>
                    <span className="pv-endpoints__arrow" aria-hidden>→</span>
                  </>
                )}
                <span className="pv-endpoints__name">
                  {stepLabel(snapshot, last)}
                  {last.line ? <span className="pv-endpoints__line">:{last.line}</span> : null}
                </span>
              </>
            )}
          </span>
          {marks(way.site.side, way.site.when)}
        </div>
        {isOpen && (
          <div className="pv-endpoints__trace" role="group" aria-label="Steps" data-tone={methodTone(ep.method)}>
            {way.steps.map((step, i) => (
              <div key={i} className="pv-endpoints__hop">
                {stepButton(step, way.path, ep, true)}
              </div>
            ))}
          </div>
        )}
      </Fragment>
    );
  };
  const groupOf = (ep: Endpoint, group: EndpointGroup) => {
    const key = `${ep.key}|around|${group.start.id}`;
    const isOpen = keys.has(key);
    const label = aroundLabel(group);
    const path = group.ways[0]!.path;
    return (
      <div key={key} className="pv-endpoints__group" role="group" aria-label={`Starts in ${stepLabel(snapshot, group.start)}`}>
        <div className="pv-endpoints__start" onContextMenu={(e) => stepMenu(e, group.start, path, ep)}>
          <span className="pv-endpoints__note">Starts in</span>
          {stepButton(group.start, path, ep)}
          {label && (
            <button type="button" className="pv-endpoints__chip" data-menu="" aria-expanded={isOpen} onClick={() => toggle(key)} title={isOpen ? "Hide them" : "Show them"}>
              {label}
            </button>
          )}
        </div>
        {isOpen &&
          group.around.map((around, i) => (
            <div key={i} className="pv-endpoints__around">
              {around.length === 0 && <span className="pv-endpoints__note">at the top of the route</span>}
              {around.map((step, k) => (
                <Fragment key={k}>
                  {k > 0 && <span className="pv-endpoints__arrow" aria-hidden>›</span>}
                  {stepButton(step, path, ep)}
                </Fragment>
              ))}
            </div>
          ))}
        {group.ways.map((way) => wayLine(ep, group, way))}
      </div>
    );
  };

  return (
    <section ref={box} className="pv-endpoints" aria-label="Endpoints">
      <div className="pv-endpoints__head" role="button" tabIndex={0} data-menu="" aria-expanded={open} onClick={() => setOpen(!open)} onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), setOpen(!open))} onContextMenu={headMenu}>
        <span className="pv-endpoints__fold" data-open={open} aria-hidden />
        <span className="pv-endpoints__title">Endpoints</span>
        <span className="pv-endpoints__summary">{summaryLine(data)}</span>
        <ConnectAll />
      </div>
      {open && data.endpoints.length > 0 && (
        <div className="pv-endpoints__list" role="tree" aria-label="Endpoints of this route">
          {data.endpoints.map((ep) => {
            const isOpen = keys.has(ep.key);
            const groups = endpointGroups(ep);
            const routes = usageKey === ep.key && index ? routesCalling(snapshot, index, ep.key, filter) : undefined;
            return (
              <Fragment key={ep.key}>
                <div
                  className="pv-endpoints__row"
                  role="treeitem"
                  aria-level={1}
                  aria-expanded={isOpen}
                  aria-label={`${ep.method} ${ep.url}`}
                  tabIndex={0}
                  data-menu=""
                  data-key={ep.key}
                  onClick={() => toggle(ep.key)}
                  onKeyDown={(e) => rowKey(e, ep.key)}
                  onContextMenu={(e) => openMenu(e, [...endpointEntries(snapshot, data, ep, actionsFor(ep)), { type: "separator" }, ...backendEntriesOf(at, ep)], `${ep.method} ${ep.url}`)}
                  title={`${ep.method} ${ep.url}${ep.client ? ` · ${ep.client}` : ""} — ${ep.sites.length} call site${ep.sites.length === 1 ? "" : "s"}; click for the calls`}
                >
                  <span className="pv-endpoints__fold" data-open={isOpen} aria-hidden />
                  <span className="pv-endpoints__method" data-tone={methodTone(ep.method)}>
                    {ep.method}
                  </span>
                  <span className="pv-endpoints__url">{ep.url}</span>
                  <BackendChip at={at} ep={ep} />
                  <span className="pv-endpoints__from" title={groups.map((g) => stepLabel(snapshot, g.start)).join(", ")}>
                    {fromLabel(snapshot, groups)}
                  </span>
                  {marks(ep.side, ep.when)}
                </div>
                {isOpen && <BackendAnswer at={at} ep={ep} />}
                {isOpen && <div className="pv-endpoints__sites">{groups.map((g) => groupOf(ep, g))}</div>}
                {routes && (
                  <div className="pv-endpoints__usages" role="group" aria-label="Routes calling it">
                    <span className="pv-endpoints__usages-title">Called by {routes.length === 1 ? "1 route" : `${routes.length} routes`}:</span>
                    {routes.map((u) => (
                      <button
                        key={u.route}
                        type="button"
                        className="pv-endpoints__step"
                        data-menu=""
                        aria-current={u.route === routeId || undefined}
                        onClick={() => (u.route === routeId ? undefined : showEndpoints(u.route))}
                        onContextMenu={(e) => openMenu(e, viewMenuEntries(u.route), <ElementMenuTitle id={u.route} />)}
                      >
                        {snapshot.nodes[u.route]?.route?.url ?? u.route} <span className="pv-endpoints__line">×{u.sites}</span>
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

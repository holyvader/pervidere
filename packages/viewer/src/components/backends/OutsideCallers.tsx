import type { BackendCaller, Snapshot } from "@pervidere/schema";
import { useEffect, useMemo, useState } from "react";
import { endpointsReached, type OutsideCall, outsideCalls } from "../../graph/outsideCallers.ts";
import type { GraphIndex } from "../../graph/relations.ts";
import { servedName } from "../../graph/served.ts";
import { asBackend, loadCallers, openBackendCode, readBackend, useBackends } from "../../lib/backends.ts";
import { displayName } from "../../lib/displayName.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { usePersistentState } from "../../lib/settings.ts";
import { plural } from "../../lib/text.ts";
import { useExplorer, useRelationFilter } from "../../store.ts";
import { callerEntries, callersHeadEntries, outsideCallEntries, reachedEntries } from "./backendMenus.tsx";
import "../views/endpoints.css";
import "./backends.css";

/*
 * Who asks an endpoint of this server from another repository: the projects opened in the app whose
 * `.pervidere/backends.json` names this one. Each is read when it's asked about.
 */

const NONE: BackendCaller[] = [];
function useCallers(root: string | undefined): BackendCaller[] {
  const callers = useBackends((s) => (root ? s.callers[root] : undefined));
  useEffect(() => {
    if (root) void loadCallers(root);
  }, [root]);
  return callers ?? NONE;
}
const press = (act: () => void) => (e: React.KeyboardEvent) => {
  if (e.key !== "Enter" && e.key !== " ") return;
  e.preventDefault();
  act();
};

/** A section under an endpoint's Call tree. Nothing shows when no project names this one. */
export function OutsideCallers({ id }: { id: string }) {
  const snapshot = useExplorer((s) => s.snapshot);
  const callers = useCallers(snapshot?.rootDir);
  const [open, setOpen] = usePersistentState<boolean>("pervidere.outsideCallersOpen", false);
  if (!snapshot || !callers.length) return null;
  const toggle = () => setOpen(!open);
  return (
    <section className="pv-endpoints" aria-label="Asked from other repositories">
      <div className="pv-endpoints__head" role="button" tabIndex={0} data-menu="" aria-expanded={open} onClick={toggle} onKeyDown={press(toggle)} onContextMenu={(e) => openMenu(e, callersHeadEntries(callers, open, toggle), "Asked from other repositories")}>
        <span className="pv-endpoints__fold" data-open={open} aria-hidden />
        <span className="pv-endpoints__title">Asked from</span>
        <span className="pv-endpoints__summary" title="Projects opened in Pervidere whose own list of backends names this one">{callers.map((c) => c.name).join(", ")}</span>
      </div>
      {open && (
        <div className="pv-endpoints__list">
          {callers.map((c) => (
            <CallerCalls key={c.dir} server={snapshot} id={id} who={c} />
          ))}
        </div>
      )}
    </section>
  );
}

/** What one project asks of the endpoint: read now, when it's shown. */
function CallerCalls({ server, id, who }: { server: Snapshot; id: string; who: BackendCaller }) {
  const repo = useBackends((s) => s.repos[who.dir]);
  const filter = useRelationFilter({ allGroups: true }).libraries;
  useEffect(() => void readBackend(who.dir, asBackend(who)), [who]);
  const calls = useMemo(() => (repo?.snapshot && repo.index ? outsideCalls(server, id, who, repo.snapshot, repo.index, filter) : undefined), [repo, server, id, who, filter]);
  const again = () => void readBackend(who.dir, asBackend(who), true);
  return (
    <div className="pv-backend__in" data-caller={who.name}>
      <span className="pv-backend__says" data-menu="" tabIndex={0} data-tone={repo?.state === "failed" ? "bad" : undefined} onContextMenu={(e) => openMenu(e, callerEntries(who, again), who.name)}>
        <b>{who.name}</b>
        {repo?.branch ? ` on ${repo.branch}` : ""}
        {repo?.state === "failed" ? (
          <>
            {" "}
            couldn't be read: {repo.error}{" "}
            <button type="button" className="pv-backend__act" onClick={again}>
              Try again
            </button>
          </>
        ) : !calls ? (
          " is being read…"
        ) : calls.length ? (
          ""
        ) : (
          " doesn't ask it, as far as its code shows"
        )}
      </span>
      {calls?.map((c, i) => (
        <CallLine key={i} c={c} who={who} s={repo!.snapshot!} branch={repo!.branch} />
      ))}
    </div>
  );
}

function CallLine({ c, who, s, branch }: { c: OutsideCall; who: BackendCaller; s: Snapshot; branch?: string }) {
  const n = s.nodes[c.from]!;
  const site = c.endpoint.sites[0];
  // where the request starts: the step the screen's own code makes, else the call itself
  const step = site?.paths[0]?.find((p) => p.via !== "route" && p.line) ?? (site ? { id: site.owner, line: site.line } : undefined);
  const at = step ? s.nodes[step.id] : undefined;
  const name = n.route ? (n.route.kind === "api" ? servedName(n, n.id) : n.route.url) : displayName(n);
  const open = () => at && openBackendCode({ root: s.rootDir, name: who.name, ...(branch ? { branch } : {}), file: at.filePath, ...(step?.line ? { line: step.line } : {}) });
  const request = `${c.endpoint.method} ${c.endpoint.url}`;
  return (
    <span className="pv-backend__says">
      <button type="button" className="pv-backend__act" data-mono="" data-menu="" data-asks={name} title={at ? `${at.filePath}${step?.line ? `:${step.line}` : ""} — open its code, read-only` : undefined} onClick={open} onContextMenu={(e) => openMenu(e, outsideCallEntries(who, name, request, at && `${at.filePath}${step?.line ? `:${step.line}` : ""}`, open), name)}>
        {name}
      </button>
      {c.maybe ? "may ask it" : "asks"} {request}
    </span>
  );
}

/** Compare: the endpoints the changes reach, each with who asks it from other repositories. Nothing shows without such projects. */
export function ChangedEndpoints({ snapshot, index, changes }: { snapshot: Snapshot; index: GraphIndex; changes: Iterable<string> }) {
  const callers = useCallers(snapshot.rootDir);
  const [open, setOpen] = useState(false);
  const [shown, setShown] = useState<string>();
  const ids = useMemo(() => (callers.length ? endpointsReached(snapshot, index, changes) : []), [callers, snapshot, index, changes]);
  if (!ids.length) return null;
  const toggle = () => setOpen(!open);
  return (
    <section className="pv-endpoints pv-backend__reached" aria-label="Endpoints these changes reach">
      <div className="pv-endpoints__head" role="button" tabIndex={0} data-menu="" aria-expanded={open} title={`Asked from ${callers.map((c) => c.name).join(", ")}`} onClick={toggle} onKeyDown={press(toggle)} onContextMenu={(e) => openMenu(e, callersHeadEntries(callers, open, toggle), "Endpoints these changes reach")}>
        <span className="pv-endpoints__fold" data-open={open} aria-hidden />
        <span className="pv-endpoints__summary">These changes reach {plural(ids.length, "endpoint")}: see who asks {ids.length === 1 ? "it" : "them"}</span>
      </div>
      {open && (
        <div className="pv-endpoints__list" role="tree" aria-label="Endpoints these changes reach">
          {ids.map((id) => {
            const on = shown === id;
            const pick = () => setShown(on ? undefined : id);
            return (
              <div key={id}>
                <div className="pv-endpoints__row" role="treeitem" aria-expanded={on} tabIndex={0} data-menu="" data-changed-endpoint={id} onClick={pick} onKeyDown={press(pick)} onContextMenu={(e) => openMenu(e, reachedEntries(servedName(snapshot.nodes[id], id), on, pick), servedName(snapshot.nodes[id], id))}>
                  <span className="pv-endpoints__fold" data-open={on} aria-hidden />
                  <span className="pv-endpoints__url">{servedName(snapshot.nodes[id], id)}</span>
                </div>
                {on && callers.map((c) => <CallerCalls key={c.dir} server={snapshot} id={id} who={c} />)}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

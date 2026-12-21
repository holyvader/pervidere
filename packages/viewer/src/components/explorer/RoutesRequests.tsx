import type { Snapshot } from "@rae/schema";
import { type MouseEvent, useMemo, useState } from "react";
import { allRouteEndpoints, type RequestSort, routeRequestRows, summaryLine } from "../../graph/routeEndpoints.ts";
import { showEndpoints } from "../../lib/showEndpoints.ts";
import { useExplorer } from "../../store.ts";
import { REQUEST_COLUMNS, requestsAreaEntries } from "./routesRequestsMenu.tsx";
import { ElementMenuTitle } from "../menus/ElementMenuTitle.tsx";
import { openMenu } from "../menus/menuHost.ts";
import { viewMenuEntries } from "../views/viewMenu.tsx";
import "./routesRequests.css";

/**
 * The Routes section's "Requests per route" (CT1): every page and API route with how many backend
 * requests it makes (on load / on actions, server / client), sortable by any column, filtered by a
 * route's or an endpoint's text; a click shows the route's endpoints (its Call tree).
 */
export function RoutesRequests({ snapshot }: { snapshot: Snapshot }) {
  const index = useExplorer((s) => s.index);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<{ by: RequestSort; desc: boolean }>({ by: "requests", desc: true });
  const all = useMemo(() => (index ? allRouteEndpoints(snapshot, index) : undefined), [snapshot, index]);
  const rows = useMemo(() => (all ? routeRequestRows(snapshot, all, query, sort.by, sort.desc) : []), [all, snapshot, query, sort]);
  const sortBy = (by: RequestSort) => setSort((cur) => (cur.by === by ? { by, desc: !cur.desc } : { by, desc: by !== "url" }));
  const areaMenu = (e: MouseEvent) => openMenu(e, requestsAreaEntries(rows, sortBy, sort.by), "Requests per route");
  return (
    <div className="rae-reqs" onContextMenu={areaMenu}>
      <input className="rae-reqs__filter" aria-label="Filter routes" placeholder="Filter routes or endpoints…" value={query} onChange={(e) => setQuery(e.target.value)} onContextMenu={(e) => e.stopPropagation()} />
      <table className="rae-reqs__table" aria-label="Requests per route">
        <thead>
          <tr>
            {REQUEST_COLUMNS.map((c) => (
              <th key={c.by} aria-sort={sort.by === c.by ? (sort.desc ? "descending" : "ascending") : undefined}>
                <button type="button" title={c.title} onClick={() => sortBy(c.by)}>
                  {c.label}
                  {sort.by === c.by ? (sort.desc ? " ↓" : " ↑") : ""}
                </button>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr
              key={r.route}
              tabIndex={0}
              data-menu=""
              data-route={r.route}
              title={`${r.url}: ${summaryLine(all!.get(r.route)!)} — click to show its endpoints`}
              onClick={() => showEndpoints(r.route)}
              onKeyDown={(e) => e.key === "Enter" && showEndpoints(r.route)}
              onContextMenu={(e) => openMenu(e, viewMenuEntries(r.route), <ElementMenuTitle id={r.route} />)}
            >
              <td className="rae-reqs__url">{r.url}</td>
              <td className="rae-reqs__n">{r.requests}</td>
              <td className="rae-reqs__n">{r.load}</td>
              <td className="rae-reqs__n">{r.event}</td>
              <td className="rae-reqs__n">{r.server}</td>
              <td className="rae-reqs__n">{r.client}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {!rows.length && <div className="rae-reqs__empty">{query ? "No route matches." : "No routes."}</div>}
    </div>
  );
}

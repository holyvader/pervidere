import { type KeyboardEvent, useMemo } from "react";
import { dbSummary, dbUse } from "../../graph/dbUse.ts";
import { methodTone } from "../../graph/routeEndpoints.ts";
import { servedName } from "../../graph/served.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { usePersistentState } from "../../lib/settings.ts";
import { useServedPick } from "../../lib/showEndpoints.ts";
import { plural } from "../../lib/text.ts";
import { useExplorer, useRelationFilter } from "../../store.ts";
import { ElementMenuTitle } from "../menus/ElementMenuTitle.tsx";
import { servedEntries, servedHeadEntries } from "./servedMenu.tsx";
import "./endpoints.css";
import "./database.css";

/**
 * The endpoints a server's file answers, at the top of its Call tree: a row each, with what it does
 * with the database. One picked: the Call tree, Endpoints and Database below are that endpoint's
 * alone (its middlewares, then its handler); a second click goes back to the whole file.
 */
export function ServedSection({ file, routes, picked }: { file: string; routes: string[]; picked?: string }) {
  const snapshot = useExplorer((s) => s.snapshot);
  const index = useExplorer((s) => s.index);
  const filter = useRelationFilter({ allGroups: true }).libraries;
  const [open, setOpen] = usePersistentState<boolean>("pervidere.servedOpen", true);
  const rows = useMemo(() => (snapshot && index ? routes.map((id) => ({ id, node: snapshot.nodes[id]!, use: dbUse(snapshot, index, id, filter) })) : []), [snapshot, index, routes, filter]);
  if (!snapshot || !index) return null;
  const pick = (id: string | undefined) => useServedPick.setState({ [file]: id });
  const press = (e: KeyboardEvent, act: () => void) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault();
    act();
  };
  return (
    <section className="pv-endpoints pv-served" aria-label="Endpoints it answers">
      <div className="pv-endpoints__head" role="button" tabIndex={0} data-menu="" aria-expanded={open} onClick={() => setOpen(!open)} onKeyDown={(e) => press(e, () => setOpen(!open))} onContextMenu={(e) => openMenu(e, servedHeadEntries(snapshot, routes, { picked, showAll: () => pick(undefined) }), "Endpoints it answers")}>
        <span className="pv-endpoints__fold" data-open={open} aria-hidden />
        <span className="pv-endpoints__title">Answers</span>
        <span className="pv-endpoints__summary">{picked ? `${servedName(snapshot.nodes[picked], picked)}, 1 of ${plural(routes.length, "endpoint")}` : plural(routes.length, "endpoint")}</span>
      </div>
      {open && (
        <div className="pv-endpoints__list" role="listbox" aria-label="Endpoints this file answers">
          {rows.map(({ id, node, use }) => {
            const on = id === picked;
            const toggle = () => pick(on ? undefined : id);
            return (
              <div
                key={id}
                className="pv-endpoints__row"
                role="option"
                aria-selected={on}
                tabIndex={0}
                data-menu=""
                data-route={id}
                title={on ? "Show the whole file again" : "Show this endpoint's calls and database fields alone"}
                onClick={toggle}
                onKeyDown={(e) => press(e, toggle)}
                onContextMenu={(e) => openMenu(e, servedEntries(id, { picked: on, toggle }), <ElementMenuTitle id={id} />)}
              >
                {(node.route!.methods ?? []).map((m) => (
                  <span key={m} className="pv-endpoints__method" data-tone={methodTone(m)}>
                    {m}
                  </span>
                ))}
                <span className="pv-endpoints__url">{node.route!.url}</span>
                {use.calls > 0 && <span className="pv-endpoints__from">{dbSummary(use)}</span>}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

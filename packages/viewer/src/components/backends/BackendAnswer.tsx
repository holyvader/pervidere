import { IconServer } from "@pervidere/design-system/icons";
import type { MenuEntry } from "@pervidere/design-system";
import { addressOf, backendFor, endpointKey } from "../../graph/backendMatch.ts";
import { dbUse, fieldsLine } from "../../graph/dbUse.ts";
import type { Endpoint } from "../../graph/routeEndpoints.ts";
import { openBackends, useBackends } from "../../lib/backends.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { useRelationFilter } from "../../store.ts";
import { I, later } from "../menus/elementMenu.tsx";
import { backendNodeEntries, openPlace } from "./backendMenus.tsx";
import { answerSays, hopOf } from "./RequestRow.tsx";
import { type At, useAnswer } from "./useAnswer.ts";
import "./backends.css";

/*
 * A row of the Endpoints section whose request another repository answers: the repository's name on the row, and
 * once unfolded, its endpoint with the tables and fields it reads and writes.
 */

const callOf = (ep: Endpoint) => ({ via: ep.via, method: ep.method, path: ep.url, ...(ep.base ? { base: ep.base } : {}) });

/** The repository that answers, on the endpoint's row. */
export function BackendChip({ at, ep }: { at: At; ep: Endpoint }) {
  const a = useAnswer(at, callOf(ep), undefined, false);
  return a ? <span className="pv-backend__repo" data-missing={a.dir ? undefined : ""}>→ {a.backend.name}</span> : null;
}

export function BackendAnswer({ at, ep }: { at: At; ep: Endpoint }) {
  const call = callOf(ep);
  const a = useAnswer(at, call, undefined, true);
  const filter = useRelationFilter({ allGroups: true }).libraries;
  if (!a) return null;
  const says = answerSays(at, call, a);
  if (says || a.match?.kind !== "one")
    return (
      <div className="pv-backend__in" data-backend={a.backend.name}>
        <span className="pv-backend__says" data-tone={says?.tone}>{says?.text}</span>
      </div>
    );
  const { endpoint } = a.match;
  const s = a.repo!.snapshot!;
  const inside: At = { root: s.rootDir, snapshot: s, index: a.repo!.index!, chain: [...at.chain, hopOf(a, endpoint.id)] };
  const n = s.nodes[endpoint.id]!;
  const file = n.loc ? n : n.route!.files.route ? (s.nodes[n.route!.files.route] ?? n) : n;
  const use = dbUse(s, inside.index, endpoint.id, filter);
  const name = endpointKey(endpoint);
  return (
    <div className="pv-backend__in" data-backend={a.backend.name}>
      <span className="pv-backend__says">
        Answered by {a.backend.name}
        {a.repo?.branch ? ` on ${a.repo.branch}` : ""}:
        <button type="button" className="pv-backend__act" data-mono="" data-menu="" title={`${file.filePath} — open its code, read-only`} onClick={() => openPlace(inside, file.id, n.loc?.line)} onContextMenu={(e) => openMenu(e, backendNodeEntries(inside, file, name, n.loc?.line), name)}>
          {name}
        </button>
      </span>
      {use.tables.map((t) => (
        <span key={t.id} className="pv-backend__table">
          {t.name} <span>{[t.write && "writes", t.read && "reads", !t.write && !t.read && "looks up"].filter(Boolean).join(", ")}</span> {fieldsLine(t)}
        </span>
      ))}
      {use.unknown.length > 0 && <span className="pv-backend__says">And raw SQL, whose tables can't be told from the code.</span>}
      {!use.calls && <span className="pv-backend__says">No call to a database was found in it.</span>}
    </div>
  );
}

/** Its own entry in the endpoint's menu. */
export function backendEntriesOf(at: At, ep: Endpoint): MenuEntry[] {
  const address = addressOf(callOf(ep));
  const a = backendFor(useBackends.getState().lists[at.root]?.backends ?? [], callOf(ep), address);
  return [{ type: "item", value: "backend", label: a ? `Change the backend ${a.backend.name}…` : "Say which backend answers it…", icon: <IconServer size={I} />, onSelect: later(() => openBackends(at.root, a ? { edit: a.backend.name } : { add: { answers: address } })) }];
}

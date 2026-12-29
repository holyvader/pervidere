import { IconServer } from "@pervidere/design-system/icons";
import type { MenuEntry } from "@pervidere/design-system";
import { type AgentEngine, ENGINE_NAME } from "@pervidere/schema";
import { useState } from "react";
import { addressOf, backendFor, endpointKey } from "../../graph/backendMatch.ts";
import { connectorWord } from "../../graph/connectors.ts";
import { dbUse, fieldsLine } from "../../graph/dbUse.ts";
import { type Endpoint, routeEndpoints } from "../../graph/routeEndpoints.ts";
import { openBackends, useBackends } from "../../lib/backends.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { useRelationFilter } from "../../store.ts";
import { I, later } from "../menus/menuParts.ts";
import { backendNodeEntries, openPlace, requestEntries } from "./backendMenus.tsx";
import { answerSays, hopOf, wentThrough } from "./RequestRow.tsx";
import { type At, useAnswer } from "./useAnswer.ts";
import "./backends.css";

/*
 * A row of the Endpoints section whose request another repository answers: the repository's name on the row, and
 * once unfolded, its endpoint with the tables and fields it reads and writes.
 */

const callOf = (ep: Endpoint) => ({ via: ep.via, method: ep.method, path: ep.url, ...(ep.base ? { base: ep.base } : {}) });

/** The repository that answers, on the endpoint's row. */
export function BackendChip({ at, ep }: { at: At; ep: Endpoint }) {
  const a = useAnswer(at, callOf(ep), undefined, false, ep.connector);
  // (a request a connector tells says who said so, beside where it goes)
  const word = ep.connector ? connectorWord(ep.connector, (e) => ENGINE_NAME[e as AgentEngine] ?? e) : undefined;
  return (
    <>
      {a && <span className="pv-backend__repo" data-missing={a.dir ? undefined : ""}>→ {a.backend.name}</span>}
      {word && <span className="pv-backend__told" data-state={ep.connector!.state} title={`The code doesn't tell this request: it's ${word}${ep.connector!.why ? `\n${ep.connector!.why}` : ""}`}>{word}</span>}
    </>
  );
}

export function BackendAnswer({ at, ep }: { at: At; ep: Endpoint }) {
  const call = callOf(ep);
  const a = useAnswer(at, call, undefined, true, ep.connector);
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
  const hop = hopOf(a, endpoint.id);
  const inside: At = { root: s.rootDir, snapshot: s, index: a.repo!.index!, chain: [...at.chain, hop] };
  const n = s.nodes[endpoint.id]!;
  const file = n.loc ? n : n.route!.files.route ? (s.nodes[n.route!.files.route] ?? n) : n;
  if (wentThrough(at, hop)) return <div className="pv-backend__in"><span className="pv-backend__says">{endpointKey(endpoint)} of {a.backend.name} again: the requests go round in a circle.</span></div>;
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
      {n.route!.openapi?.answers && (
        <span className="pv-backend__table">
          <span>answers with</span> {n.route!.openapi.answers.type} <span>{n.route!.openapi.answers.fields.map((f) => f.name).join(", ")}</span>
        </span>
      )}
      {!use.calls && !n.route!.openapi && <span className="pv-backend__says">No call to a database was found in it.</span>}
      {routeEndpoints(s, inside.index, endpoint.id, filter).endpoints.map((x) => (
        <Onward key={x.key} at={inside} ep={x} />
      ))}
    </div>
  );
}

/** A request the backend makes itself: it goes on the same way. */
function Onward({ at, ep }: { at: At; ep: Endpoint }) {
  const [open, setOpen] = useState(false);
  const a = useAnswer(at, callOf(ep), undefined, false);
  const name = `${ep.method} ${ep.url}`;
  const site = ep.sites[0];
  return (
    <>
      <span className="pv-backend__says">
        {at.chain.at(-1)!.name} asks
        <button type="button" className="pv-backend__act" data-mono="" data-menu="" data-onward={name} aria-expanded={a ? open : undefined} onClick={() => (a ? setOpen(!open) : openPlace(at, site?.owner, site?.line))} onContextMenu={(e) => openMenu(e, requestEntries(at, { ...callOf(ep), line: site?.line ?? 1 }, a, a?.address ?? ep.url, site?.owner ?? ""), name)}>
          {name}
          {a ? ` → ${a.backend.name}` : ""}
        </button>
        {!a && "and doesn't say which repository answers it"}
      </span>
      {open && a && <BackendAnswer at={at} ep={ep} />}
    </>
  );
}

/** Its own entry in the endpoint's menu. */
export function backendEntriesOf(at: At, ep: Endpoint): MenuEntry[] {
  const address = addressOf(callOf(ep));
  const a = backendFor(useBackends.getState().lists[at.root]?.backends ?? [], callOf(ep), address);
  return [{ type: "item", value: "backend", label: a ? `Change the backend ${a.backend.name}…` : "Say which backend answers it…", icon: <IconServer size={I} />, onSelect: later(() => openBackends(at.root, a ? { edit: a.backend.name } : { add: { answers: address } })) }];
}

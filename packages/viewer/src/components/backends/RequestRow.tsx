import { type AgentEngine, type ApiCall, type ApiField, ENGINE_NAME, type OpenApiInfo } from "@pervidere/schema";
import { Folded } from "./Folded.tsx";
import { type KeyboardEvent, type ReactNode, useState } from "react";
import { addressUnknown, type EndpointRef, endpointKey } from "../../graph/backendMatch.ts";
import { type CallRow, callTree } from "../../graph/callTree.ts";
import { callWords } from "../../graph/dbUse.ts";
import { runsFor } from "../../graph/served.ts";
import { cloneBackend, openBackends, readBackend, readDirOf } from "../../lib/backends.ts";
import { declaredLine } from "../../lib/callCode.ts";
import { displayName } from "../../lib/displayName.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { CallName, CallSignature, CloseBrace, Declared, IndentGuides, signatureText, Tok, Url } from "../views/callParts.tsx";
import { connectorHealth, connectorWord } from "../../graph/connectors.ts";
import { movedIn, useConnectors } from "../../lib/connectors.ts";
import { useEngine } from "../../lib/agent.ts";
import { nameOf } from "../../lib/assistants.ts";
import { askConnector, backendDbEntries, backendNodeEntries, candidateEntries, fieldEntries, openPlace, pickEndpoint, requestEntries, setConnector, type Told } from "./backendMenus.tsx";
import { type Answer, type At, type Hop, trailText, useAnswer } from "./useAnswer.ts";
import "./backends.css";

/*
 * A request in the call tree. When the project says which repository answers it, it unfolds there: the endpoint,
 * what it calls, the tables and fields it reads and writes. The repository is read when the first request into it
 * unfolds. Its code opens read-only.
 */

/** Levels of a backend open at first, under its endpoint. */
const OPEN_DEPTH = 2;

/** The gutter's line number: opens that line. */
function LineNo({ at, from, line }: { at: At; from?: string; line?: number }) {
  const n = from ? at.snapshot.nodes[from] : undefined;
  if (!n || !line) return <span className="pv-calls__ln" />;
  return (
    <button type="button" className="pv-calls__ln" title={`Called at ${n.filePath}:${line} — open the code here${at.chain.length ? ", read-only" : ""}`} aria-label={`Open ${n.filePath} at line ${line}`} onClick={(e) => (e.stopPropagation(), openPlace(at, n.id, line))}>
      {line}
    </button>
  );
}

const Fold = ({ open, toggle }: { open?: boolean; toggle?: () => void }) => (
  <span
    className="pv-calls__fold"
    aria-hidden
    data-open={open}
    onClick={(e) => {
      if (!toggle) return;
      e.stopPropagation();
      toggle();
    }}
  />
);

function foldKeys(e: KeyboardEvent, open: boolean, toggle: (() => void) | undefined, act?: () => void) {
  if (e.target !== e.currentTarget) return;
  if (e.key === "Enter" || e.key === " ") {
    e.preventDefault();
    (act ?? toggle)?.();
  } else if (toggle && ((e.key === "ArrowRight" && !open) || (e.key === "ArrowLeft" && open))) {
    e.preventDefault();
    toggle();
  }
}

export function RequestRow({ at, call, path, owner, level, indent, number, told = NOT_TOLD }: { at: At; call: ApiCall; path?: string; owner: string; level: number; indent: number; number?: ReactNode; told?: Told }) {
  const [open, setOpen] = useState(false);
  const engine = useEngine();
  const ai = engine && nameOf(engine);
  const connector = told.connector;
  // out of date: the function it hangs on changed since it was said, or a line it quoted isn't there any more
  const moved = useConnectors((c) => movedIn(c, at.root));
  const stale = !!connector && !at.chain.length && connectorHealth(at.snapshot, connector, moved) === "outdated";
  const toldNow = stale ? { ...told, stale } : told;
  const a = useAnswer(at, call, path, open, connector);
  const toggle = () => setOpen(!open);
  const shown = path ?? call.path;
  const by = call.through ? `through ${call.through}` : call.via === "fetch" ? "fetch" : `${call.client ?? call.via}${call.via === "trpc" ? " · tRPC" : ""}`;
  // what the code doesn't tell: a connector's word for it, or that one can be set (the project's own requests only)
  const word = connector ? connectorWord(connector, (e) => ENGINE_NAME[e as AgentEngine] ?? e) : undefined;
  const untold = !connector && !!told.way?.length && !at.chain.length;
  return (
    <>
      <div
        role="treeitem"
        aria-level={level}
        aria-expanded={a ? open : undefined}
        aria-label={`${call.method} ${shown}${word ? `, ${word}` : ""}${a ? `, answered by ${a.backend.name}` : ""}`}
        tabIndex={0}
        data-menu=""
        data-request={`${call.method} ${shown}`}
        data-connector={connector ? (stale ? "outdated" : connector.state) : told.spare && !at.chain.length ? "spare" : undefined}
        className="pv-rtree__row pv-calls__row"
        title={`${connector ? `${word![0]!.toUpperCase()}${word!.slice(1)}: the code doesn't tell this request${connector.why ? `\n${connector.why}` : ""}${stale ? "\nThe code changed since it was said: right-click to say it's still right, or to have it checked again" : ""}\n` : ""}${a ? `${a.address}\nAnswered by ${a.backend.name}: ${open ? "hide" : "show"} what happens there` : `${call.base ? `${call.base} + ${shown}\n` : ""}${untold ? "The code doesn't tell which request this is. Right-click to set it" : "A request to a server. Right-click to say which repository answers it"}`}`}
        onClick={a ? toggle : undefined}
        onKeyDown={(e) => foldKeys(e, open, a && toggle)}
        onContextMenu={(e) => openMenu(e, requestEntries(at, call, a, a?.address ?? shown, owner, toldNow), `${call.method} ${shown}`)}
      >
        {number ?? <LineNo at={at} from={owner} line={call.line} />}
        <Fold open={a ? open : undefined} toggle={a && toggle} />
        <span className="pv-calls__src">
          <IndentGuides depth={indent} />
          <Tok k="kw">{`${call.method} `}</Tok>
          <Tok k="str">'</Tok>
          <Url url={shown} />
          <Tok k="str">'</Tok>
          <Tok k="punct">{a && open ? " {" : ";"}</Tok>
          {a && (
            <span className="pv-backend__repo" data-missing={a.dir ? undefined : ""}>
              → {a.backend.name}
            </span>
          )}
          {word && (
            <span className="pv-backend__told" data-state={stale ? "outdated" : connector!.state} data-told="">
              {word}
              {stale ? " · check it" : ""}
            </span>
          )}
          <Tok k="cmt">{`  // ${by}${a ? "" : untold ? " · the code doesn't tell which request" : " · API, ends here"}`}</Tok>
          {untold && (
            <button type="button" className="pv-backend__act pv-backend__set" data-connector-set="" title="Say which request this is, and which endpoint answers it" onClick={(e) => (e.stopPropagation(), setConnector(at, told))}>
              Set it…
            </button>
          )}
          {untold && ai && (
            <button type="button" className="pv-backend__act pv-backend__set" data-connector-ask="" title={`${ai} reads the code and says which request this is, for you to review`} onClick={(e) => (e.stopPropagation(), askConnector(at, told, call, shown))}>
              Ask {ai}…
            </button>
          )}
        </span>
      </div>
      {a && open && (
        <>
          <Answered at={at} call={call} a={a} level={level + 1} indent={indent + 1} />
          <CloseBrace indent={indent} />
        </>
      )}
    </>
  );
}

const NOT_TOLD: Told = {};

/** A sentence in the tree, with what can be done about it. */
function Says({ indent, children, tone }: { indent: number; children: ReactNode; tone?: "bad" }) {
  return (
    <div className="pv-calls__row pv-calls__brace" role="presentation">
      <span className="pv-calls__ln" />
      <span className="pv-calls__fold" />
      <span className="pv-calls__src">
        <IndentGuides depth={indent} />
        <span className="pv-backend__says" data-tone={tone}>
          {children}
        </span>
      </span>
    </div>
  );
}

export function hopOf(a: Answer, endpoint: string): Hop {
  const s = a.repo?.snapshot;
  const n = s?.nodes[endpoint];
  const file = n?.loc ? n : n?.route?.files.route ? (s!.nodes[n.route.files.route] ?? n) : n;
  return { name: a.backend.name, dir: readDirOf(a.dir!, a.backend), ...(a.repo?.branch ? { branch: a.repo.branch } : {}), endpoint, ...(file ? { file: file.filePath } : {}), ...(n?.loc ? { line: n.loc.line } : {}) };
}
/** Whether the way here went through this endpoint already: it's shown once. */
export const wentThrough = (at: At, hop: Hop) => at.chain.some((h) => h.dir === hop.dir && h.endpoint === hop.endpoint);

/** Why there's no endpoint to show, with what helps; undefined: there is one. */
export function answerSays(at: At, call: Pick<ApiCall, "method">, a: Answer): { text: ReactNode; tone?: "bad" } | undefined {
  const { name } = a.backend;
  const act = (label: string, run: () => void) => (
    <button type="button" className="pv-backend__act" onClick={(e) => (e.stopPropagation(), run())}>
      {label}
    </button>
  );
  if (!a.dir)
    return {
      text: (
        <>
          {name} isn't on this computer. {a.backend.git && act("Clone it…", () => cloneBackend(at.root, a.backend))} {act("Choose its folder…", () => openBackends(at.root, { edit: name, choose: true }))}
        </>
      ),
    };
  if (a.repo?.state === "failed")
    return {
      tone: "bad",
      text: (
        <>
          {name} couldn't be read: {a.repo.error} {act("Try again", () => void readBackend(a.dir!, a.backend, true))} {act("Change this backend…", () => openBackends(at.root, { edit: name }))}
        </>
      ),
    };
  if (!a.match) return { text: `Reading ${name}…` };
  const where = `${name}${a.repo?.branch ? ` on ${a.repo.branch}` : ""}`;
  if (a.match.kind === "none" && addressUnknown(a.address))
    return { text: `The code only passes this address on (${a.address}), so it can't be told which endpoint of ${where} answers.` };
  if (a.match.kind === "none")
    return {
      text: (
        <>
          No endpoint of {where} answers {call.method} {a.rest || "/"}. {act("Read it again", () => void readBackend(a.dir!, a.backend, true))}
        </>
      ),
    };
  if (a.match.kind === "several")
    return {
      text: (
        <>
          It can't be told which endpoint of {where} answers. Pick it, and the choice is kept in {at.chain.at(-1)?.name ?? "the project"}:
          {a.match.endpoints.slice(0, 12).map((e: EndpointRef) => {
            const use = () => void pickEndpoint(at.root, a, call.method, e);
            return (
              <button key={endpointKey(e)} type="button" className="pv-backend__act" data-mono="" data-menu="" onClick={(x) => (x.stopPropagation(), use())} onContextMenu={(x) => openMenu(x, candidateEntries(e, use), endpointKey(e))}>
                {endpointKey(e)}
              </button>
            );
          })}
          {a.match.endpoints.length > 12 && ` and ${a.match.endpoints.length - 12} more`}
        </>
      ),
    };
  return undefined;
}

function Answered({ at, call, a, level, indent }: { at: At; call: ApiCall; a: Answer; level: number; indent: number }) {
  const says = answerSays(at, call, a);
  if (says || a.match?.kind !== "one") return <Says indent={indent} tone={says?.tone}>{says?.text}</Says>;
  const { endpoint } = a.match;
  const s = a.repo!.snapshot!;
  const n = s.nodes[endpoint.id]!;
  const hop = hopOf(a, endpoint.id);
  // it comes back to where it's been: shown once
  const again = wentThrough(at, hop);
  const inside: At = { root: s.rootDir, snapshot: s, index: a.repo!.index!, chain: [...at.chain, hop] };
  const file = n.loc ? n : n.route!.files.route ? s.nodes[n.route!.files.route] : n;
  const line = n.loc?.line;
  const name = endpointKey(endpoint);
  const runs = again ? [] : runsFor(s, n);
  return (
    <>
      <div
        role="treeitem"
        aria-level={level}
        tabIndex={0}
        data-menu=""
        data-endpoint={name}
        className="pv-rtree__row pv-calls__row"
        title={`${hop.name}, ${file?.filePath ?? n.filePath} — open its code, read-only`}
        onClick={() => openPlace(inside, file?.id, line)}
        onKeyDown={(e) => foldKeys(e, false, undefined, () => openPlace(inside, file?.id, line))}
        onContextMenu={(e) => openMenu(e, backendNodeEntries(inside, file ?? n, name, line), name)}
      >
        <LineNo at={inside} from={file?.id} line={line} />
        <Fold />
        <span className="pv-calls__src">
          <IndentGuides depth={indent} />
          <Tok k="kw">{`${endpoint.method} `}</Tok>
          <Url url={endpoint.url} />
          <Tok k="cmt">{`  // ${inside.chain.length > 1 ? trailText(inside) : hop.name}${hop.branch ? ` · ${hop.branch}` : ""} · ${(file ?? n).filePath.split("/").pop()}`}</Tok>
        </span>
      </div>
      {again && <Says indent={indent}>It's the endpoint above again: the requests go round in a circle.</Says>}
      {!again && n.route!.openapi && <ApiFields info={n.route!.openapi} indent={indent} level={level} name={hop.name} />}
      {!again && !n.route!.openapi && !runs.length && <Says indent={indent}>Its handler isn't {hop.name}'s own code.</Says>}
      {runs.map((x, i) => {
        const to = s.nodes[x.id];
        const at0 = to && declaredLine(to, x.member);
        const row: CallRow = { kind: "el", id: x.id, via: "call", kids: callTree(s, inside.index, x.id, x.member).rows, ...(x.member ? { member: x.member } : {}), ...(at0 ? { site: { from: x.id, line: at0 } } : {}) };
        return to ? <BackendRow key={i} at={inside} row={row} level={level} indent={indent} depth={0} /> : null;
      })}
    </>
  );
}

/** An endpoint known from an OpenAPI file: what it takes and answers, a field a row. */
function ApiFields({ info, indent, level, name }: { info: OpenApiInfo; indent: number; level: number; name: string }) {
  const parts = [
    ...(info.query?.length ? [{ key: "query", word: "takes in its address", type: undefined, fields: info.query }] : []),
    ...(info.takes ? [{ key: "takes", word: "takes", type: info.takes.type, fields: info.takes.fields }] : []),
    ...(info.answers ? [{ key: "answers", word: `answers ${info.answers.status === "default" ? "" : `${info.answers.status} `}with`, type: info.answers.type, fields: info.answers.fields }] : []),
  ];
  return (
    <>
      {parts.map((p) => (
        <FieldRow key={p.key} field={{ name: p.word, type: p.type ?? "", fields: p.fields }} indent={indent} level={level} head />
      ))}
      <Says indent={indent}>
        From {name}'s OpenAPI file{info.summary ? `: ${info.summary}` : ""}. Its code and its database aren't in it.
      </Says>
    </>
  );
}
function FieldRow({ field: f, indent, level, head }: { field: ApiField; indent: number; level: number; head?: boolean }) {
  const [open, setOpen] = useState(!!head);
  const toggle = f.fields?.length ? () => setOpen(!open) : undefined;
  return (
    <>
      <div role="treeitem" aria-level={level} aria-expanded={toggle ? open : undefined} tabIndex={0} data-menu="" data-field={f.name} className="pv-rtree__row pv-calls__row" onClick={toggle} onKeyDown={(e) => foldKeys(e, open, toggle)} onContextMenu={(e) => openMenu(e, fieldEntries(f, toggle && { open, toggle }), f.name)}>
        <span className="pv-calls__ln" />
        <Fold open={toggle ? open : undefined} toggle={toggle} />
        <span className="pv-calls__src">
          <IndentGuides depth={indent} />
          {head ? <Tok k="cmt">{`// ${f.name}${f.type ? " " : ""}`}</Tok> : <Tok k="prop">{`${f.name}${f.optional ? "?" : ""}`}</Tok>}
          {!head && <Tok k="punct">: </Tok>}
          {f.type && <Tok k="type">{f.type}</Tok>}
        </span>
      </div>
      {open && f.fields?.map((x) => <FieldRow key={x.name} field={x} indent={indent + 1} level={level + 1} />)}
    </>
  );
}

/** A row of a backend's call tree, and what's under it. */
function BackendRow({ at, row, level, indent, depth }: { at: At; row: CallRow; level: number; indent: number; depth: number }) {
  const [open, setOpen] = useState(depth < OPEN_DEPTH);
  const s = at.snapshot;
  if (row.kind === "api") return <RequestRow at={at} call={row.call} path={row.path} owner={row.owner} level={level} indent={indent} />;
  if (row.kind === "db")
    return (
      <div role="treeitem" aria-level={level} tabIndex={0} data-menu="" className="pv-rtree__row pv-calls__row" title={`A call to the database\n${row.call.name}.${row.call.op}: ${callWords(row.call)}`} onClick={() => openPlace(at, row.owner, row.call.line)} onKeyDown={(e) => foldKeys(e, false, undefined, () => openPlace(at, row.owner, row.call.line))} onContextMenu={(e) => openMenu(e, backendDbEntries(at, row.call, row.owner), `${row.call.name}.${row.call.op}`)}>
        <LineNo at={at} from={row.owner} line={row.call.line} />
        <Fold />
        <span className="pv-calls__src">
          <IndentGuides depth={indent} />
          <Tok k="type">{row.call.name}</Tok>
          <Tok k="punct">.</Tok>
          <Tok k="fn">{row.call.op}</Tok>
          <Tok k="punct">();</Tok>
          <Tok k="cmt">{`  // ${callWords(row.call)}`}</Tok>
        </span>
      </div>
    );
  // (a library's call, a context: the backend's own code is what's asked about)
  if (row.kind !== "el") return null;
  const n = s.nodes[row.id];
  if (!n) return null;
  const kids = row.kids.filter((k) => k.kind === "el" || k.kind === "api" || k.kind === "db");
  const toggle = kids.length ? () => setOpen(!open) : undefined;
  const name = row.member ? `${displayName(n)}.${row.member}` : displayName(n);
  const line = declaredLine(n, row.member);
  const go = () => openPlace(at, n.id, line);
  return (
    <>
      <div
        role="treeitem"
        aria-level={level}
        aria-expanded={toggle ? open : undefined}
        tabIndex={0}
        data-menu=""
        className="pv-rtree__row pv-calls__row"
        title={`${signatureText(n, row.member)}${n.filePath} — open its code, read-only`}
        onClick={go}
        onKeyDown={(e) => foldKeys(e, open, toggle, go)}
        onContextMenu={(e) => openMenu(e, backendNodeEntries(at, n, name, line, row.site), name)}
      >
        <LineNo at={at} from={row.site?.from} line={row.site?.line} />
        <Fold open={toggle ? open : undefined} toggle={toggle} />
        <span className="pv-calls__src">
          <IndentGuides depth={indent} />
          <CallName name={name} of={n} />
          <CallSignature owner={n} member={row.member} />
          {/* as in the project's own rows (CallTreeView): the closed body's mark opens the row, not the code (CONN-14) */}
          {toggle && !open ? (
            <>
              {" "}
              <Folded toggle={toggle} />
            </>
          ) : (
            <Tok k="punct">{toggle ? " {" : ";"}</Tok>
          )}
          <Tok k="cmt">
            {"  // "}
            <Declared n={n} member={row.member} open={() => go()} />
          </Tok>
        </span>
      </div>
      {toggle && open && (
        <>
          {kids.map((k, i) => (
            <BackendRow key={i} at={at} row={k} level={level + 1} indent={indent + 1} depth={depth + 1} />
          ))}
          <CloseBrace indent={indent} />
        </>
      )}
    </>
  );
}

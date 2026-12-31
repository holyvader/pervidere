import type { MenuEntry } from "@pervidere/design-system";
import { IconAgent, IconBranch, IconCopy, IconDownload, IconEdit, IconFile, IconFolderOpen, IconOpen, IconPlus, IconRescan, IconServer, IconTrash } from "@pervidere/design-system/icons";
import type { ApiCall, ApiField, Backend, BackendCaller, BackendElsewhere, Connector, ConnectorProof, ConnectorWork, DbCall, GraphNode } from "@pervidere/schema";
import { type EndpointRef, endpointKey, requestKey, REST } from "../../graph/backendMatch.ts";
import { callersOf, type CallRow } from "../../graph/callTree.ts";
import { openRequests, workOf } from "../../graph/connectorWork.ts";
import { type ConnectorIssue, connectorKey, connectorsOf, nodeAt, placeOf, seenOf } from "../../graph/connectors.ts";
import { callWords } from "../../graph/dbUse.ts";
import { movedIn, openConnector, saveConnectors, useConnectors, withConnector, withoutConnector } from "../../lib/connectors.ts";
import { acceptConnect, closeConnect, connectAll, type ConnectOffer, connectOffer, connectRequests, dropConnect, stopConnect, tickedOf, tickProposal, useConnect } from "../../lib/connectorsDraft.ts";
import { cloneBackend, closeBackends, openBackendCode, openBackends, readBackend, readDirOf, repoIdOf, saveBackends } from "../../lib/backends.ts";
import { read } from "../../lib/projects.ts";
import { showNodeCode } from "../../lib/codeEditor.ts";
import { useExplorer } from "../../store.ts";
import { copyText, groups, I, later } from "../menus/menuParts.ts";
import { askClaudeAbout } from "../menus/textMenu.tsx";
import type { Answer, At } from "./useAnswer.ts";

/*
 * Right-click menus of what leads into a backend's repository, in the standing order: navigate · the place's own ·
 * copy · Ask Claude · destructive last. Pure builders: tested in test/backends.test.ts.
 */

const item = (value: string, label: string, onSelect: () => void, extra: Partial<Extract<MenuEntry, { type: "item" }>> = {}): MenuEntry => ({ type: "item", value, label, onSelect: later(onSelect), ...extra });

export const openAsProject = (dir: string) => void read(dir, {});
const at = (file: string, line?: number) => `${file.split("/").pop()}${line ? `:${line}` : ""}`;

/** Opens a place where a row is: the project's in Code, a backend's read-only. */
export function openPlace(where: At, file: string | undefined, line?: number) {
  const n = file ? where.snapshot.nodes[file] : undefined;
  if (!n) return;
  const hop = where.chain.at(-1);
  if (hop) openBackendCode({ root: where.snapshot.rootDir, name: hop.name, ...(hop.branch ? { branch: hop.branch } : {}), file: n.filePath, ...(line ? { line } : {}), trail: where.chain.map((h) => ({ name: h.name, root: h.dir, ...(h.branch ? { branch: h.branch } : {}), ...(h.file ? { file: h.file } : {}), ...(h.line ? { line: h.line } : {}) })) });
  else showNodeCode(n.id, line);
}

/** Keeps which endpoint answers a request in the project's file. */
export async function pickEndpoint(root: string, a: Answer, method: string, e: EndpointRef | undefined): Promise<void> {
  const error = await saveBackends(root, (list) =>
    list.map((b) => {
      if (b.name !== a.backend.name) return b;
      const { picks = {}, ...rest } = b;
      const { [requestKey(method, a.address)]: _old, ...others } = picks;
      const next = e ? { ...others, [requestKey(method, a.address)]: endpointKey(e) } : others;
      return { ...rest, ...(Object.keys(next).length ? { picks: next } : {}) };
    }),
  );
  if (error) useExplorer.getState().notify(error, "failed");
}

/** What the call tree knows of a request the code doesn't tell, or a connector tells (CallRow's api row). */
export type Told = Pick<Extract<CallRow, { kind: "api" }>, "connector" | "spare" | "way"> & {
  /** Its connector may be out of date: the code changed since it was said. */
  stale?: boolean;
};

/** Opens the dialog that sets by hand what a request is: the functions on the way to it are where it can hang. */
export function setConnector(where: At, told: Told) {
  const way = (told.way ?? []).flatMap((w) => {
    const n = where.snapshot.nodes[w.id];
    return n && n.kind !== "module" ? [{ ...placeOf(n, w.member), callers: callersOf(where.snapshot, where.index, w.id).length }] : [];
  });
  if (way.length) openConnector({ root: where.root, way, ...(told.connector ? { was: told.connector } : {}) });
}
const changeConnectors = async (where: Pick<At, "root" | "snapshot">, change: (list: Connector[]) => Connector[]) => {
  const error = await saveConnectors(where.root, change, where.snapshot);
  if (error) useExplorer.getState().notify(error, "failed");
};
/** Opens a line a connector rests on, in Code. */
export function showProof(proof: Pick<ConnectorProof, "file" | "line">, s = useExplorer.getState().snapshot) {
  const n = s && Object.values(s.nodes).find((x) => x.filePath === proof.file && x.kind === "module");
  if (!n) return useExplorer.getState().notify(`${proof.file} isn't in the project as it was read`, "warning");
  closeConnect();
  showNodeCode(n.id, proof.line);
}
const showWhy = (where: At, c: Connector) => c.because?.[0] && showProof(c.because[0], where.snapshot);

/** Asks an assistant what this request is: the dialog, for this request on this way. */
export const askConnector = (where: At, told: Told, call: ApiCall, address: string) => told.way?.length && connectRequests(workOf(where.snapshot, { way: told.way, method: call.method, address, line: call.line }));
/** Every request of the project the code doesn't tell and no connector does. */
export const openWork = (where: Pick<At, "snapshot" | "index">): ConnectorWork[] => openRequests(where.snapshot, where.index, connectorsOf(where.snapshot).index, connectorsOf(where.snapshot).n);

/** A request in the list to connect: Copy ▸. */
export const workEntries = (w: ConnectorWork): MenuEntry[] =>
  groups(
    [item("open", "Open where it's sent", () => showProof({ file: w.sends.file, line: w.line }), { icon: <IconFile size={I} />, hint: at(w.sends.file, w.line) })],
    [{ type: "submenu", value: "copy", label: "Copy", icon: <IconCopy size={I} />, entries: [item("copy-request", "The request", () => copyText(`${w.method} ${w.address}`, "the request")), item("copy-sender", "The sender", () => copyText(`${w.sends.file}:${w.line} ${w.sends.name}`, "the sender"))] }],
  );
/** A proposed connector in the review: its lines · keep or leave · Copy ▸. */
export const proposalEntries = (c: Connector, on: boolean): MenuEntry[] =>
  groups(
    (c.because ?? []).map((p, i) => item(`proof-${i}`, i ? "Open the next quoted line" : "Open the quoted line", () => showProof(p), { icon: <IconFile size={I} />, hint: at(p.file, p.line) })),
    [item("tick", on ? "Leave this one out" : "Keep this one", () => tickProposal(connectorKey(c), !on))],
    [
      {
        type: "submenu",
        value: "copy",
        label: "Copy",
        icon: <IconCopy size={I} />,
        entries: [item("copy-request", "The request", () => copyText(`${c.request.method} ${c.request.path}`, "the request")), ...(c.endpoint ? [item("copy-endpoint", "The endpoint", () => copyText(c.endpoint!, "the endpoint"))] : []), ...(c.why ? [item("copy-why", "The reason", () => copyText(c.why!, "the reason"))] : [])],
      },
    ],
  );
/** The Connect requests dialog, by what it shows: stop · accept · discard last. */
export const connectDialogEntries = (s: Pick<ReturnType<typeof useConnect.getState>, "draft" | "off">): MenuEntry[] => {
  const n = tickedOf(s).length;
  return groups(
    s.draft?.state === "working" ? [item("stop", "Stop", () => void stopConnect())] : [],
    s.draft?.state === "ready" ? [item("accept", n ? `Accept ${n}` : "Accept", () => void acceptConnect(), { disabled: !n })] : [],
    [item("close", "Close", closeConnect)],
    s.draft && s.draft.state !== "working" ? [item("drop", s.draft.state === "ready" ? "Discard all" : "Forget it", () => void dropConnect(), { icon: <IconTrash size={I} /> })] : [],
  );
};

/** Says a connector is still right as the code is now: it isn't out of date any more. A line it quoted that is gone goes with it. */
export const stillRight = (where: Pick<At, "root" | "snapshot">, c: Connector) => {
  const moved = movedIn(useConnectors.getState(), where.root).includes(connectorKey(c));
  const { because: _, seen: _was, ...rest } = c;
  const seen = seenOf(where.snapshot, c.from);
  return changeConnectors(where, (all) => withConnector(all, { ...rest, ...(c.because && !moved ? { because: c.because } : {}), ...(seen ? { seen } : {}) }));
};
export const removeConnector = (where: Pick<At, "root" | "snapshot">, c: Connector) => changeConnectors(where, (all) => withoutConnector(all, c));

/** A connector's own entries, on its request: change · why · still right; and Remove, which goes last. */
export function connectorEntries(where: At, told: Told): { own: MenuEntry[]; last: MenuEntry[] } {
  const c = told.connector;
  // (only the project's own requests: a backend's are its own project's to say)
  if (where.chain.length) return { own: [], last: [] };
  // the code tells the request now: the connector that was for it can go
  if (!c) return { own: told.way?.length ? [item("connect", "Set what this request is…", () => setConnector(where, told), { icon: <IconEdit size={I} />, note: "The code doesn't tell" })] : [], last: told.spare ? [item("disconnect", "Remove the connector it had", () => void removeConnector(where, told.spare!), { icon: <IconTrash size={I} />, note: "No longer needed" })] : [] };
  return {
    own: [
      item("connect", "Change what this request is…", () => setConnector(where, told), { icon: <IconEdit size={I} /> }),
      ...(c.because?.length ? [item("why", "Show why", () => showWhy(where, c), { icon: <IconFile size={I} />, hint: at(c.because[0]!.file, c.because[0]!.line) })] : []),
      ...(c.state === "suggested" ? [item("confirm", "Confirm it", () => void changeConnectors(where, (all) => withConnector(all, { ...c, state: "confirmed" })))] : []),
      ...(told.stale ? [item("still", "It's still right", () => void stillRight(where, c), { note: "The code changed since" })] : []),
    ],
    last: [item("disconnect", "Remove the connector", () => void removeConnector(where, c), { icon: <IconTrash size={I} /> })],
  };
}

/** A connector to look at, in the Backends dialog: open its function · still right · Copy ▸ · Remove last. */
export const issueEntries = (where: Pick<At, "root" | "snapshot">, c: Connector, issue: ConnectorIssue): MenuEntry[] => {
  const n = nodeAt(where.snapshot, c.from);
  const request = `${c.request.method} ${c.request.path}`;
  return groups(
    [...(n ? [item("open", "Open its function", () => (closeBackends(), showNodeCode(n.id)), { icon: <IconFile size={I} />, hint: at(c.from.file) })] : []), ...(c.because?.length && issue !== "gone" ? [item("why", "Show why", () => (closeBackends(), showProof(c.because![0]!, where.snapshot)), { icon: <IconFile size={I} /> })] : [])],
    issue === "outdated" ? [item("still", "It's still right", () => void stillRight(where, c))] : [],
    [{ type: "submenu", value: "copy", label: "Copy", icon: <IconCopy size={I} />, entries: [item("copy-request", "The request", () => copyText(request, "the request")), item("copy-from", "Its function", () => copyText(`${c.from.file} ${c.from.name}`, "the function"))] }],
    [item("disconnect", "Remove the connector", () => void removeConnector(where, c), { icon: <IconTrash size={I} /> })],
  );
};

/** The dialog that sets a connector: Copy ▸. */
export const connectorDialogEntries = (request: string, endpoint: string): MenuEntry[] =>
  groups([{ type: "submenu", value: "copy", label: "Copy", icon: <IconCopy size={I} />, entries: [item("copy-request", "The request", () => copyText(request, "the request")), ...(endpoint ? [item("copy-endpoint", "The endpoint", () => copyText(endpoint, "the endpoint"))] : [])] }]);

/** A request: Open the call · what its backend offers, and its connector · Copy ▸ · Ask Claude · Remove the connector. */
export function requestEntries(where: At, call: ApiCall, a: Answer | undefined, address: string, owner: string, told: Told = {}): MenuEntry[] {
  const from = where.chain.at(-1)?.name;
  const text = `${call.method} ${address}`;
  const n = where.snapshot.nodes[owner];
  const connector = connectorEntries(where, told);
  return groups(
    [item("open", "Open the call", () => openPlace(where, owner, call.line), { icon: <IconFile size={I} />, ...(n ? { hint: at(n.filePath, call.line) } : {}) })],
    connector.own,
    a
      ? [
          ...(a.dir ? [item("as-project", `Open ${a.backend.name} as a project`, () => openAsProject(readDirOf(a.dir!, a.backend)), { icon: <IconFolderOpen size={I} /> }), item("again", `Read ${a.backend.name} again`, () => void readBackend(a.dir!, a.backend, true), { icon: <IconRescan size={I} /> })] : a.backend.git ? [item("clone", `Clone ${a.backend.name}…`, () => cloneBackend(where.root, a.backend), { icon: <IconDownload size={I} /> })] : []),
          ...(a.match?.kind === "one" && a.match.picked ? [item("unpick", "Forget the endpoint picked for it", () => void pickEndpoint(where.root, a, call.method, undefined))] : []),
          item("edit", "Change this backend…", () => openBackends(where.root, { edit: a.backend.name }), { icon: <IconEdit size={I} /> }),
        ]
      : [item("add", "Say which backend answers it…", () => openBackends(where.root, { add: { answers: address } }), { icon: <IconServer size={I} />, ...(from ? { note: `Kept in ${from}` } : {}) })],
    [
      {
        type: "submenu",
        value: "copy",
        label: "Copy",
        icon: <IconCopy size={I} />,
        entries: [item("copy-address", "Address", () => copyText(address, "the address")), item("copy-request", "Method and address", () => copyText(text, "the request"))],
      },
    ],
    [...(!where.chain.length && told.way?.length && (!told.connector || told.stale) ? [item("ask-connect", told.connector ? "Ask Claude to check it again…" : "Ask Claude what this request is…", () => askConnector(where, told, call, told.connector ? "{…}" : address), { icon: <IconAgent size={I} /> }), ...(told.connector ? [] : allEntries(connectOffer(useConnect.getState(), useExplorer.getState().snapshot?.rootDir)))] : []), item("ask", "Ask Claude about this request", () => askClaudeAbout(`${text}${n ? ` (${n.filePath}:${call.line})` : ""}${a ? `, answered by ${a.backend.name}${a.match?.kind === "one" ? `: ${endpointKey(a.match.endpoint)}` : ""}` : ""}`), { icon: <IconAgent size={I} /> })],
    connector.last,
  );
}

/** A function of a backend, or its endpoint: Open the code, read-only · Copy ▸ · Ask Claude. */
export function backendNodeEntries(where: At, n: GraphNode, name: string, line?: number, call?: { from: string; line: number }): MenuEntry[] {
  const hop = where.chain.at(-1)!;
  const place = `${n.filePath}${line ? `:${line}` : ""}`;
  const from = call ? where.snapshot.nodes[call.from] : undefined;
  return groups(
    [
      item("open", "Open its code, read-only", () => openPlace(where, n.id, line), { icon: <IconFile size={I} />, hint: at(n.filePath, line) }),
      ...(from ? [item("open-call", "Open the call, read-only", () => openPlace(where, from.id, call!.line), { hint: at(from.filePath, call!.line) })] : []),
    ],
    [item("as-project", `Open ${hop.name} as a project`, () => openAsProject(hop.dir), { icon: <IconFolderOpen size={I} /> })],
    [{ type: "submenu", value: "copy", label: "Copy", icon: <IconCopy size={I} />, entries: [item("copy-name", "Name", () => copyText(name, "the name")), item("copy-path", "Path in the repository", () => copyText(place, "the path"))] }],
    [item("ask", "Ask Claude about it", () => askClaudeAbout(`${name} in ${hop.name}${hop.branch ? ` (${hop.branch})` : ""}, ${hop.dir}: ${place}`), { icon: <IconAgent size={I} /> })],
  );
}

/** A backend's call to its database. */
export function backendDbEntries(where: At, call: DbCall, owner: string): MenuEntry[] {
  const hop = where.chain.at(-1)!;
  const n = where.snapshot.nodes[owner];
  const words = `${call.name}.${call.op}: ${callWords(call)}`;
  return groups(
    [item("open", "Open the call, read-only", () => openPlace(where, owner, call.line), { icon: <IconFile size={I} />, ...(n ? { hint: at(n.filePath, call.line) } : {}) })],
    [item("copy", "Copy what it does", () => copyText(words, "what the call does"), { icon: <IconCopy size={I} /> })],
    [item("ask", "Ask Claude about this call", () => askClaudeAbout(`${hop.name}, ${n?.filePath ?? owner}:${call.line}\n${words}`), { icon: <IconAgent size={I} /> })],
  );
}

/** An endpoint that could be the one: Use it · Copy. */
export const candidateEntries = (e: EndpointRef, use: () => void): MenuEntry[] =>
  groups([item("use", "This one answers it", use)], [item("copy", "Copy the endpoint", () => copyText(endpointKey(e), "the endpoint"), { icon: <IconCopy size={I} /> })]);

/** A part of `answers`, in words. */
export const answersWord = (a: string) => (a === REST ? "every other address" : a);

/** A backend of another project, in the dialog. */
export function elsewhereEntries(o: BackendElsewhere, dir: string | undefined, add: () => void): MenuEntry[] {
  const { name, git } = o.backend;
  return groups(
    dir ? [item("as-project", "Open as a project", () => (closeBackends(), openAsProject(readDirOf(dir, o.backend))), { icon: <IconFolderOpen size={I} /> })] : [],
    [item("add", "Add it to this project", add, { icon: <IconPlus size={I} /> })],
    [{ type: "submenu", value: "copy", label: "Copy", icon: <IconCopy size={I} />, entries: [item("copy-name", "Name", () => copyText(name, "the name")), ...(git ? [item("copy-git", "Repository address", () => copyText(git, "the address"))] : []), ...(dir ? [item("copy-dir", "Folder", () => copyText(dir, "the folder"))] : [])] }],
    [item("ask", "Ask Claude about this backend", () => askClaudeAbout(`The backend ${name}${git ? ` (${repoIdOf(git)})` : ""} of ${o.project}${dir ? `; its copy is in ${dir}` : ""}`), { icon: <IconAgent size={I} /> })],
  );
}

/** A backend's row in the dialog. */
export function backendEntries(b: Backend, dir: string | undefined, branch: string | undefined, act: { edit: () => void; remove: () => void; choose: () => void; clone: () => void; forget?: () => void; use?: () => void }): MenuEntry[] {
  return groups(
    dir ? [item("as-project", "Open as a project", () => (closeBackends(), openAsProject(readDirOf(dir, b))), { icon: <IconFolderOpen size={I} /> })] : [],
    [
      ...(act.use ? [item("use", "This one answers the request", act.use, { icon: <IconServer size={I} /> })] : []),
      item("edit", "Change…", act.edit, { icon: <IconEdit size={I} /> }),
      ...(dir || !b.git ? [] : [item("clone", "Clone…", act.clone, { icon: <IconDownload size={I} /> })]),
      item("choose", dir ? "Use another folder…" : "Choose its folder…", act.choose, { icon: <IconFolderOpen size={I} /> }),
      ...(act.forget ? [item("forget", "Forget its folder", act.forget)] : []),
    ],
    [
      {
        type: "submenu",
        value: "copy",
        label: "Copy",
        icon: <IconCopy size={I} />,
        entries: [
          item("copy-name", "Name", () => copyText(b.name, "the name")),
          ...(b.git ? [item("copy-git", "Repository address", () => copyText(b.git!, "the address"))] : []),
          ...(dir ? [item("copy-dir", "Folder", () => copyText(dir, "the folder"))] : []),
          ...(branch ? [item("copy-branch", "Branch", () => copyText(branch, "the branch"), { icon: <IconBranch size={I} /> })] : []),
        ],
      },
    ],
    [item("ask", "Ask Claude about this backend", () => askClaudeAbout(`The backend ${b.name}${b.git ? ` (${repoIdOf(b.git)})` : ""} answers ${b.answers.map(answersWord).join(", ")}${dir ? `; its copy is in ${dir}` : ""}`), { icon: <IconAgent size={I} /> })],
    [item("remove", "Remove from this project…", act.remove, { icon: <IconTrash size={I} /> })],
  );
}

/** The dialog's own area, and its code's. */
/** On a request the code doesn't tell: all of the project's at once (CONN-12), or what an assistant is at or proposed for them. */
export function allEntries(offer: ConnectOffer | undefined, run: () => void = connectAll): MenuEntry[] {
  if (!offer || (offer.kind === "connect" && offer.n < 2)) return [];
  return [offer.kind === "connect" ? item("ask-connect-all", `Connect all ${offer.n} untold requests` + " with Claude", run, { icon: <IconAgent size={I} /> }) : item("connect-review", offer.kind === "review" ? `Review ${offer.n === 1 ? "the proposal" : `the ${offer.n} proposals`} for untold requests…` : "Show the requests being connected…", run, { icon: <IconAgent size={I} /> })];
}

export const dialogEntries = (add: () => void, again: () => void, connect?: { n: number; run: () => void }): MenuEntry[] =>
  groups([item("add", "Add a backend…", add, { icon: <IconPlus size={I} /> }), item("again", "Read the list again", again, { icon: <IconRescan size={I} /> })], connect?.n ? [item("ask-connect", (connect.n === 1 ? "Connect 1 request" : `Connect ${connect.n} requests`) + " with Claude", connect.run, { icon: <IconAgent size={I} /> })] : []);
export const backendCodeEntries = (selected: string, place: string, dir: string, name: string): MenuEntry[] =>
  groups(
    [item("as-project", `Open ${name} as a project`, () => openAsProject(dir), { icon: <IconOpen size={I} /> })],
    [...(selected ? [item("copy-sel", "Copy", () => copyText(selected, "the selection"), { icon: <IconCopy size={I} /> })] : []), item("copy-path", "Copy the path", () => copyText(place, "the path"))],
    [item("ask", selected ? "Ask Claude about selection" : "Ask Claude about this file", () => askClaudeAbout(selected ? `${name}, ${place}\n${selected}` : `${name}: ${dir}/${place}`), { icon: <IconAgent size={I} /> })],
  );

/** A repository in the trail over a backend's code. */
export const crumbEntries = (name: string, go: () => void, dir?: string): MenuEntry[] =>
  groups([item("go", dir ? "Go to its endpoint" : "Back to the project", go), ...(dir ? [item("as-project", `Open ${name} as a project`, () => openAsProject(dir), { icon: <IconOpen size={I} /> })] : [])], [item("copy", "Copy its name", () => copyText(name, "the name"), { icon: <IconCopy size={I} /> })]);

/** The section of who asks an endpoint from other repositories. */
export const callersHeadEntries = (callers: BackendCaller[], open: boolean, toggle: () => void): MenuEntry[] =>
  groups([item("toggle", open ? "Hide them" : "Show who asks", toggle)], [item("copy", "Copy the projects' names", () => copyText(callers.map((c) => c.name).join(", "), "the names"), { icon: <IconCopy size={I} /> })]);
export const callerEntries = (c: BackendCaller, again: () => void): MenuEntry[] =>
  groups([item("as-project", `Open ${c.name} as a project`, () => openAsProject(c.dir), { icon: <IconFolderOpen size={I} /> })], [item("again", `Read ${c.name} again`, again, { icon: <IconRescan size={I} /> })], [item("copy", "Copy its folder", () => copyText(c.dir, "the folder"), { icon: <IconCopy size={I} /> })]);
export const outsideCallEntries = (c: BackendCaller, name: string, request: string, place: string | undefined, open: () => void): MenuEntry[] =>
  groups(
    [item("open", "Open its code, read-only", open, { icon: <IconFile size={I} />, disabled: !place, ...(place ? { hint: place.split("/").pop() } : {}) })],
    [item("as-project", `Open ${c.name} as a project`, () => openAsProject(c.dir), { icon: <IconFolderOpen size={I} /> })],
    [item("copy", "Copy who asks", () => copyText(`${c.name} ${name}: ${request}${place ? ` (${place})` : ""}`, "who asks"), { icon: <IconCopy size={I} /> })],
    [item("ask", "Ask Claude about this request", () => askClaudeAbout(`${name} in ${c.name}${place ? `, ${c.dir}/${place}` : ""} asks ${request}`), { icon: <IconAgent size={I} /> })],
  );
/** An endpoint the comparison's changes reach. */
export const reachedEntries = (name: string, open: boolean, toggle: () => void): MenuEntry[] =>
  groups([item("toggle", open ? "Hide who asks it" : "Show who asks it", toggle)], [item("copy", "Copy the endpoint", () => copyText(name, "the endpoint"), { icon: <IconCopy size={I} /> })], [item("ask", "Ask Claude about it", () => askClaudeAbout(`${name}, which these changes reach`), { icon: <IconAgent size={I} /> })]);
/** A field of what an endpoint takes or answers, from its OpenAPI file. */
export function fieldEntries(f: ApiField, fold?: { open: boolean; toggle: () => void }): MenuEntry[] {
  const lines = (x: ApiField, d: number): string[] => [`${"  ".repeat(d)}${x.name}${x.optional ? "?" : ""}${x.type ? `: ${x.type}` : ""}`, ...(x.fields ?? []).flatMap((y) => lines(y, d + 1))];
  const all = lines(f, 0).join("\n");
  return groups(fold && [item("toggle", fold.open ? "Hide its fields" : "Show its fields", fold.toggle)], [item("copy", f.fields?.length ? "Copy with its fields" : "Copy the field", () => copyText(all, "the fields"), { icon: <IconCopy size={I} /> })], [item("ask", "Ask Claude about it", () => askClaudeAbout(all), { icon: <IconAgent size={I} /> })]);
}

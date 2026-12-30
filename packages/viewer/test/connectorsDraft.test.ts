import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { MenuEntry } from "@pervidere/design-system";
import type { Connector, ConnectorsDraft, Snapshot } from "@pervidere/schema";
import { scan } from "../../scanner/src/scan.ts";
import { allEntries, connectDialogEntries, dialogEntries, openWork, proposalEntries, requestEntries, workEntries } from "../src/components/backends/backendMenus.tsx";
import type { At } from "../src/components/backends/useAnswer.ts";
import { type CallRow, callTree } from "../src/graph/callTree.ts";
import { indexConnectors, setConnectors } from "../src/graph/connectors.ts";
import { openRequests, requestsWord, WAYS, WAYS_ALL, workOf } from "../src/graph/connectorWork.ts";
import { WAYS_MAX, WAYS_TOTAL, WORK_MAX, workProblem } from "../../scanner/src/connectorsDraft.ts";
import { buildIndex } from "../src/graph/relations.ts";
import { menuFor } from "../src/lib/assistantMenus.ts";
import { connectOffer, offerLabel, tickedOf } from "../src/lib/connectorsDraft.ts";
import { CONNECTOR_FILES } from "./connectorFixture.ts";
import { Folded } from "../src/components/backends/Folded.tsx";

const getBooking: Connector = { from: { file: "src/api/bookings.ts", name: "getBooking" }, sends: { file: "src/api/send.ts", name: "send" }, request: { method: "GET", path: "/bookings/{id}" }, by: "hand", state: "confirmed" };
const proposed: Connector = { ...getBooking, from: { file: "src/api/bookings.ts", name: "cancelBooking" }, request: { method: "POST", path: "/bookings/{id}/cancel" }, backend: "shop-api", endpoint: "POST /v1/bookings/:id/cancel", because: [{ file: "src/api/client.ts", line: 4, text: "cancelBooking: {" }, { file: "src/api/bookings.ts", line: 3, text: "call(" }], why: "The registry says so.", by: "codex" };

let dir: string;
const snaps: Snapshot[] = [];
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "pv-connect-"));
  for (const [p, text] of Object.entries(CONNECTOR_FILES)) {
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), text);
  }
  for (const mergeSingleExport of [true, false]) snaps.push(await scan(dir, { cache: false, types: false, mergeSingleExport }));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

type Api = Extract<CallRow, { kind: "api" }>;
const apis = (rows: CallRow[]): Api[] => rows.flatMap((r) => (r.kind === "api" ? [r] : r.kind === "el" ? apis(r.kids) : []));
const labels = (l: MenuEntry[]): string[] => l.flatMap((e) => (e.type === "item" ? [String(e.label)] : e.type === "submenu" ? [String(e.label), ...labels(e.entries).map((x) => `  ${x}`)] : []));
const names = (way: { name: string }[]) => way.map((p) => p.name).join(" > ");

test("CONN-14 a backend row's closed {…} opens the row and the click goes no further, so the row doesn't open its code", () => {
  let opened = 0;
  let stopped = 0;
  const el = Folded({ toggle: () => opened++ });
  expect(el.props.children).toBe("{…}");
  expect(el.props.className).toBe("pv-calls__folded");
  el.props.onClick({ stopPropagation: () => stopped++ });
  expect([opened, stopped]).toEqual([1, 1]);
  el.props.onDoubleClick({ stopPropagation: () => stopped++ });
  expect([opened, stopped]).toEqual([1, 2]);
});

describe("connectors proposed by an assistant", () => {
  test("CONN-13 what the app asks about is never refused for its size: a sender with hundreds of ways to it is taken", () => {
    expect(WAYS).toBeLessThanOrEqual(WAYS_MAX);
    expect(WAYS_ALL).toBeLessThanOrEqual(WAYS_TOTAL);
    const s = snaps[0]!;
    const index = buildIndex(s);
    // a generated client: one sender, a way per operation (Bart's project had 93 to one request)
    const real = openRequests(s, index, undefined)[0]!;
    const step = real.ways[0]![0]!;
    const way = (i: number) => [{ ...step, name: `op${i}` }, ...real.ways[0]!.slice(1)];
    expect(workProblem([{ ...real, ways: Array.from({ length: 93 }, (_, i) => way(i)) }], [])).toBeUndefined();
    expect(workProblem([{ ...real, ways: Array.from({ length: WAYS }, (_, i) => way(i)) }], [])).toBeUndefined();
    expect(workProblem(Array.from({ length: WORK_MAX }, () => ({ ...real, ways: Array.from({ length: WAYS_ALL / WORK_MAX }, (_, i) => way(i)) })), [])).toBeUndefined();
  });

  test("CONN-12 the open project's untold requests are offered at once wherever requests are shown; an assistant at work, then its proposals, come before a new ask, and only for their own project", () => {
    const work = openRequests(snaps[0]!, buildIndex(snaps[0]!), undefined);
    const draft = (state: ConnectorsDraft["state"], proposals: Connector[]): ConnectorsDraft => ({ id: "d1", state, engine: "codex", at: 1, asked: 3, proposals, left: [] });
    const st = { root: "/p", draft: undefined as ConnectorsDraft | undefined, untold: work, untoldRoot: "/p" };
    expect(connectOffer(st, "/p")).toEqual({ kind: "connect", n: work.length });
    expect(connectOffer(st, "/other")).toBeUndefined();
    expect(connectOffer(st, undefined)).toBeUndefined();
    expect(connectOffer({ ...st, draft: draft("working", []) }, "/p")).toEqual({ kind: "working", n: 3 });
    expect(connectOffer({ ...st, draft: draft("ready", [proposed, getBooking]) }, "/p")).toEqual({ kind: "review", n: 2 });
    // (nothing proposed: they can be asked about again; another project's proposals aren't this one's)
    expect(connectOffer({ ...st, draft: draft("ready", []) }, "/p")).toEqual({ kind: "connect", n: work.length });
    expect(connectOffer({ ...st, root: "/other", draft: draft("ready", [proposed]) }, "/p")).toEqual({ kind: "connect", n: work.length });
    expect(connectOffer({ ...st, untold: [], draft: draft("ready", [proposed]) }, "/p")).toEqual({ kind: "review", n: 1 });
    // on an untold request's own menu (one request is what "Ask Claude what this request is…" is for)
    expect(labels(allEntries({ kind: "connect", n: 3 }))).toEqual(["Connect all 3 untold requests with Claude"]);
    expect(labels(allEntries({ kind: "connect", n: 1 }))).toEqual([]);
    expect(labels(allEntries({ kind: "review", n: 2 }))).toEqual(["Review the 2 proposals for untold requests…"]);
    expect(labels(allEntries({ kind: "working", n: 3 }))).toEqual(["Show the requests being connected…"]);
    expect(labels(allEntries(undefined))).toEqual([]);
    expect(offerLabel({ kind: "connect", n: 3 }, "Codex")).toBe("Connect 3 requests…");
    expect(offerLabel({ kind: "connect", n: 1 }, "Codex")).toBe("Connect 1 request…");
    expect(offerLabel({ kind: "review", n: 2 }, "Codex")).toBe("Review 2 proposals…");
    expect(offerLabel({ kind: "working", n: 3 }, "Gemini")).toBe("Gemini is connecting requests…");
  });

  test("CONN-7 the work: the sender once, with every way to it; a way a connector tells, or the code, isn't asked about", () => {
    for (const s of snaps) {
      const index = buildIndex(s);
      const all = openRequests(s, index, undefined);
      expect(all.map((w) => [`${w.method} ${w.address}`, w.sends.name, w.sends.file, w.line])).toEqual([["GET {input}", "send", "src/api/send.ts", 2]]);
      // the same answer until the connectors change
      expect(openRequests(s, index, undefined)).toBe(all);
      // (Known's way to the same sender is told by the code)
      expect(all[0]!.ways.map(names).sort()).toEqual(["Cancel > cancelBooking > call", "Page > getBooking > call"]);
      const withOne = openRequests(s, index, indexConnectors([getBooking]));
      expect(withOne[0]!.ways.map(names)).toEqual(["Cancel > cancelBooking > call"]);
      const both = [getBooking, { ...getBooking, from: proposed.from }];
      expect(openRequests(s, index, indexConnectors(both))).toEqual([]);
    }
    expect([requestsWord(1), requestsWord(3)]).toEqual(["1 request", "3 requests"]);
  });

  test("CONN-7 one request of the call tree is asked about on the way it's shown on", () => {
    const s = snaps[1]!;
    const index = buildIndex(s);
    const cancel = Object.values(s.nodes).find((n) => n.name === "Cancel" && n.kind !== "module")!;
    const [row] = apis(callTree(s, index, cancel.id).rows);
    const work = workOf(s, { way: row!.way!, method: row!.call.method, address: "{input}", line: row!.call.line });
    expect(work).toHaveLength(1);
    expect(work[0]!.ways.map(names)).toEqual(["Cancel > cancelBooking > call"]);
    setConnectors(s, []);
    expect(openWork({ snapshot: s, index }).map((w) => w.sends.name)).toEqual(["send"]);
  });

  test("CONN-6 the menus: an untold request, the Backends dialog; and for the other assistants as for Claude", () => {
    const s = snaps[1]!;
    const index = buildIndex(s);
    const at: At = { root: s.rootDir, snapshot: s, index, chain: [] };
    const cancel = Object.values(s.nodes).find((n) => n.name === "Cancel" && n.kind !== "module")!;
    const [row] = apis(callTree(s, index, cancel.id).rows);
    const untold = requestEntries(at, row!.call, undefined, "{input}", row!.owner, row);
    expect(labels(untold).filter((l) => l.startsWith("Ask"))).toEqual(["Ask Claude what this request is…", "Ask Claude about this request"]);
    // told by a connector, or inside a backend: there's nothing to ask
    expect(labels(requestEntries(at, row!.call, undefined, "/x", row!.owner, { ...row, connector: getBooking })).filter((l) => l.startsWith("Ask"))).toEqual(["Ask Claude about this request"]);
    expect(labels(requestEntries({ ...at, chain: [{ name: "api", dir: "/api", endpoint: "e" }] }, row!.call, undefined, "{input}", row!.owner, row)).filter((l) => l.startsWith("Ask"))).toEqual(["Ask Claude about this request"]);
    expect(labels(dialogEntries(() => {}, () => {}, { n: 3, run: () => {} }))).toEqual(["Add a backend…", "Read the list again", "Connect 3 requests with Claude"]);
    expect(labels(dialogEntries(() => {}, () => {}, { n: 0, run: () => {} }))).toEqual(["Add a backend…", "Read the list again"]);
    // AI-2: named after the assistant in use, the others one step away; it starts a job of its own, so a busy chat doesn't stop it
    const asks: string[] = [];
    const others = { on: ["claude", "codex", "gemini"] as const, busy: true, askAs: (e: string, run: () => void, apart: boolean) => (asks.push(`${e} ${apart}`), run()) };
    const forCodex = menuFor(untold, "codex", others);
    expect(labels(forCodex).filter((l) => /Ask \w+ what this request is/.test(l))).toEqual(["Ask Codex what this request is…", "  Ask Claude what this request is…", "  Ask Gemini what this request is…"]);
    const more = forCodex.find((e) => e.type === "submenu" && String(e.label).startsWith("Ask another")) as Extract<MenuEntry, { type: "submenu" }>;
    const gemini = more.entries.find((e) => e.type === "item" && e.label === "Ask Gemini what this request is…") as Extract<MenuEntry, { type: "item" }>;
    expect(gemini.disabled).toBeFalsy();
    expect(labels(menuFor(dialogEntries(() => {}, () => {}, { n: 1, run: () => {} }), "gemini", others))).toContain("Connect 1 request with Gemini");
  });

  test("CONN-8 the review's menus: a proposal's quoted lines, keep or leave, Copy; the dialog's by what it shows, Discard last", () => {
    expect(labels(proposalEntries(proposed, true))).toEqual(["Open the quoted line", "Open the next quoted line", "Leave this one out", "Copy", "  The request", "  The endpoint", "  The reason"]);
    expect(labels(proposalEntries({ ...getBooking, because: [] }, false))).toEqual(["Keep this one", "Copy", "  The request"]);
    expect(labels(workEntries({ sends: getBooking.sends, method: "GET", address: "{input}", line: 2, ways: [] }))).toEqual(["Open where it's sent", "Copy", "  The request", "  The sender"]);
    const draft = (state: ConnectorsDraft["state"]): ConnectorsDraft => ({ id: "1", state, engine: "codex", at: 0, asked: 2, proposals: state === "ready" ? [proposed, { ...proposed, from: getBooking.from }] : [], left: [] });
    expect(labels(connectDialogEntries({ off: [] }))).toEqual(["Close"]);
    expect(labels(connectDialogEntries({ draft: draft("working"), off: [] }))).toEqual(["Stop", "Close"]);
    expect(labels(connectDialogEntries({ draft: draft("failed"), off: [] }))).toEqual(["Close", "Forget it"]);
    expect(labels(connectDialogEntries({ draft: draft("ready"), off: [] }))).toEqual(["Accept 2", "Close", "Discard all"]);
    // unticked ones aren't kept
    const off = ["src/api/bookings.ts#getBooking > src/api/send.ts#send"];
    expect(tickedOf({ draft: draft("ready"), off }).map((c) => c.from.name)).toEqual(["cancelBooking"]);
    expect(labels(connectDialogEntries({ draft: draft("ready"), off }))).toEqual(["Accept 1", "Close", "Discard all"]);
  });
});

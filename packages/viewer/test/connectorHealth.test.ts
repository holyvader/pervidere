import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { MenuEntry } from "@pervidere/design-system";
import type { Connector, Snapshot } from "@pervidere/schema";
import { scan } from "../../scanner/src/scan.ts";
import { connectorEntries, issueEntries, requestEntries } from "../src/components/backends/backendMenus.tsx";
import type { At } from "../src/components/backends/useAnswer.ts";
import { type CallRow, callTree } from "../src/graph/callTree.ts";
import { connectorHealth, indexConnectors, ISSUE_WORDS, seenOf } from "../src/graph/connectors.ts";
import { connectorIssues, mayBeOpen, newRequests, openRequests, readRequests } from "../src/graph/connectorWork.ts";
import { buildIndex } from "../src/graph/relations.ts";
import { CONNECTOR_FILES } from "./connectorFixture.ts";

const send = { file: "src/api/send.ts", name: "send" };
const at = (name: string, file = "src/api/bookings.ts") => ({ file, name });
const base = { sends: send, request: { method: "GET", path: "/bookings/{id}" }, by: "hand", state: "confirmed" } as const;

let dir: string;
let s: Snapshot;
let changed: Snapshot;
const write = (files: Record<string, string>) => {
  for (const [p, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), text);
  }
};
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "pv-health-"));
  write(CONNECTOR_FILES);
  s = await scan(dir, { cache: false, types: false, mergeSingleExport: false });
  // getBooking changes, cancelBooking goes, and another function comes to the shared client
  const bookings = CONNECTOR_FILES["src/api/bookings.ts"]!;
  const lines = bookings.split("\n").filter((l) => !l.includes("cancelBooking"));
  write({
    "src/api/bookings.ts": `${lines.join("\n").replace(/getBooking\(([^)]*)\)\s*\{/, "getBooking($1) {\n  console.log('asked');")}\nexport async function listBookings() { return call("listBookings"); }\n`,
    "src/pages/booking.tsx": CONNECTOR_FILES["src/pages/booking.tsx"]!.replace(/cancelBooking/g, "listBookings"),
  });
  changed = await scan(dir, { cache: false, types: false, mergeSingleExport: false });
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

type Api = Extract<CallRow, { kind: "api" }>;
const apis = (rows: CallRow[]): Api[] => rows.flatMap((r) => (r.kind === "api" ? [r] : r.kind === "el" ? apis(r.kids) : []));
const labels = (l: MenuEntry[]) => l.flatMap((e) => (e.type === "item" || e.type === "submenu" ? [String(e.label)] : []));
const under = (snap: Snapshot, name: string, list: Connector[]) => apis(callTree(snap, buildIndex(snap), Object.values(snap.nodes).find((n) => n.name === name && n.filePath === "src/pages/booking.tsx" && n.kind !== "module")!.id, undefined, indexConnectors(list)).rows);

describe("connectors as the code changes", () => {
  test("CONN-9 out of date: its function changed since it was said, or a quoted line moved; still used meanwhile", () => {
    const c: Connector = { ...base, from: at("getBooking"), seen: seenOf(s, at("getBooking"))! };
    expect(connectorHealth(s, c)).toBeUndefined();
    expect(seenOf(changed, c.from)).not.toBe(c.seen);
    expect(connectorHealth(changed, c)).toBe("outdated");
    // said without the code's state (an older file): only a moved line tells
    const { seen: _, ...unseen } = c;
    expect(connectorHealth(changed, unseen)).toBeUndefined();
    expect(connectorHealth(changed, unseen, ["src/api/bookings.ts#getBooking > src/api/send.ts#send"])).toBe("outdated");
    expect(connectorHealth(changed, unseen, new Set(["another"]))).toBeUndefined();
    // it still stands for the request
    const [row] = under(changed, "Page", [c]);
    expect(row!.connector).toBe(c);
    expect(`${row!.call.method} ${row!.path}`).toBe("GET /bookings/{id}");
  });

  test("CONN-9 the menu of a request whose connector may be out of date: still right, and asking again", () => {
    const c: Connector = { ...base, from: at("getBooking"), seen: "old" };
    const where: At = { root: changed.rootDir, snapshot: changed, index: buildIndex(changed), chain: [] };
    const [row] = under(changed, "Page", [c]);
    expect(labels(connectorEntries(where, { ...row!, stale: true }).own)).toEqual(["Change what this request is…", "It's still right"]);
    expect(labels(connectorEntries(where, row!).own)).toEqual(["Change what this request is…"]);
    expect(labels(requestEntries(where, row!.call, undefined, "/bookings/{id}", row!.owner, { ...row!, stale: true })).filter((l) => l.startsWith("Ask"))).toEqual(["Ask Claude to check it again…", "Ask Claude about this request"]);
    expect(labels(requestEntries(where, row!.call, undefined, "/bookings/{id}", row!.owner, row)).filter((l) => l.startsWith("Ask"))).toEqual(["Ask Claude about this request"]);
  });

  test("CONN-10 gone with its function, or needless since the code tells the request: never used, and listed to remove", () => {
    const index = buildIndex(changed);
    const gone: Connector = { ...base, from: at("cancelBooking") };
    const spare: Connector = { ...base, from: at("known", "src/api/known.ts"), request: { method: "POST", path: "/wrong" } };
    const fine: Connector = { ...base, from: at("getBooking"), seen: seenOf(changed, at("getBooking"))! };
    const stale: Connector = { ...base, from: at("listBookings"), seen: "old" };
    expect(connectorHealth(changed, gone)).toBe("gone");
    expect(connectorHealth(changed, { ...fine, sends: { file: "src/api/send.ts", name: "sendIt" } })).toBe("gone");
    expect(connectorIssues(changed, index, [fine, spare, stale, gone]).map((i) => [i.c.from.name, i.issue])).toEqual([["cancelBooking", "gone"], ["listBookings", "outdated"], ["known", "spare"]]);
    expect(connectorIssues(changed, index, [fine])).toEqual([]);
    expect(connectorIssues(changed, index, [])).toEqual([]);
    // the request the code tells shows as the code tells it, and offers to remove what it had
    const [known] = under(changed, "Known", [spare]);
    expect(known!.connector).toBeUndefined();
    expect(known!.spare).toBe(spare);
    const where: At = { root: changed.rootDir, snapshot: changed, index, chain: [] };
    expect(labels(connectorEntries(where, known!).last)).toEqual(["Remove the connector it had"]);
    expect(Object.keys(ISSUE_WORDS).sort()).toEqual(["gone", "outdated", "spare"]);
    expect(labels(issueEntries(where, gone, "gone"))).toEqual(["Copy", "Remove the connector"]);
    expect(labels(issueEntries(where, stale, "outdated"))).toEqual(["Open its function", "It's still right", "Copy", "Remove the connector"]);
    expect(labels(issueEntries(where, { ...spare, because: [{ file: "src/api/known.ts", line: 2, text: "send(" }] }, "spare"))).toEqual(["Open its function", "Show why", "Copy", "Remove the connector"]);
  });

  test("CONN-11 after the project is read again: only the requests that weren't there before, each with its new ways", () => {
    const names = (w: { ways: { name: string }[][] }[]) => w.flatMap((x) => x.ways.map((way) => way.map((p) => p.name).join(" > ")));
    const before = openRequests(s, buildIndex(s), undefined);
    const now = openRequests(changed, buildIndex(changed), undefined);
    expect(names(before).sort()).toEqual(["Cancel > cancelBooking > call", "Page > getBooking > call"]);
    expect(names(newRequests(before, now))).toEqual(["Cancel > listBookings > call"]);
    expect(newRequests(now, now)).toEqual([]);
    expect(newRequests([], now)).toEqual(now);
    // with a connector for the new one there's nothing to offer
    const told = openRequests(changed, buildIndex(changed), indexConnectors([{ ...base, from: at("listBookings") }]));
    expect(newRequests(before, told)).toEqual([]);
    // IDE-87 it's read a tree at a time, and only the trees that lead to such a request (Known's way is one: the sender is the same)
    let trees = 0;
    const steps = readRequests(changed, buildIndex(changed), undefined, {});
    let r = steps.next();
    for (; !r.done; r = steps.next()) trees++;
    expect(r.value.work).toEqual(now);
    expect(trees).toBeGreaterThan(1);
    // a project all of whose requests are written out isn't walked at all
    expect(mayBeOpen(changed)).toBe(true);
    expect(mayBeOpen({ ...changed, nodes: Object.fromEntries(Object.entries(changed.nodes).filter(([, n]) => n.filePath !== "src/api/send.ts")) } as Snapshot)).toBe(false);
  });
});

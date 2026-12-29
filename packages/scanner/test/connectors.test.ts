import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Connector, ConnectorList, Snapshot } from "@pervidere/schema";
import { type BackendsContext, backendsRequest } from "../src/backends.ts";
import { CONNECTORS_FILE, connectorProblem, readConnectors } from "../src/connectors.ts";

let tmp: string;
let web: string;
let ctx: BackendsContext;
const one: Connector = { from: { file: "src/api/bookings.ts", name: "getBooking" }, sends: { file: "src/api/send.ts", name: "send" }, request: { method: "GET", path: "/bookings/{id}" }, backend: "shop-api", endpoint: "GET /v1/bookings/:id", by: "hand", state: "confirmed" };
const save = (connectors: unknown, was?: unknown, path = web) => backendsRequest("/connectors/save", "POST", new URLSearchParams(), "application/json", { path, connectors, ...(was === undefined ? {} : { was }) }, ctx);
const list = async (path = web) => (await backendsRequest("/connectors", "GET", new URLSearchParams({ path }), "", undefined, ctx)).body as ConnectorList;

beforeAll(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-connectors-")));
  web = join(tmp, "web");
  mkdirSync(web, { recursive: true });
  ctx = { roots: () => [web], knownRoot: (d) => d === web, read: async (d) => ({ rootDir: d, nodes: {}, edges: [] }) as unknown as Snapshot };
});
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe("the connectors file", () => {
  test("a project without one has none, and saving writes it beside the backends file", async () => {
    expect(await list()).toEqual({ connectors: [] });
    expect((await save([one])).status).toBe(200);
    expect(JSON.parse(readFileSync(join(web, CONNECTORS_FILE), "utf8"))).toEqual({ connectors: [one] });
    expect(await list()).toEqual({ connectors: [one] });
  });

  test("CFILE-1 only files of the project: no folder of this computer, no way out, no sign-in", async () => {
    for (const bad of [
      { ...one, from: { file: "/Users/me/web/src/a.ts", name: "a" } },
      { ...one, sends: { file: "../other/src/a.ts", name: "a" } },
      { ...one, from: { file: "C:\\web\\a.ts", name: "a" } },
      { ...one, because: [{ file: "/etc/passwd", line: 1, text: "root" }] },
      { ...one, request: { method: "GET", path: "https://me:secret@api.shop.pl/x" } },
      { ...one, request: { method: "FETCH", path: "/x" } },
      { ...one, by: "someone" },
      { ...one, backend: undefined },
    ]) {
      expect(connectorProblem(bad)).toBeString();
      expect((await save([bad])).status).toBe(400);
    }
    expect(connectorProblem(one)).toBeUndefined();
    expect(connectorProblem({ ...one, by: "codex", state: "suggested", because: [{ file: "src/api/client.ts", line: 4, text: "const def = registry[name]!;" }], why: "The registry maps getBooking to it." })).toBeUndefined();
    expect(await list()).toEqual({ connectors: [one] });
  });

  test("CFILE-1 only an open project is written to", async () => {
    const other = join(tmp, "other");
    mkdirSync(other);
    expect((await save([one], undefined, other)).status).toBe(400);
  });

  test("CFILE-2 a file that can't be read is not written over; nor one changed since it was shown", async () => {
    expect((await save([], [])).status).toBe(409);
    expect((await save([], [one])).status).toBe(200);
    writeFileSync(join(web, CONNECTORS_FILE), "{ not json");
    expect((await list()).error).toBeString();
    expect((await save([one])).status).toBe(409);
    expect(readFileSync(join(web, CONNECTORS_FILE), "utf8")).toBe("{ not json");
    // a link could lead out of the project
    rmSync(join(web, CONNECTORS_FILE));
    writeFileSync(join(tmp, "elsewhere.json"), JSON.stringify({ connectors: [] }));
    symlinkSync(join(tmp, "elsewhere.json"), join(web, CONNECTORS_FILE));
    expect(readConnectors(web).error).toBeString();
    expect((await save([one])).status).toBe(409);
    expect(JSON.parse(readFileSync(join(tmp, "elsewhere.json"), "utf8"))).toEqual({ connectors: [] });
    rmSync(join(web, CONNECTORS_FILE));
  });

  test("CFILE-3 saving keeps what the app doesn't know in the file", async () => {
    writeFileSync(join(web, CONNECTORS_FILE), JSON.stringify({ note: "ours", connectors: [] }));
    expect((await save([one])).status).toBe(200);
    expect(JSON.parse(readFileSync(join(web, CONNECTORS_FILE), "utf8"))).toEqual({ note: "ours", connectors: [one] });
  });

  test("CFILE-4 one function has one connector for one sender", async () => {
    const r = await save([one, { ...one, request: { method: "POST", path: "/other" } }]);
    expect(r.status).toBe(400);
    expect((await save([one, { ...one, from: { file: "src/api/bookings.ts", name: "cancelBooking" } }])).status).toBe(200);
  });
});

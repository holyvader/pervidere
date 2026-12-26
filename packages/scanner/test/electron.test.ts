import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Snapshot } from "@pervidere/schema";
import { scan } from "../src/scan.ts";
import { ELECTRON_FILES } from "./electronFixtures.ts";

let dir: string;
let s: Snapshot;
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "pv-electron-"));
  for (const [p, t] of Object.entries(ELECTRON_FILES)) {
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), t);
  }
  s = await scan(dir, { cache: false, types: false, mergeSingleExport: false });
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const short = (id: string) => id.split("#")[1] ?? id;
const calls = (id: string) => s.edges.filter((e) => e.from === id && e.kind === "invokes").map((e) => `${short(e.to)}${e.calls?.[0]?.member ? `.${e.calls[0].member}` : ""}${e.event ? " on event" : ""}`);
const PRELOAD = "src/preload/index.ts";
const MAIN = "src/main/index.ts";

describe("Electron", () => {
  test("channels are routes, with who answers", () => {
    expect([s.framework, s.frameworks?.map((f) => f.name)]).toEqual(["react", ["Electron", "React"]]);
    expect(Object.values(s.nodes).filter((n) => n.kind === "route").map((n) => `${n.name} → ${n.route!.files.route}`).sort()).toEqual([
      "EVENT notes:saved → src/preload/index.ts#EVENT CHANNELS.saved",
      "INVOKE notes:list → src/main/notes.ts#listNotes",
      "INVOKE notes:save → src/main/index.ts#INVOKE CHANNELS.save",
      "SEND window:move → src/main/index.ts#SEND window:move",
    ]);
  });
  test("IPC-1 a message calls its handler, both ways", () => {
    expect(calls(`${PRELOAD}#api.list`)).toEqual(["listNotes"]);
    expect(calls(`${PRELOAD}#api.notes.save`)).toEqual(["INVOKE CHANNELS.save"]);
    expect(calls(`${MAIN}#INVOKE CHANNELS.save`)).toEqual(["EVENT CHANNELS.saved"]);
    expect(calls(`${MAIN}#SEND window:move`)).toEqual(["WindowState.moved"]);
    expect(s.nodes[`${MAIN}#INVOKE CHANNELS.save`]!.dbCalls).toMatchObject([{ name: "note", op: "create" }]);
  });
  test("IPC-2 the page's calls go through the preload script; on a click, on an event", () => {
    expect(calls("src/renderer/Notes.tsx#Notes").sort()).toEqual(["SEND window:move on event", "api.list", "api.notes.save on event", "api.onSaved", "api.send on event", "files.open on event"]);
  });
  test("the main process is the server's side, the page the browser's", () => {
    expect([s.nodes[MAIN]!.moduleType, s.nodes["src/main/notes.ts"]!.moduleType, s.nodes["src/renderer/Notes.tsx"]!.moduleType]).toEqual(["server", "server", "client"]);
  });
});

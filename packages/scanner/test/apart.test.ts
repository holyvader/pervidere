import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ScanEvent, Snapshot, SnapshotIndexEntry } from "@pervidere/schema";
import { refreshApart, scanApart, snapshotApart } from "../src/apart.ts";
import { runScanJob, type ScanJobOptions } from "../src/job.ts";
import { scan } from "../src/scan.ts";

let root: string;
let proj: string;
const out = (name: string) => join(root, name);
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "pv-apart-"));
  proj = join(root, "proj");
  mkdirSync(join(proj, "src"), { recursive: true });
  writeFileSync(join(proj, "package.json"), JSON.stringify({ name: "demo", dependencies: { react: "19.0.0" } }));
  writeFileSync(join(proj, "tsconfig.json"), JSON.stringify({ compilerOptions: { jsx: "react-jsx", module: "esnext", moduleResolution: "bundler" }, include: ["src"] }));
  // more files than are parsed in place: the read's thread starts parser threads of its own
  for (let i = 0; i < 60; i++) writeFileSync(join(proj, `src/C${i}.tsx`), `${i ? `import { C${i - 1} } from "./C${i - 1}";\n` : ""}export function C${i}() {\n  const n = ${i};\n  return <p>{n}${i ? `<C${i - 1} />` : ""}</p>;\n}\n`);
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const index = (dir: string) => JSON.parse(readFileSync(join(dir, "index.json"), "utf8")) as SnapshotIndexEntry[];
const read = (dir: string, file: string) => JSON.parse(readFileSync(join(dir, file), "utf8")) as Snapshot;
type Read = (input: string, opts: ScanJobOptions, emit: (e: ScanEvent) => void) => Promise<void>;
async function eventsOf(run: Read, dir: string, opts: Partial<ScanJobOptions> = {}) {
  const events: ScanEvent[] = [];
  await run(proj, { outDir: dir, ...opts }, (e) => events.push(e));
  return events;
}
/** (parser threads answer in any order, and so the edges are listed) */
const edges = (s: Snapshot) => s.edges.map((e) => JSON.stringify(e)).sort();
const kinds = (events: ScanEvent[]) => events.map((e) => e.type).filter((t) => t !== "progress");

describe("a project read on its own thread", () => {
  test("SRV-R2 gives the same events, snapshot and index as a read in place", async () => {
    const [a, b] = [out("apart"), out("here")];
    const events = await eventsOf(scanApart, a, { cache: false });
    expect(kinds(events)).toEqual(["result", "types", "done"]);
    expect(kinds(await eventsOf(runScanJob, b, { cache: false }))).toEqual(kinds(events));
    const [x, y] = [read(a, index(a)[0]!.file), read(b, index(b)[0]!.file)];
    expect(Object.keys(x.nodes).length).toBeGreaterThanOrEqual(60);
    expect([x.nodes, edges(x), x.stats.types]).toEqual([y.nodes, edges(y), y.stats.types]);
    // written whole: nothing is left beside the snapshot and the index
    expect(readdirSync(a).sort()).toEqual([index(a)[0]!.file, "index.json"].sort());
  });

  test("a project read again with nothing changed has its types at once; after a change it is typed again", async () => {
    const dir = out("again");
    expect(kinds(await eventsOf(scanApart, dir))).toEqual(["result", "types", "done"]);
    const typed = read(dir, index(dir)[0]!.file);
    const events = await eventsOf(scanApart, dir);
    expect(kinds(events)).toEqual(["result", "done"]);
    expect(events.find((e) => e.type === "result")).toMatchObject({ typesPending: false });
    const again = read(dir, index(dir)[0]!.file);
    expect([again.nodes, edges(again), again.stats.types]).toEqual([typed.nodes, edges(typed), true]);
    writeFileSync(join(proj, "src/C0.tsx"), "export function C0() {\n  const more = 1;\n  return <p>{more}</p>;\n}\n");
    expect(kinds(await eventsOf(scanApart, dir))).toEqual(["result", "types", "done"]);
    const file = index(dir)[0]!.file;
    expect(await refreshApart(dir, file, { types: true })).toMatchObject({ file, typed: true });
  });

  test("a backend's snapshot comes back as it is, written nowhere", async () => {
    const s = await snapshotApart(proj, { types: false, mergeSingleExport: false });
    const here = await scan(proj, { types: false, mergeSingleExport: false });
    expect([s.nodes, edges(s)]).toEqual([here.nodes, edges(here)]);
  });

  test("stopping it says cancelled, and what fails is said", async () => {
    const stop = new AbortController();
    const events: ScanEvent[] = [];
    await scanApart(proj, { outDir: out("stopped"), cache: false, signal: stop.signal }, (e) => {
      events.push(e);
      stop.abort();
    });
    expect(events.at(-1)).toEqual({ type: "cancelled" });
    expect(refreshApart(out("again"), "gone.json")).rejects.toThrow("No such snapshot: gone.json");
  });
});

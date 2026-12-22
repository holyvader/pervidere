import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Snapshot } from "@pervidere/schema";
import { refreshSnapshot } from "../src/refresh.ts";
import { scan, writeSnapshot } from "../src/scan.ts";
import { SCAN_VERSION } from "../src/version.ts";

let root: string;
let proj: string;
let out: string;
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "pv-refresh-"));
  proj = join(root, "proj");
  out = join(root, "snapshots");
  mkdirSync(join(proj, "src"), { recursive: true });
  writeFileSync(join(proj, "package.json"), JSON.stringify({ name: "demo", dependencies: { react: "19.0.0" } }));
  writeFileSync(join(proj, "src/App.tsx"), "export function App() {\n  return <main>App</main>;\n}\n");
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const read = (file: string) => JSON.parse(readFileSync(join(out, file), "utf8")) as Snapshot;

describe("scanVersion", () => {
  test("snapshots and their index entries record how they were built", async () => {
    const s = await scan(proj, { types: false, cache: false });
    expect(s.scanVersion).toBe(SCAN_VERSION);
    expect(SCAN_VERSION).toMatch(/^\d+\.\d+\.\d+\+[a-z-]+@\d+(,[a-z-]+@\d+)*$/);
    const file = writeSnapshot({ ...s, createdAt: "1999-01-01T00:00:00.000Z" }, out).split("/").at(-1)!;
    expect(read(file).scanVersion).toBe(SCAN_VERSION);
    const index = JSON.parse(readFileSync(join(out, "index.json"), "utf8")) as { file: string; scanVersion?: string }[];
    expect(index.find((e) => e.file === file)?.scanVersion).toBe(SCAN_VERSION);
    rmSync(join(out, file));
  });
});

describe("refreshSnapshot", () => {
  test("reads the project again into the same file and index entry", async () => {
    const first = await scan(proj, { types: false });
    const file = writeSnapshot(first, out).split("/").at(-1)!;
    writeFileSync(join(proj, "src/Hello.tsx"), "export function Hello() {\n  return <p>hi</p>;\n}\n");
    writeFileSync(join(proj, "src/App.tsx"), 'import { Hello } from "./Hello";\nexport function App() {\n  return <main><Hello /></main>;\n}\n');

    const r = await refreshSnapshot(out, file, { types: false });
    expect(r).toMatchObject({ file, typed: false });
    const after = read(file);
    expect(after.createdAt).toBe(first.createdAt);
    expect(Object.keys(after.nodes).sort()).toEqual(["src/App.tsx", "src/Hello.tsx"]);
    expect(after.edges.some((e) => e.from === "src/App.tsx" && e.to === "src/Hello.tsx" && e.kind === "renders")).toBe(true);
    const index = JSON.parse(readFileSync(join(out, "index.json"), "utf8")) as { file: string; nodeCount: number }[];
    expect(index.filter((e) => e.file === file)).toEqual([expect.objectContaining({ nodeCount: 2 })]);
  });

  test("keeps the snapshot's own options; refuses branches and comparisons", async () => {
    const kept = await scan(proj, { types: false, mergeSingleExport: false });
    const file = writeSnapshot({ ...kept, createdAt: "2001-01-01T00:00:00.000Z" }, out).split("/").at(-1)!;
    await refreshSnapshot(out, file);
    expect(read(file).options?.mergeSingleExport).toBe(false);

    const branch = writeSnapshot({ ...kept, createdAt: "2002-01-01T00:00:00.000Z", commit: { ref: "main", sha: "abc", subject: "x" } } as Snapshot, out).split("/").at(-1)!;
    expect(refreshSnapshot(out, branch)).rejects.toThrow("Only the working tree");
    expect(refreshSnapshot(out, "../../etc/passwd.json")).rejects.toThrow("No such snapshot");
  });
});

describe("refreshSnapshot when the viewer replaced the snapshot", () => {
  test("the project's newest working-tree snapshot is refreshed instead, and named", async () => {
    const s = await scan(proj, { types: false });
    const current = writeSnapshot({ ...s, createdAt: "2030-01-01T00:00:00.000Z" }, out).split("/").at(-1)!;
    const r = await refreshSnapshot(out, "1999-01-01T00-00-00-000Z.json", { rootDir: proj });
    expect(r.file).toBe(current);
    expect(refreshSnapshot(out, "1999-01-01T00-00-00-000Z.json", { rootDir: join(root, "elsewhere") })).rejects.toThrow("No such snapshot");
  });
});

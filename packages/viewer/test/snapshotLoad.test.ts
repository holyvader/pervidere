import { afterEach, expect, test } from "bun:test";
import type { Edge, GraphNode, Snapshot, SnapshotDiff } from "@pervidere/schema";
import { graphIndexOf, buildIndex } from "../src/graph/relations.ts";
import { countNodes, hiddenHere } from "../src/graph/packages.ts";
import { onlyServes } from "../src/graph/served.ts";
import { buildTree, filesTreeWork, kindsIn, treeSection } from "../src/graph/tree.ts";
import { busiestRoute, fileStarts } from "../src/lib/fileViews.ts";
import { edgeChange, isGhost } from "../src/lib/diff.ts";
import { listProjectFiles } from "../src/lib/projectFiles.ts";
import { fetchSnapshot, normalizeSnapshot, readSnapshot } from "../src/lib/snapshotLoad.ts";
import { addPiece, piecesOf } from "../src/lib/snapshotPieces.ts";

const FILES = 1500;
/** A project of a few megabytes: each file a component that renders the next one's. */
function project(rootDir = "/repo"): Snapshot {
  const nodes: Record<string, GraphNode> = {};
  const edges: Edge[] = [];
  for (let i = 0; i < FILES; i++) {
    const file = `src/part${i % 40}/File${i}.tsx`;
    nodes[file] = { id: file, kind: "module", name: `File${i}.tsx`, filePath: file };
    for (const name of [`Zed${i}`, `File${i}`]) {
      const id = `${file}#${name}`;
      nodes[id] = { id, kind: "component", name, filePath: file, moduleId: file, exported: true, loc: { line: 1, endLine: 9 }, doc: "x".repeat(400) } as unknown as GraphNode;
      edges.push({ kind: "declares", from: file, to: id });
    }
    if (i) edges.push({ kind: "renders", from: `src/part${(i - 1) % 40}/File${i - 1}.tsx#File${i - 1}`, to: `${file}#File${i}` });
  }
  nodes["react"] = { id: "react", kind: "external", name: "react", filePath: "react" };
  nodes["route:/"] = { id: "route:/", kind: "route", name: "/", filePath: "src/part0", route: { url: "/", kind: "page", files: { page: "src/part0/File0.tsx" } } } as unknown as GraphNode;
  return { schemaVersion: 4, createdAt: "2026-12-29T00:00:00.000Z", rootDir, entry: rootDir, framework: "react", stats: { files: FILES, durationMs: 1, phases: {}, cacheHits: 0, types: true }, nodes, edges } as Snapshot;
}
const bytesOf = (s: Snapshot) => new TextEncoder().encode(JSON.stringify(s)).buffer as ArrayBuffer;

const realFetch = globalThis.fetch;
afterEach(() => void (globalThis.fetch = realFetch));
/** The app's server: one snapshot, and the project's files. */
function serve(s: Snapshot, files: () => string[]) {
  globalThis.fetch = (async (url: string) =>
    String(url).startsWith("/api/snapshots/") ? new Response(bytesOf(s)) : Response.json({ files: files(), ignoredFiles: [], ignoredDirs: ["node_modules"] })) as unknown as typeof fetch;
}

test("IDE-88 a project's data arrives in pieces, none of them long to read, and is whole again after", async () => {
  const s = project();
  const pieces = [...piecesOf(s)];
  expect(pieces.at(-1)).toBeNull();
  const sent = pieces.filter((p) => !!p);
  expect(sent.length).toBeGreaterThan(20);
  expect(Math.max(...sent.map((p) => p[1].length))).toBeLessThan(300_000);
  const again = { nodes: {}, edges: [] } as unknown as Snapshot;
  for (const p of sent) addPiece(again, p);
  expect(again).toEqual(s);
  expect(Object.keys(again.nodes)).toEqual(Object.keys(s.nodes));

  // through the worker (this one is over a megabyte), and a small one read here
  const bytes = bytesOf(s);
  expect(bytes.byteLength).toBeGreaterThan(1_000_000);
  expect(await readSnapshot(bytes)).toEqual(s);
  const small = { ...s, nodes: { react: s.nodes.react! }, edges: [] };
  expect(await readSnapshot(bytesOf(small))).toEqual(small);
  // a file that can't be read says so, whichever read it
  for (const text of ["{", `{"x": "${"x".repeat(1_100_000)}`]) await expect(readSnapshot(new TextEncoder().encode(text).buffer as ArrayBuffer)).rejects.toThrow();
});

test("IDE-88 what the panels ask of a whole project is ready before it's shown: drawing it walks nothing", async () => {
  serve(project("/ready"), () => ["README.md", "src/part0/File0.tsx"]);
  const s = await fetchSnapshot("a.json");
  const files = await listProjectFiles(s);
  const shown = { ...files, loaded: undefined };
  // from here on a walk over the project's elements or relations would be the window's
  let walks = 0;
  for (const [name, of] of [["values", Object], ["keys", Object], ["entries", Object]] as const) {
    const real = of[name] as (o: object) => unknown[];
    (of as unknown as Record<string, unknown>)[name] = (o: object) => {
      if (o === s.nodes) walks++;
      return real(o);
    };
    afterThis.push(() => void ((of as unknown as Record<string, unknown>)[name] = real));
  }
  const edges = s.edges;
  Object.defineProperty(s, "edges", { get: () => (walks++, edges) });
  try {
    expect(graphIndexOf(s).out.get("src/part0/File0.tsx#File0")).toHaveLength(1);
    expect(countNodes(s.nodes)).toBe(FILES * 3 + 2);
    expect(hiddenHere(s.nodes, ["react"])).toBe(1);
    expect(onlyServes(s)).toBe(false);
    expect([...kindsIn(s.nodes)].sort()).toEqual(["component", "external", "module", "route"]);
    expect(fileStarts(s, "src/part1/File1.tsx").module).toBe("src/part1/File1.tsx");
    expect(busiestRoute(s)?.file).toBe("src/part0/File0.tsx");
    const { useExplorer, relationFilterOf } = await import("../src/store.ts");
    const filter = relationFilterOf(useExplorer.getState()).libraries;
    const work = filesTreeWork(s, filter, shown);
    const first = work.next();
    expect(first.done).toBe(true); // nothing left to work out
    expect(treeSection(s, "files", filter, shown)).toBe(first.value as never);
    expect(treeSection(s, "routes", filter).map((n) => n.name)).toEqual(["/"]);
  } finally {
    for (const put of afterThis.splice(0)) put();
  }
  expect(walks).toBe(0);
});
const afterThis: (() => void)[] = [];

test("the file tree worked out a bit at a time is the one worked out at once, a file's declarations by name", () => {
  const s = project("/tree");
  const filter = { excluded: new Set<string>(), hideAll: false };
  const work = filesTreeWork(s, filter);
  let steps = 0;
  let r = work.next();
  for (; !r.done; r = work.next()) steps++;
  expect(steps).toBeGreaterThan(20);
  const whole = buildTree(project("/tree"), filter);
  expect(whole.filter((n) => n.kind !== "routes" && n.kind !== "libraries")).toEqual(r.value);
  expect(whole[0]!.kind).toBe("routes");
  expect(whole.at(-1)!.kind).toBe("libraries");
  const file = r.value[0]!.children[0]!.children[0]!;
  expect(file.children.map((d) => d.name)).toEqual(["File0", "Zed0"]);
  // another filter, or other files, isn't answered with the tree of the last
  expect(treeSection(s, "files", filter, { files: ["README.md"] }).some((n) => n.name === "README.md")).toBe(true);
  expect(treeSection(s, "files", filter).some((n) => n.name === "README.md")).toBe(false);
});

test("the relations by element made a bit at a time are the ones made at once", () => {
  const s = project("/index");
  expect(graphIndexOf(s)).toBe(graphIndexOf(s));
  expect(graphIndexOf(s)).toEqual(buildIndex(s));
});

test("an assistant's changes are on the snapshot before anything is worked out from it", async () => {
  const s = project("/diff");
  serve(s, () => []);
  const gone = { id: "src/Old.tsx#Old", kind: "component", name: "Old", filePath: "src/Old.tsx" } as GraphNode;
  const from = "src/part0/File0.tsx#File0";
  const removed: Edge = { kind: "renders", from, to: gone.id };
  const diff = { nodes: { [gone.id]: "removed" }, removed: { [gone.id]: gone }, before: {}, renamed: {}, edges: { added: [s.edges[2]!], removed: [removed] }, files: [], session: { at: "x" } } as unknown as SnapshotDiff;
  const got = await fetchSnapshot("a.json", diff);
  expect(isGhost(got.nodes[gone.id])).toBe(true);
  expect(countNodes(got.nodes)).toBe(FILES * 3 + 3);
  expect(graphIndexOf(got).in.get(gone.id)?.map(edgeChange)).toEqual(["removed"]);
  expect(edgeChange(got.edges[2]!)).toBe("added");
  // the same as read in one go
  expect(got.edges).toEqual(normalizeSnapshot({ ...project("/diff"), diff }).edges);
});

test("the project's files listed again are the same list while none came or went, so nothing is drawn again", async () => {
  let files = ["README.md", "a.ts"];
  const s = project("/listed");
  serve(s, () => files);
  const first = await listProjectFiles(s);
  expect(await listProjectFiles(s)).toBe(first);
  files = ["README.md", "b.ts"];
  const next = await listProjectFiles(s);
  expect(next).not.toBe(first);
  expect(next.files).toEqual(files);
});

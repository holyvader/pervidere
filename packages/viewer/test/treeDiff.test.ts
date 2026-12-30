import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Snapshot } from "@pervidere/schema";
import { scan } from "../../scanner/src/scan.ts";
import { treeDiffEntries } from "../src/components/views/TreeDiff.tsx";
import { callTree } from "../src/graph/callTree.ts";
import { buildIndex, type GraphIndex } from "../src/graph/relations.ts";
import { pinnedTree, type StackNode } from "../src/graph/renderStack.ts";
import { showDiffHere, useCodeEditor } from "../src/lib/codeEditor.ts";
import { callsIn, fileTreeDiff, linesElsewhere, markCalls, markStacks, tagsIn } from "../src/lib/treeDiff.ts";
import { diffRowMarks, opensFor } from "../src/lib/treeDiffView.ts";
import { useExplorer } from "../src/store.ts";

const FILE = "src/Shop.tsx";
const BEFORE = `import { useCart, track, load } from "./lib";
import { Card, Row, Badge } from "./ui";

export function Shop() {
  const cart = useCart("all");
  track("open");
  load(1);
  return (
    <Card>
      <Badge tone="old" />
      <Row name="a" />
    </Card>
  );
}
function old() {
  return track("x");
}
export function quiet() {
  return track("q");
}
export function label() {
  return "one";
}
`;
const AFTER = `import { useCart, load, save } from "./lib";
import { Card, Row, Total } from "./ui";

export function Shop() {
  const cart = useCart("mine");
  load(1);
  save(() => {
    load(1);
  });
  return (
    <Card>
      <Row name="b" />
      <Total />
    </Card>
  );
}
export function quiet() {
  return 1;
}
export function label() {
  return "two";
}
export const LIMIT = 3;
`;
const dir = mkdtempSync(join(tmpdir(), "pv-tree-diff-"));
let s: Snapshot;
let index: GraphIndex;
const id = (name: string) => Object.values(s.nodes).find((n) => n.name === name && n.kind !== "module")!.id;
beforeAll(async () => {
  mkdirSync(join(dir, "src"));
  writeFileSync(join(dir, "package.json"), `{ "name": "shop", "dependencies": { "react": "19.0.0" } }`);
  writeFileSync(join(dir, "src/lib.ts"), `export function useCart(of: string) { return of; }\nexport function track(x: string) { return x; }\nexport function load(n: number) { return n; }\nexport function save(f: () => void) { f(); }\n`);
  writeFileSync(join(dir, "src/ui.tsx"), `export function Card({ children }) { return <section>{children}</section>; }\nexport function Row({ name }) { return <p>{name}</p>; }\nexport function Badge() { return <b />; }\nexport function Total() { return <i />; }\n`);
  writeFileSync(join(dir, FILE), AFTER);
  s = await scan(dir, { cache: false, types: false, mergeSingleExport: false });
  index = buildIndex(s);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const diff = () => fileTreeDiff(s, FILE, BEFORE, AFTER);
const calls = () => {
  const module = Object.values(s.nodes).find((n) => n.kind === "module" && n.filePath === FILE)!;
  const rows = ["Shop"].map((n) => ({ kind: "el" as const, id: id(n), via: "call" as const, kids: callTree(s, index, id(n)).rows }));
  return markCalls(s, rows, diff(), { id: module.id, module: true });
};

describe("a file's diff in its trees", () => {
  test("a text's calls: hooks, imported and top-level ones, a function's body left to its own rows", () => {
    expect(callsIn(BEFORE).map((c) => `${c.line} ${c.text}`)).toEqual(['5 useCart("all")', '6 track("open")', "7 load(1)", '16 track("x")', '19 track("q")']);
    expect(callsIn(AFTER)[2]).toMatchObject({ name: "save", text: "save(() => {…})", line: 7 });
    // a comment's and a local function's are none
    expect(callsIn(`import { a } from "x";\n// a(1)\nconst f = () => { const g = () => 1; g(); a.b<T>(2); };`).map((c) => c.text)).toEqual(["a.b(2)"]);
  });
  test("a text's components, each with the one around it; types and HTML are none", () => {
    expect(tagsIn(BEFORE).map((t) => [t.text, t.inside])).toEqual([["<Card>", undefined], ['<Badge tone="old" />', 0], ['<Row name="a" />', 0]]);
    expect(tagsIn(`const x = useState<Foo>(1); const y = a < B; <div><A on={() => { if (a > 1) b(); }} /><B.C>it's</B.C></div>`).map((t) => t.text)).toEqual(["<A on={() => {…}} />", "<B.C>"]);
  });

  test("IDE-134 the call tree: a new and a changed call on their lines, a gone one where it was", () => {
    const { rows, marks } = calls();
    const shop = rows[0]!;
    const kids = shop.kind === "el" ? shop.kids : [];
    expect(kids.map((r) => [marks.get(r)?.sign, r.kind === "was" ? r.text : r.kind === "el" ? s.nodes[r.id]!.name : r.kind])).toEqual([["~", "useCart"], ["-", 'track("open")'], [undefined, "load"], ["+", "save"]]);
    expect(marks.get(kids[0]!)).toMatchObject({ text: 'useCart("mine")', was: 'useCart("all")', line: 5 });
  });
  test("IDE-134 a changed declaration that calls nothing has its row, one that is gone too, each in its place", () => {
    const { rows, shown } = calls();
    expect(rows.map((r) => (r.kind === "was" ? r.text : r.kind === "el" ? s.nodes[r.id]!.name : ""))).toEqual(["Shop", "function old()", "quiet", "label"]);
    const quiet = rows[2]!;
    expect(quiet.kind === "el" && quiet.kids.map((k) => k.kind === "was" && k.text)).toEqual(['track("q")']);
    // what no row can say: the constant
    expect(linesElsewhere(diff(), shown)).toBe(1);
    expect(diff().first).toBe(23);
  });
  test("IDE-134 the render tree: elements in the element they are written in, the gone one among them", () => {
    const tree = pinnedTree(s, index, { excluded: new Set(), hideAll: false }, id("Shop"))!;
    const before = JSON.stringify(tree);
    const { trees, marks } = markStacks(s, [tree], diff());
    const said: string[] = [];
    const walk = (n: StackNode, depth: number) => {
      const m = marks.get(n);
      said.push(`${"  ".repeat(depth)}${m?.sign ?? ""}${n.id.startsWith("gone:") ? m!.text : s.nodes[n.id]?.name}${m?.was ? ` was ${m.was}` : ""}`);
      n.kids.forEach((k) => walk(k, depth + 1));
    };
    walk(trees[0]!, 0);
    expect(said).toEqual(["Shop", "  Card", '    -<Badge tone="old" />', '    ~Row was <Row name="a" />', "    +Total"]);
    // handed to Card as its children, so it shows where Card's own render is folded away
    expect(trees[0]!.kids[0]!.kids[0]!.handedAs?.[0]?.uid).toBe(trees[0]!.kids[0]!.uid);
    expect(JSON.stringify(tree)).toBe(before);
  });
  test("IDE-134 a new file: its declarations are new, not each call in them; a file as it was: nothing", () => {
    const d = fileTreeDiff(s, FILE, undefined, AFTER);
    expect([...d.hosts.values()].every((h) => h.change === "added")).toBe(true);
    expect(markCalls(s, callTree(s, index, id("Shop")).rows, d, { id: id("Shop"), module: false }).marks.size).toBe(0);
    expect(fileTreeDiff(s, FILE, AFTER, AFTER)).toMatchObject({ gone: [], lines: [] });
  });
  test("IDE-134 every change can be gone to: its branches open, a closed one marked as hiding some", () => {
    const rows = [{ key: "0", up: [] }, { key: "0.1", up: ["0"], mark: { kind: "added" as const, label: "Added · a()" } }, { key: "1", up: [], mark: { kind: "removed" as const, label: "Removed · b()" } }];
    expect([...opensFor(rows)]).toEqual(["0"]);
    expect([...diffRowMarks(rows, new Set(["0", "1"]))].map(([k, m]) => [k, m.kind, m.inside])).toEqual([["1", "removed", false], ["0", "changed", true]]);
  });
  test("IDE-134 Show diff stays in the tree it is pressed in", () => {
    const code = useCodeEditor.getState();
    const explorer = useExplorer.getState();
    for (const view of ["calls", "tree"] as const) {
      useExplorer.getState().setFileView(view, "left");
      showDiffHere(FILE, "left");
      expect(useExplorer.getState().groupViews.left).toBe(view);
      expect(useCodeEditor.getState().diff[FILE]).toBe(true);
    }
    useCodeEditor.setState(code, true);
    useExplorer.setState(explorer, true);
  });
  test("a change's menu: its diff in Code, the walk, leave, copy, ask", () => {
    const values = (e: ReturnType<typeof treeDiffEntries>) => e.flatMap((x) => (x.type === "item" ? [x.value] : []));
    const place = { file: FILE, side: "left" as const, line: 5 };
    expect(values(treeDiffEntries({ ...place, text: "a()", id: "x" }))).toEqual(["tdiff-code", "tdiff-next", "tdiff-prev", "tdiff-off", "tdiff-copy", "ask-claude"]);
    expect(values(treeDiffEntries(place))).toEqual(["tdiff-code", "tdiff-next", "tdiff-prev", "tdiff-off"]);
  });
});

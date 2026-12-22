import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { JsxNode, Snapshot } from "@pervidere/schema";
import { scan } from "../../scanner/src/scan.ts";
import { renderStack, type StackNode } from "../src/graph/renderStack.ts";
import { buildIndex } from "../src/graph/relations.ts";

const FILES: Record<string, string> = {
  "package.json": `{ "name": "slots-app" }`,
  "src/app.tsx": [
    `export function Shell({ header, sidebar, children, embedded }: any) {`,
    `  return <div>{!embedded && <TopBar>{header}</TopBar>}<SidebarFrame title={sidebar} /><main>{children}</main><Toaster /></div>;`,
    `}`,
    `function TopBar({ children }: any) { return <header><Logo />{children}</header>; }`,
    `function SidebarFrame(props: any) { return <aside>{props.title}</aside>; }`,
    `function Toaster() { return <div />; }`,
    `function Logo() { return <b />; }`,
    `function Header() { return <h1 />; }`,
    `function Nav() { return <nav />; }`,
    `function Page() { return <section />; }`,
    `export function App() { return <Shell sidebar={<Nav />} header={<Header />}><Page /></Shell>; }`,
  ].join("\n"),
};

let dir: string;
let s: Snapshot;
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "pv-slots-"));
  for (const [p, text] of Object.entries(FILES)) {
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), text);
  }
  s = await scan(dir, { cache: false, types: false, mergeSingleExport: false });
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const id = (name: string) => `src/app.tsx#${name}`;
const slots = (t: JsxNode[]): string[] => t.flatMap((j) => [...(j.slot ? [j.slot] : []), ...slots(j.children)]);
/** A node as text: its name, `[prop]` when handed in, its rows under it. */
const text = (n: StackNode, depth = 0): string[] => [
  `${"  ".repeat(depth)}${s.nodes[n.id]!.name}${n.handedAs ? ` [${n.handedAs.map((h) => h.prop).join(">")}]` : ""}`,
  ...n.kids.flatMap((k) => text(k, depth + 1)),
];

describe("slots: where a component renders what it's handed", () => {
  test("the scan records where a component renders its props: {x}, props.x, handed on", () => {
    expect(slots(s.nodes[id("Shell")]!.renderTree!)).toEqual(["header", "sidebar", "children"]);
    expect(slots(s.nodes[id("SidebarFrame")]!.renderTree!)).toEqual(["title"]);
    expect(slots(s.nodes[id("TopBar")]!.renderTree!)).toEqual(["children"]);
  });
  test("handed JSX sits where it renders, in render order, through the components it's handed on to", () => {
    const { tree } = renderStack(s, buildIndex(s), id("App"), { excluded: new Set(), hideAll: false, showAssets: false });
    expect(text(tree)).toEqual([
      "App",
      "  Shell",
      "    TopBar",
      "      Logo",
      "      Header [header>children]",
      "    SidebarFrame",
      "      Nav [sidebar>title]",
      "    Page [children]",
      "    Toaster",
    ]);
  });
});

import { beforeEach, describe, expect, test } from "bun:test";
import type { MenuEntry } from "@pervidere/design-system";
import type { Snapshot } from "@pervidere/schema";
import { treeMenuEntries } from "../src/components/treeMenu.tsx";
import { insideFiles, setInsideFiles } from "../src/lib/insideFiles.ts";
import { nameGroupEntries } from "../src/components/menus/nameGroupMenu.tsx";
import { groupByName, groupMembers, nameWords, rowName } from "../src/graph/nameGroups.ts";
import { type TreeNode, visibleRows } from "../src/graph/tree.ts";
import { groupAllAgain, nameGroups, setNameGroups } from "../src/lib/nameGroups.ts";
import { useExplorer } from "../src/store.ts";

const node = (kind: TreeNode["kind"], name: string, dir = "c", children: TreeNode[] = []): TreeNode => {
  const path = dir ? `${dir}/${name}` : name;
  return { key: `${kind === "folder" ? "dir" : "file"}:${path}`, kind, name, path, children };
};
const folders = (...names: string[]) => [node("folder", "c", "", names.map((n) => node("folder", n)))];
/** The tree as text: a group with what it holds in brackets. */
const text = (rows: TreeNode[]): string => rows.map((n) => rowName(n) + (n.children.length ? `[${text(n.children)}]` : "")).join(" ");

const HOLDING = ["HoldingFlightsPageDescription", "HoldingFlightsSearch", "HoldingGallery", "HoldingHomepageAnalytics", "HoldingHomepageSearch", "HoldingHomepageTemplate"];

describe("names that start alike", () => {
  test("IDE-85 are one closed group without the shared word, and a group in it the same way", () => {
    const tree = groupByName(folders("Header", ...HOLDING, "HotelCard", "HotelGallery"));
    expect(text(tree)).toBe("c[Header Holding…[FlightsPageDescription FlightsSearch Gallery Homepage…[Analytics Search Template]] HotelCard HotelGallery]");
    // closed until it's opened
    const shown = visibleRows(tree, new Set([tree[0]!.key]), "").rows.map((r) => rowName(r.node));
    expect(shown).toEqual(["c", "Header", "Holding…", "HotelCard", "HotelGallery"]);
  });

  test("IDE-85 keep their key, whole name and path", () => {
    const group = groupByName(folders(...HOLDING, "HoldX"))[0]!.children.find((n) => n.kind === "group")!;
    expect(groupMembers(group).map((n) => n.name)).toEqual(HOLDING);
    expect(groupMembers(group)[2]).toMatchObject({ key: "dir:c/HoldingGallery", path: "c/HoldingGallery", short: "Gallery" });
  });

  test("a group takes as many words as all its names share", () => {
    expect(text(groupByName(folders("HoldingHomeA", "HoldingHomeB", "HoldingHomeC")))).toBe("c[HoldingHome…[A B C]]");
  });

  test("the one called just the shared word comes first, whole", () => {
    expect(text(groupByName(folders("HoldingA", "HoldingB", "Holding")))).toBe("c[Holding…[Holding A B]]");
    expect(text(groupByName(folders("holding", "holding-a", "holding-b")))).toBe("c[holding…[holding a b]]");
  });

  test("a component's own files, hooks and lower-case names stay as they are", () => {
    for (const names of [["Card.tsx", "Card.test.tsx", "Card.module.css"], ["useCart.ts", "useUser.ts", "usePrice.ts"], ["use-cart.ts", "use-user.ts", "use-price.ts"], ["README.md", "package.json", "tsconfig.json"]]) {
      expect(text(groupByName(names.map((n) => node("file", n))))).toBe(names.join(" "));
    }
  });

  test("a group taken apart stays apart", () => {
    const names = ["HoldingA", "HoldingB", "HoldingC"];
    expect(text(groupByName(folders(...names), new Set(["group:c|Holding"])))).toBe(`c[${names.join(" ")}]`);
  });

  test("words: capitals, acronyms, dashes", () => {
    expect(nameWords("HTTPClientError")).toEqual(["HTTP", "Client", "Error"]);
    expect(nameWords("holding-gallery.tsx")).toEqual(["holding-", "gallery"]);
    expect(nameWords("HoldingGallery/parts")).toEqual(["Holding", "Gallery"]);
    expect(nameWords("Weird_Name")).toEqual([]);
  });
});

describe("the menus", () => {
  const values = (es: MenuEntry[]) => es.map((e) => (e.type === "separator" ? "|" : (e as { value?: string }).value));
  const pick = (es: MenuEntry[], value: string) => (es.find((e) => e.type === "item" && e.value === value) as Extract<MenuEntry, { type: "item" }>).onSelect();
  const diagram = (open: boolean) => useExplorer.setState((s) => ({ panels: { ...s.panels, diagram: open } }));
  const group = () => groupByName(folders(...HOLDING))[0]!.children[0]!;

  beforeEach(() => {
    useExplorer.getState().setSnapshot({ schemaVersion: 3, createdAt: "2026-12-29T00:00:00.000Z", rootDir: "/p", framework: "react", stats: { files: 0, durationMs: 1, phases: {}, cacheHits: 0, types: false }, nodes: {}, edges: [] } as unknown as Snapshot, "s.json");
    useExplorer.getState().setViewMode("code");
    diagram(false);
    groupAllAgain("/p");
  });

  test("a group's: ungroup it, stop grouping, Copy ▸, Ask Claude; no file actions", () => {
    expect(values(treeMenuEntries(group(), false))).toEqual(["ungroup", "inside-files", "name-groups", "|", "copy", "|", "ask-claude"]);
    // with the diagram open, all of them can be added to it
    diagram(true);
    expect(values(treeMenuEntries(group(), false)).slice(0, 3)).toEqual(["add", "|", "ungroup"]);
    diagram(false);
  });

  test("IDE-170 what's inside files is hidden and shown from the Files menu, per project", () => {
    expect(insideFiles("/p")).toBe(true);
    pick(nameGroupEntries(), "inside-files");
    expect([insideFiles("/p"), insideFiles("/other")]).toEqual([false, true]);
    expect((nameGroupEntries()[0] as { label: string }).label).toBe("Show what's inside files");
    setInsideFiles("/p", true);
    expect(insideFiles("/p")).toBe(true);
  });

  test("a group taken apart can be grouped again; the option is kept per project", () => {
    pick(treeMenuEntries(group(), false), "ungroup");
    expect(nameGroups("/p").except).toEqual(["group:c|Holding"]);
    pick(nameGroupEntries(), "name-groups-all");
    expect(nameGroups("/p")).toEqual({ on: true, except: [] });
    setNameGroups("/p", false);
    expect(values(nameGroupEntries())).toEqual(["inside-files", "name-groups"]);
    expect(nameGroups("/other").on).toBe(false);
  });
});

import { beforeEach, describe, expect, test } from "bun:test";
import type { MenuEntry } from "@pervidere/design-system";
import type { GraphNode, Snapshot } from "@pervidere/schema";
import { baseMenu } from "../src/components/compare/baseMenu.tsx";
import { elementMenu } from "../src/components/menus/elementMenu.tsx";
import { baseDelta, changedOrder, closeBaseCompare, deltaText, goToChange, refreshBaseCompare, stepChanged, toggleBaseCompare, useBaseCompare } from "../src/lib/baseCompare.ts";
import { keyHint } from "../src/lib/keymap.ts";
import { useExplorer } from "../src/store.ts";
import { system } from "../../design-system/src/theme.ts";
import { BUILT_IN_THEMES, optionalDefaults, THEME_COLOR_FIELDS, themeVariables, toAppTheme } from "../../design-system/src/appThemes.ts";

/* Compare with master, in place (lib/baseCompare.ts): the menus, the toggle, ‹ ›, the theme key. */

const BEFORE = `export function Button({ label }: { label: string }) {
  return <button>{label}</button>;
}
`;
const AFTER = `export function Button({ label, size }: { label: string; size?: "s" | "m" }) {
  return <button data-size={size}>{label}</button>;
}

export function Badge() {
  return <span />;
}
`;

const n = (id: string, kind: string, extra: Partial<GraphNode> = {}): GraphNode => ({ id, kind, name: id.split("#").at(-1)!, filePath: "src/Button.tsx", loc: { line: 1, col: 1 }, ...extra }) as unknown as GraphNode;
const snap = (): Snapshot =>
  ({
    schemaVersion: 3,
    createdAt: "2026-12-16T00:00:00.000Z",
    rootDir: "/p",
    framework: "react",
    stats: { files: 2, durationMs: 1, phases: {}, cacheHits: 0, types: false },
    nodes: {
      "src/Button.tsx": n("src/Button.tsx", "module", { name: "Button.tsx" }),
      "src/Button.tsx#Button": n("src/Button.tsx#Button", "component", { moduleId: "src/Button.tsx", endLine: 3 }),
      "src/Button.tsx#Badge": n("src/Button.tsx#Badge", "component", { moduleId: "src/Button.tsx", loc: { line: 5, col: 1 } as never, endLine: 7 }),
      "src/util.ts#sum": n("src/util.ts#sum", "function", { filePath: "src/util.ts" }),
    },
    edges: [],
  }) as unknown as Snapshot;

const labels = (es: MenuEntry[]) => es.map((e) => (e.type === "separator" ? "|" : e.type === "label" ? `#${String(e.label)}` : String(e.label)));
const item = (es: MenuEntry[], value: string) => es.find((x) => x.type === "item" && x.value === value) as Extract<MenuEntry, { type: "item" }> | undefined;

beforeEach(() => {
  useExplorer.getState().setSnapshot(snap(), "s.json");
  useExplorer.getState().setViewMode("diagram");
  useBaseCompare.setState({
    dir: "/p",
    base: "master",
    sha: "abc1234def",
    branch: "feature/size",
    files: [{ path: "src/Button.tsx", status: "modified", additions: 6, deletions: 2 }],
    changes: new Map([
      ["src/Button.tsx#Button", "changed"],
      ["src/Button.tsx#Badge", "added"],
    ]),
    texts: new Map([["src/Button.tsx", { before: BEFORE, after: AFTER }]]),
    open: undefined,
    previewSide: false,
  });
});

describe("what changed in an element", () => {
  test("a changed component: its new prop, as rows and as text", () => {
    const d = baseDelta("src/Button.tsx#Button")!;
    expect(d.change).toBe("changed");
    expect(d.rows.map((r) => `${r.group} ${r.sign} ${r.text}`)).toContain('Props + size?: "s" | "m"');
    expect(deltaText("src/Button.tsx#Button")).toStartWith("Button (src/Button.tsx): changed since master");
  });
  test("an added one is new", () => {
    expect(baseDelta("src/Button.tsx#Badge")!.change).toBe("added");
  });
});

describe("element menu: Compare with master", () => {
  test("a changed element offers Compare with master (⌥⇧D) and with another branch, in its navigate group", () => {
    const es = elementMenu("src/Button.tsx#Button");
    expect(item(es, "compare-base")?.label).toBe("Compare with master");
    expect(item(es, "compare-base")?.hint).toBe(keyHint("compareBase"));
    expect(item(es, "compare-other")?.label).toBe("Compare with another branch…");
    // before the first separator: navigate comes first
    const firstSep = labels(es).indexOf("|");
    expect(labels(es).indexOf("Compare with master")).toBeLessThan(firstSep);
  });
  test("an unchanged element, or no base branch: nothing", () => {
    expect(item(elementMenu("src/util.ts#sum"), "compare-base")).toBeUndefined();
    useBaseCompare.setState({ base: undefined });
    expect(item(elementMenu("src/Button.tsx#Button"), "compare-base")).toBeUndefined();
  });
});

describe("the comparison's own menu", () => {
  test("popover: Diff in Code, File diff, All changes | Next, Previous | Copy | Ask Claude | Close", () => {
    expect(labels(baseMenu("src/Button.tsx#Button", "diagram"))).toEqual([
      "Diff in Code",
      "File diff with master",
      "All changes since master",
      "|",
      "Next change",
      "Previous change",
      "|",
      "Copy what changed",
      "|",
      "Ask Claude about this",
      "|",
      "Close",
    ]);
  });
  test("the Code peek has no Diff in Code (it is one), and takes its own entries", () => {
    const es = baseMenu("src/Button.tsx#Button", "code", [{ type: "item", value: "base-revert", label: "Revert these lines to master", onSelect: () => {} }]);
    expect(item(es, "base-code")).toBeUndefined();
    expect(item(es, "base-revert")).toBeDefined();
  });
});

describe("opening and stepping", () => {
  test("toggle opens where you are and closes again; an unchanged element opens nothing", () => {
    expect(toggleBaseCompare("src/Button.tsx#Button", "tree", { row: "0.1" })).toBe(true);
    expect(useBaseCompare.getState().open).toEqual({ id: "src/Button.tsx#Button", where: "tree", at: undefined, row: "0.1" });
    toggleBaseCompare("src/Button.tsx#Button", "tree");
    expect(useBaseCompare.getState().open).toBeUndefined();
    expect(toggleBaseCompare("src/util.ts#sum", "tree")).toBe(false);
  });
  test("in Live preview the key puts master beside, and takes it away", () => {
    useExplorer.getState().setViewMode("preview");
    toggleBaseCompare();
    expect(useBaseCompare.getState().previewSide).toBe(true);
    toggleBaseCompare();
    expect(useBaseCompare.getState().previewSide).toBe(false);
  });
  test("F7 order is file order, wrapping", () => {
    expect(changedOrder()).toEqual(["src/Button.tsx#Button", "src/Button.tsx#Badge"]);
    expect(stepChanged("src/Button.tsx#Badge", 1)).toBe("src/Button.tsx#Button");
    toggleBaseCompare("src/Button.tsx#Button", "details");
    goToChange(1);
    expect(useBaseCompare.getState().open?.id).toBe("src/Button.tsx#Badge");
    closeBaseCompare();
  });
});

describe("theme: the base branch's colour is a theme key", () => {
  test("Base branch (master) in the editor's Changes group, with a default for each built-in", () => {
    expect(THEME_COLOR_FIELDS.filter((f) => f.group === "Changes").map((f) => f.key)).toEqual(["diffBase"]);
    for (const t of BUILT_IN_THEMES) expect(optionalDefaults(t).diffBase).toMatch(/^#[0-9a-f]{6}$/i);
  });
  test("a theme that sets it writes the diff.master variables, and keeps it through a save", () => {
    const graphite = BUILT_IN_THEMES.find((t) => t.id === "graphite")!;
    const custom = toAppTheme({ label: "Mine", mode: "dark", colors: { ...graphite.colors, diffBase: "#aa66ff" } }, "custom-x")!;
    expect(custom.colors.diffBase).toBe("#aa66ff");
    const vars = themeVariables(custom);
    expect(vars["--chakra-colors-diff-master-solid"]).toBe("#aa66ff");
    expect(Object.keys(vars)).toContain("--chakra-colors-diff-master-subtle");
  });
  test("the built-in themes have the base branch's tokens: not under `base`, Chakra's reserved condition key", () => {
    // `diff.base` gave no --chakra-colors-diff-base-* at all, so the "vs master" chip had no colour (tester round-1 observation)
    const vars = [...system.tokens.cssVarMap.values()].flatMap((m) => [...m.keys()]);
    for (const k of ["solid", "subtle", "fg"]) {
      expect(system.token(`colors.diff.master.${k}`, "missing")).not.toBe("missing");
      expect(vars).toContain(`--chakra-colors-diff-master-${k}`);
    }
  });
});

describe("reading the changes since the base", () => {
  test("a branch changing thousands of files: only files with a scanned declaration are read, a few at once", async () => {
    const real = globalThis.fetch;
    let open = 0;
    let most = 0;
    const sources: string[] = [];
    const files = [...Array.from({ length: 2000 }, (_, i) => ({ path: `bulk/f${i}.txt`, status: "modified", additions: 1, deletions: 1 })), { path: "src/Button.tsx", status: "modified", additions: 6, deletions: 2 }];
    globalThis.fetch = (async (input: string) => {
      const url = String(input);
      if (url.startsWith("/api/git/status")) return Response.json({ repo: { root: "/p", branch: "feature/size", defaultBranch: "master" }, compared: { sha: "abc1234def" }, files });
      sources.push(url);
      open++;
      most = Math.max(most, open);
      await Bun.sleep(1);
      open--;
      return Response.json({ text: url.includes("sha=worktree") ? AFTER : BEFORE });
    }) as typeof fetch;
    try {
      useBaseCompare.setState({ dir: undefined, base: undefined, changes: new Map(), texts: new Map() });
      await refreshBaseCompare();
      expect(sources.some((u) => u.includes("bulk"))).toBe(false);
      expect(most).toBeLessThanOrEqual(8);
      expect(useBaseCompare.getState().changes.get("src/Button.tsx#Badge")).toBe("added");
      expect(useBaseCompare.getState().files.length).toBe(2001);
    } finally {
      globalThis.fetch = real;
    }
  });
});

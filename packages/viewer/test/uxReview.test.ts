import { describe, expect, test } from "bun:test";
import { getSearchQuery, search, SearchQuery, setSearchQuery } from "@codemirror/search";
import { EditorState } from "@codemirror/state";
import type { MenuEntry } from "@pervidere/design-system";
import type { Edge } from "@pervidere/schema";
import { runMenuEntries } from "../src/components/git/runMenu.tsx";
import { apartFromCopy } from "../src/components/menus/elementMenu.tsx";
import { serverDownEntries } from "../src/components/menus/serverDownMenu.tsx";
import { closeAllTabs, keepTab, openCode, stepTab, useCodeEditor } from "../src/lib/codeEditor.ts";
import { quickOpenFiles } from "../src/lib/codeFiles.ts";
import { cleanFont, cleanPrefs, DEFAULT_EDITOR_PREFS, setEditorPrefs } from "../src/lib/editorPrefs.ts";
import { panelMenuEntries } from "../src/lib/fileViewMenus.ts";
import { countLabel, countMatches } from "../src/lib/findPanel.ts";
import { symbolScore, wordScore } from "../src/lib/fuzzy.ts";
import { beforeMatch } from "../src/lib/hitText.ts";
import { inMacOrder } from "../src/lib/keymap.ts";
import { pairLabel } from "../src/lib/pairLabel.ts";
import { countProblems, openProblems, problemResults } from "../src/lib/problems.ts";
import { recentCommands, usedCommand } from "../src/lib/recentCommands.ts";
import { isUnreachable } from "../src/lib/serverLink.ts";
import { typeAhead } from "../src/lib/treeReveal.ts";
import { columnsOf, EDITOR_MIN } from "../src/lib/viewModel.ts";

const labels = (es: MenuEntry[]) => es.map((e) => (e.type === "separator" ? "|" : String(e.label)));

describe("the columns share the window", () => {
  const at = (room: number, over: Partial<Parameters<typeof columnsOf>[0]> = {}) => columnsOf({ room, sidebar: 320, dock: 440, dockOpen: true, forced: false, ...over });
  test("room for all three: as asked", () => expect(at(1500)).toEqual({ dock: 440, sidebar: true }));
  test("too narrow: the right sidebar folds first, then the dock narrows", () => {
    expect(at(1000)).toEqual({ dock: 440, sidebar: false });
    const small = at(880);
    expect(small.sidebar).toBe(false);
    expect(small.dock).toBeLessThan(440);
    expect(880 - 40 - small.dock).toBeGreaterThanOrEqual(EDITOR_MIN);
  });
  test("asked for anyway: the sidebar stays, the dock gives", () => {
    const r = at(1100, { forced: true });
    expect(r.sidebar).toBe(true);
    expect(r.dock).toBeLessThan(440);
  });
  test("before the window was measured: nothing folds", () => expect(at(0)).toEqual({ dock: 440, sidebar: true }));
});

describe("menus of the new places", () => {
  test("a right panel can be maximized and restored", () => {
    const got: boolean[] = [];
    const menu = (max: boolean) => panelMenuEntries({ id: "diagram", panels: { diagram: true, preview: false }, onPanel: () => {}, onResetWidth: () => {}, max, onMax: (on) => got.push(on) });
    expect(labels(menu(false))).toContain("Maximize");
    const back = menu(true).find((e) => "value" in e && e.value === "maximize");
    expect(back).toMatchObject({ label: "Restore the Editor Beside" });
    if (back?.type === "item") back.onSelect();
    expect(got).toEqual([false]);
  });
  test("All changes' Run", () => {
    expect(labels(runMenuEntries({ busy: false, onChanged: () => {} }))).toEqual(["Run tests for my changes", "Run all with coverage"]);
    expect(runMenuEntries({ busy: true })).toMatchObject([{ value: "run-coverage", disabled: true }]);
  });
  test("the server's gone", () => {
    expect(labels(serverDownEntries("/tmp/pervidere.log"))).toEqual(["Try again", "|", "Copy the log's path"]);
    expect(labels(serverDownEntries(""))).toEqual(["Try again"]);
    expect(labels(serverDownEntries("", "strip"))).toEqual(["Try again", "Hide"]);
    expect(labels(serverDownEntries("", "status"))).toEqual(["Try again", "Show the notice"]);
  });
  test("two kinds of Copy in one menu are named apart", () => {
    const item = (label: string): MenuEntry => ({ type: "item", value: label, label, onSelect: () => {} });
    const copies: MenuEntry = { type: "submenu", value: "copy", label: "Copy", entries: [item("Path")] };
    expect(labels(apartFromCopy([item("Copy"), copies]))).toEqual(["Copy", "Copy path or reference"]);
    expect(labels(apartFromCopy([item("Open"), copies]))).toEqual(["Open", "Copy"]);
  });
});

describe("finding things", () => {
  test("⌘P finds files the diagram doesn't know, after a known one that matches as well", () => {
    expect(quickOpenFiles(["src/pack.ts"], [], [], "pack", ["package.json"]).map((f) => f.file).sort()).toEqual(["package.json", "src/pack.ts"]);
    expect(quickOpenFiles(["a/readme.ts"], [], [], "readme", ["b/readme.md"])[0]?.file).toBe("a/readme.ts");
  });
  test("a command whose words are typed whole comes before scattered letters", () => {
    expect(wordScore("Format Document", "format")).toBeGreaterThan(wordScore("Show Information", "format"));
    expect(wordScore("View: Toggle Panel", "panel toggle")).toBeGreaterThan(wordScore("Paint an elm Togglet", "panel toggle"));
  });
  test("a symbol typed exactly comes first, a test's last", () => {
    expect(symbolScore("Button", "src/Button.tsx", "Button")).toBeGreaterThan(symbolScore("ButtonGroup", "src/ButtonGroup.tsx", "Button"));
    expect(symbolScore("Button", "src/Button.tsx", "Button")).toBeGreaterThan(symbolScore("Button", "test/Button.test.tsx", "Button"));
  });
  test("letters typed in a tree go to the next row that starts with them", () => {
    const rows = ["app", "button", "card", "badge"];
    expect(typeAhead(rows, "b", 0)).toBe(1);
    expect(typeAhead(rows, "b", 1)).toBe(3);
    expect(typeAhead(rows, "bu", 1)).toBe(1);
    expect(typeAhead(rows, "ard", 0)).toBe(2);
    expect(typeAhead(rows, "zz", 0)).toBe(-1);
  });
  test("a hit far into a long line is cut before it, not after", () => {
    expect(beforeMatch("   const a = ", 13)).toBe("const a = ");
    const far = beforeMatch(`${"word ".repeat(60)}`, 300);
    expect(far.startsWith("…word")).toBe(true);
    expect(far.length).toBeLessThanOrEqual(49);
  });
  test("the commands used lately, each once, the last first", () => {
    // a minimal localStorage (bun has none)
    const g = globalThis as { localStorage?: unknown };
    const before = g.localStorage;
    const kept = new Map<string, string>();
    g.localStorage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) };
    for (const id of ["a", "b", "a"]) usedCommand(id);
    expect(recentCommands().slice(0, 2)).toEqual(["a", "b"]);
    g.localStorage = before;
  });
});

describe("the find bar counts", () => {
  const count = (doc: string, q: ConstructorParameters<typeof SearchQuery>[0], sel?: [number, number]) => {
    const state = EditorState.create({ doc, extensions: search(), selection: sel && { anchor: sel[0], head: sel[1] } }).update({ effects: setSearchQuery.of(new SearchQuery(q)) }).state;
    const query = getSearchQuery(state);
    return countLabel(countMatches(state, query), query);
  };
  test("which one of how many", () => {
    expect(count("ab ab ab", { search: "ab" })).toBe("3 results");
    expect(count("ab ab ab", { search: "ab" }, [3, 5])).toBe("2 of 3");
    expect(count("ab", { search: "x" })).toBe("No results");
    expect(count("ab", { search: "(", regexp: true })).toBe("Not a valid expression");
    expect(count("a".repeat(1500), { search: "a" })).toBe("1000+ results");
  });
});

describe("Problems shows every open file", () => {
  const p = (line: number, severity: "error" | "warning") => ({ line, severity, message: `m${line}\nmore` }) as never;
  const state = { problems: { "a.ts": [p(9, "warning"), p(12, "error")], "b.ts": [p(1, "error")], "closed.ts": [p(1, "error")] }, tabs: ["a.ts", "b.ts"], active: "b.ts" };
  test("the shown file first, closed files left out, This file alone", () => {
    expect(openProblems(state).map(([f]) => f)).toEqual(["b.ts", "a.ts"]);
    expect(openProblems(state, true).map(([f]) => f)).toEqual(["b.ts"]);
    expect(countProblems(openProblems(state))).toEqual({ errors: 2, warnings: 1 });
  });
  test("errors before warnings in a file", () => {
    expect(problemResults(openProblems(state), "x").locations!.map((l) => `${l.file}:${l.line}`)).toEqual(["b.ts:1", "a.ts:12", "a.ts:9"]);
  });
});

describe("editor settings", () => {
  test("saved values out of range fall back", () => {
    expect(cleanPrefs({ fontSize: 400, tabSize: 3, autoSave: "always", wrap: "yes" })).toEqual(DEFAULT_EDITOR_PREFS);
    expect(cleanPrefs({ fontSize: 15, wrap: true, autoSave: "focus" })).toEqual({ ...DEFAULT_EDITOR_PREFS, fontSize: 15, wrap: true, autoSave: "focus" });
    expect(cleanFont(`Fira Code"; } body { x`)).toBe("Fira Code  body  x");
  });
});

describe("preview tabs", () => {
  const tabs = () => useCodeEditor.getState().tabs;
  test("a click reuses the preview tab; kept, edited or opened for good it stays", () => {
    closeAllTabs();
    openCode({ file: "a.ts", line: 1 }, true, { preview: true });
    openCode({ file: "b.ts", line: 1 }, true, { preview: true });
    expect(tabs()).toEqual(["b.ts"]);
    keepTab("b.ts");
    openCode({ file: "c.ts", line: 1 }, true, { preview: true });
    openCode({ file: "d.ts", line: 1 });
    expect(tabs()).toEqual(["b.ts", "c.ts", "d.ts"]);
    openCode({ file: "e.ts", line: 1 }, true, { preview: true });
    expect(tabs()).not.toContain("c.ts");
    closeAllTabs();
  });
  test("turned off: every click is a tab", () => {
    setEditorPrefs({ previewTabs: false });
    openCode({ file: "a.ts", line: 1 }, true, { preview: true });
    openCode({ file: "b.ts", line: 1 }, true, { preview: true });
    expect(tabs()).toEqual(["a.ts", "b.ts"]);
    stepTab(1);
    expect(useCodeEditor.getState().active).toBe("a.ts");
    stepTab(-1);
    expect(useCodeEditor.getState().active).toBe("b.ts");
    setEditorPrefs({ previewTabs: true });
    closeAllTabs();
  });
});

test("one label for all the relations between two elements", () => {
  const edge = (kind: Edge["kind"], over: Partial<Edge> = {}) => ({ edge: { id: `${kind}`, source: "a", target: "b", kind, ...over } as Edge });
  const l = pairLabel([edge("imports", { specifiers: ["Card"] }), edge("renders"), edge("renders")]);
  expect(l.words.map((w) => w.kind)).toEqual(["imports", "renders"]);
  expect(l.title.split("\n").length).toBe(3);
  expect(l.quiet).toBe(false);
  expect(pairLabel([edge("imports")]).quiet).toBe(true);
});

test("macOS writes its modifiers ⌃⌥⇧⌘", () => {
  expect(inMacOrder("⌘⇧P")).toBe("⇧⌘P");
  expect(inMacOrder("⌘⌥⌃⇧K")).toBe("⌃⌥⇧⌘K");
  expect(inMacOrder("Ctrl+Shift+P")).toBe("Ctrl+Shift+P");
});

test("no answer at all is the server's, an error answer isn't", () => {
  expect(isUnreachable(new TypeError("Failed to fetch"))).toBe(true);
  expect(isUnreachable(new Error("Not found"))).toBe(false);
});

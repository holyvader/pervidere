import { describe, expect, test } from "bun:test";
import { foldable } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { highlightCode } from "@lezer/highlight";
import type { LanguageSupport } from "@codemirror/language";
import { keyLevelEntries, keyPickEntries } from "../src/components/menus/keyMenu.tsx";
import { hasCodeLanguage, isYamlFile } from "../src/lib/codeFiles.ts";
import { highlightClasses, language } from "../src/lib/codeHighlight.ts";
import { editorLanguage } from "../src/lib/editorThemes.ts";
import { keyLevels, keyPathOf, keySiblings, topKeys } from "../src/lib/keyLevels.ts";

const SRC = `# the checks
name: ci
on: { push: { branches: [main, "dev"] } }
"run name": &who 'x'
jobs:
  test:
    timeout: 10
    retry: true
    steps:
      - uses: actions/checkout@v4
        with:
          depth: 0

      - run: |
          bun install
          bun test
      - plain
  lint: ~
`;
const support = language("ci.yml") as LanguageSupport;
const state = EditorState.create({ doc: SRC, extensions: support });
/** The offset of `text`, `by` further. */
const at = (text: string, by = 0) => {
  const i = SRC.indexOf(text);
  expect(i).toBeGreaterThanOrEqual(0);
  return i + by;
};
const pathAt = (text: string, by = 0) => keyPathOf(keyLevels(state, at(text, by)));
const labels = (entries: ReturnType<typeof keyLevelEntries>) => entries.map((e) => (e.type === "separator" ? "|" : e.label));

describe("YAML in Code", () => {
  test("a .yaml or .yml file has a language of its own, with its own editor colours", () => {
    for (const f of ["docker-compose.yml", ".github/workflows/ci.yaml", "A.YML"]) {
      expect(isYamlFile(f) && hasCodeLanguage(f)).toBe(true);
      expect(editorLanguage(f)).toBe("yaml");
    }
    expect(isYamlFile("yaml.ts")).toBe(false);
  });

  test("keys, text, numbers, true / null, comments and block text each in their theme colour", () => {
    const got = new Map<string, string>();
    highlightCode(SRC, support.language.parser.parse(SRC), highlightClasses, (text, cls) => text.trim() && got.set(text.trim(), cls), () => {});
    const want = { name: "property", ci: "string", '"run name"': "property", "'x'": "string", '"dev"': "string", "10": "number", true: "constant", "~": "constant", "# the checks": "comment", "bun install": "string", "{": "punct", "-": "punct" };
    for (const [text, group] of Object.entries(want)) expect(`${text} ${got.get(text)}`).toBe(`${text} pv-hl-${group}`);
  });

  test("a key, a list item and block text fold to their first line; a one-line value doesn't", () => {
    const fold = (text: string) => {
      const line = state.doc.lineAt(at(text));
      const r = foldable(state, line.from, line.to);
      return r && [state.doc.lineAt(r.from).text.trim(), state.doc.lineAt(r.to).text.trim()];
    };
    expect(fold("jobs:")).toEqual(["jobs:", "lint: ~"]);
    expect(fold("steps:")).toEqual(["steps:", "- plain"]);
    expect(fold("- uses:")).toEqual(["- uses: actions/checkout@v4", "depth: 0"]);
    expect(fold("- run:")).toEqual(["- run: |", "bun test"]);
    expect(fold("name: ci")).toBeNull();
  });

  test("IDE-55 the breadcrumb says the keys and list items around the caret", () => {
    expect(pathAt("# the")).toBe("");
    expect(pathAt("depth", 2)).toBe("jobs.test.steps[0].with.depth");
    // anywhere on the line: its indent, its end, an item's dash
    expect(pathAt("    steps:")).toBe("jobs.test.steps");
    expect(pathAt("steps:", 6)).toBe("jobs.test.steps");
    expect(pathAt("- run")).toBe("jobs.test.steps[1]");
    expect(pathAt("bun test")).toBe("jobs.test.steps[1].run");
    expect(pathAt("plain")).toBe("jobs.test.steps[2]");
    expect(pathAt('"dev"', 1)).toBe("on.push.branches[1]");
    expect(pathAt('"run name"')).toBe('["run name"]');
    expect(keyLevels(state, at("depth")).map((l) => l.line)).toEqual([5, 6, 9, 10, 11, 12]);
  });

  test("on a comma in a one-line list: the item it ends", () => {
    expect(pathAt('main, ', 4)).toBe("on.push.branches[0]");
  });

  test("broken YAML, an empty file and two documents don't throw", () => {
    for (const doc of ["", "\n", "a:\n  - b: [1,\n c", ": :", "a: 1\n---\nb:\n  c: 2\n"]) {
      const s = EditorState.create({ doc, extensions: support });
      for (let i = 0; i <= doc.length; i++) keyLevels(s, i);
      topKeys(s);
    }
    const two = EditorState.create({ doc: "a: 1\n---\nb:\n  c: 2\n", extensions: support });
    expect(topKeys(two).map((l) => l.label)).toEqual(["a", "b"]);
    expect(keyPathOf(keyLevels(two, 15))).toBe("b.c");
  });

  test("a level's picker lists what stands beside it, an item by its first line", () => {
    expect(topKeys(state).map((l) => l.label)).toEqual(["name", "on", "run name", "jobs"]);
    const head = at("depth");
    expect(keySiblings(state, head, 1).map((l) => l.label)).toEqual(["test", "lint"]);
    expect(labels(keyPickEntries("ci.yml", state, keySiblings(state, head, 3)))).toEqual(["[0] uses: actions/checkout@v4", "[1] run: |", "[2] plain"]);
  });

  test("a map of thousands of keys lists the ones around the caret's", () => {
    const s = EditorState.create({ doc: Array.from({ length: 3000 }, (_, i) => `k${i}: 1`).join("\n"), extensions: support });
    const all = topKeys(s);
    expect(all.length).toBe(3000);
    const got = labels(keyPickEntries("pnpm-lock.yaml", s, all, all[1500]!.from));
    expect(got.length).toBe(102);
    expect([got[0], got[51], got.at(-1)]).toEqual(["1450 more above", "k1500", "1450 more below"]);
  });

  test("a level's right-click menu: go to it, copy its path, ask about it", () => {
    const entries = keyLevelEntries("ci.yml", keyLevels(state, at("depth")));
    expect(labels(entries)).toEqual(["Go to it", "|", "Copy", "|", "Ask Claude about depth"]);
    const copy = entries.find((e) => e.type === "submenu")!;
    expect(copy.type === "submenu" && labels(copy.entries)).toEqual(["Key path", "Key", "Path:line"]);
  });
});

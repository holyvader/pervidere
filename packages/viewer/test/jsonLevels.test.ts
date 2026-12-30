import { describe, expect, test } from "bun:test";
import type { Extension } from "@codemirror/state";
import { EditorState } from "@codemirror/state";
import { keyLevelEntries, keyPickEntries } from "../src/components/menus/keyMenu.tsx";
import { hasKeyLevels } from "../src/lib/codeFiles.ts";
import { language } from "../src/lib/codeHighlight.ts";
import { keyLevels, keyPathOf, keySiblings, topKeys } from "../src/lib/keyLevels.ts";

const SRC = `{
  // read by the build
  "name": "shop",
  "exports": { ".": "./index.js", "./ui": null },
  "steps": [
    {
      "name": "Install",
      "with": {
        "node": 24
      }
    },
    { "name": "Test", "on": ["push", true] },
    {},
    7
  ],

  "last": {}
}
`;
const json = language("tsconfig.json") as Extension;
const stateOf = (doc: string) => EditorState.create({ doc, extensions: json });
const state = stateOf(SRC);
const at = (text: string, by = 0) => {
  const i = SRC.indexOf(text);
  expect(i).toBeGreaterThanOrEqual(0);
  return i + by;
};
const pathAt = (text: string, by = 0) => keyPathOf(keyLevels(state, at(text, by)));
const labels = (entries: ReturnType<typeof keyLevelEntries>) => entries.map((e) => (e.type === "separator" ? "|" : e.label));

describe("JSON in Code", () => {
  test("JSON and YAML files have a breadcrumb of keys, others don't", () => {
    expect(["package.json", "tsconfig.jsonc", "ci.yml"].every(hasKeyLevels)).toBe(true);
    expect(["a.ts", "README.md", ".gitignore"].some(hasKeyLevels)).toBe(false);
  });

  test("IDE-55 the breadcrumb says the keys and list items around the caret in JSON", () => {
    expect(pathAt("{")).toBe("");
    expect(pathAt('"name"', 3)).toBe("name");
    expect(pathAt("24")).toBe("steps[0].with.node");
    expect(pathAt('"push"', 2)).toBe("steps[1].on[0]");
    expect(pathAt("true")).toBe("steps[1].on[1]");
    expect(pathAt("7")).toBe("steps[3]");
    expect(pathAt('"./ui"')).toBe('exports["./ui"]');
    expect(keyLevels(state, at("24")).map((l) => l.line)).toEqual([5, 6, 8, 9]);
  });

  test("anywhere on a line: its indent, its end, a closing bracket and the comma after it", () => {
    expect(pathAt('      "with"')).toBe("steps[0].with");
    expect(pathAt('"with": {', 9)).toBe("steps[0].with");
    expect(pathAt("      }\n")).toBe("steps[0].with");
    expect(pathAt("    },")).toBe("steps[0]");
    expect(pathAt("    },", 6)).toBe("steps[0]");
    expect(pathAt('"shop",', 7)).toBe("name");
  });

  test("a level's picker lists what stands beside it, an item by its first fields", () => {
    expect(topKeys(state).map((l) => l.label)).toEqual(["name", "exports", "steps", "last"]);
    const head = at("24");
    expect(keySiblings(state, head, 2).map((l) => l.label)).toEqual(["name", "with"]);
    expect(labels(keyPickEntries("a.json", state, keySiblings(state, head, 1)))).toEqual(['[0] "name": "Install", "with": { "node": 24 }', '[1] "name": "Test", "on": ["push", true]', "[2] {}", "[3] 7"]);
    expect(topKeys(stateOf('[1, {"a": 2}]')).map((l) => l.label)).toEqual(["[0]", "[1]"]);
  });

  test("broken, empty and half-written JSON doesn't throw", () => {
    for (const doc of ["", "\n", "{", '{"a": [1,, {"b": ', '{"a" 1, : 2}', "]", "3", '{"a": 1,}']) {
      const s = stateOf(doc);
      for (let i = 0; i <= doc.length; i++) keyLevels(s, i);
      topKeys(s);
    }
  });

  test("a list of many thousands: the place is right, and moving in it stays quick", () => {
    const s = stateOf(`[\n${Array.from({ length: 30_000 }, (_, i) => `  { "id": ${i} }`).join(",\n")}\n]`);
    const line = s.doc.line(20_002);
    keyLevels(s, line.from);
    const from = performance.now();
    for (let i = 0; i < 200; i++) keyLevels(s, line.from + (i % 5));
    expect(performance.now() - from).toBeLessThan(500);
    expect(keyPathOf(keyLevels(s, line.from + 6))).toBe("[20000].id");
  });
});

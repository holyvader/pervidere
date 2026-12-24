import { describe, expect, test } from "bun:test";
import type { PluginInfo } from "@pervidere/schema/plugins";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { system } from "@pervidere/design-system";
import { dropTimers, PLUGIN_CHIP_COLOR, pluginLanguageInputs, pluginState, pluginThemeId, pluginThemes, shouldPauseCode } from "../src/lib/pluginRules.ts";

const fixtures = join(import.meta.dir, "../../fixtures/plugins");
const read = (p: string) => readFileSync(join(fixtures, p), "utf8");

const code = (over: Partial<PluginInfo> = {}): PluginInfo => ({
  id: "word-count",
  manifest: { id: "word-count", name: "Word Count", version: "1.0.0", apiVersion: 1, main: "main.js", permissions: ["editor:read", "editor:write"] },
  errors: [],
  warnings: [],
  hasCode: true,
  integrity: "aaa",
  files: [],
  ...over,
});
const aurora = (): PluginInfo => {
  const manifest = JSON.parse(read("aurora-themes/plugin.json"));
  return { id: "aurora-themes", manifest, errors: [], warnings: [], hasCode: false, integrity: "x", files: manifest.contributes.themes.map((t: { path: string }) => ({ path: t.path, text: read(`aurora-themes/${t.path}`) })) };
};

describe("pluginState (F2.6, spec §3.4)", () => {
  const consent = { on: true, integrity: "aaa", permissions: ["editor:read", "editor:write"] as ("editor:read" | "editor:write")[] };
  test("on, same integrity, permissions covered → run", () => {
    expect(pluginState(code(), consent)).toEqual({ state: "run" });
  });
  test("IDE-8 changed integrity → needs review", () => {
    expect(pluginState(code({ integrity: "bbb" }), consent)).toEqual({ state: "needs-review", reason: "changed" });
  });
  test("IDE-8 a permission added → needs review", () => {
    expect(pluginState(code(), { ...consent, permissions: ["editor:read"] })).toEqual({ state: "needs-review", reason: "permission" });
  });
  test("declarative with changed integrity stays on; off without consent", () => {
    expect(pluginState(aurora(), { on: true, integrity: "old", permissions: [] })).toEqual({ state: "on" });
    expect(pluginState(aurora(), undefined)).toEqual({ state: "off" });
    expect(pluginState(code(), { ...consent, on: false })).toEqual({ state: "off" });
  });
  test("invalid and incompatible can't run whatever the consent", () => {
    expect(pluginState(code({ errors: ["x"] }), consent).state).toBe("invalid");
    expect(pluginState(code({ incompatible: true }), consent).state).toBe("incompatible");
  });
});

describe("plugin themes (F4, A8, A9)", () => {
  test("the fixture's two themes: ours and VS Code's, with the app's ids, labels and plugin", () => {
    const { themes, warnings } = pluginThemes(aurora());
    expect(warnings).toEqual([]);
    expect(themes.map((t) => [t.id, t.label, t.mode])).toEqual([
      ["plugin-aurora-themes.aurora-dark", "Aurora Dark", "dark"],
      ["plugin-aurora-themes.aurora-day", "Aurora Day", "light"],
    ]);
    expect(themes[0]!.colors.background).toBe("#101a2c");
    expect(themes[1]!.colors.code).toBe("#fdf6e3");
    expect(themes[0]!.plugin).toEqual({ id: "aurora-themes", name: "Aurora Themes" });
  });
  test("a colour that isn't a hex makes the theme invalid, naming the key (F4.7)", () => {
    const p = aurora();
    p.files[0] = { ...p.files[0]!, text: JSON.stringify({ colors: { background: "red; } body { display:none" } }) };
    const { themes, warnings } = pluginThemes(p);
    expect(themes.map((t) => t.id)).toEqual(["plugin-aurora-themes.aurora-day"]);
    expect(warnings[0]).toContain('"background"');
  });
  test("missing colours are filled and reported", () => {
    const p = aurora();
    p.files[0] = { ...p.files[0]!, text: JSON.stringify({ mode: "dark", colors: { background: "#101a2c" } }) };
    expect(pluginThemes(p).warnings).toEqual(["aurora-dark: 11 colours were missing and filled from the default dark theme"]);
  });
  test("ids split one way (A9) and never hold a quote", () => {
    expect(pluginThemeId("a-b", "c")).not.toBe(pluginThemeId("a", "b-c"));
    expect(pluginThemeId("a-b", "c")).toBe("plugin-a-b.c");
    for (const t of pluginThemes(aurora()).themes) expect(t.id).not.toContain('"');
  });
});

describe("plugin languages (F5)", () => {
  test("the fixture's grammar is accepted", () => {
    const manifest = JSON.parse(read("graphql-lang/plugin.json"));
    const info: PluginInfo = { id: "graphql-lang", manifest, errors: [], warnings: [], hasCode: false, integrity: "x", files: [{ path: "graphql.grammar.json", text: read("graphql-lang/graphql.grammar.json") }] };
    const r = pluginLanguageInputs(info);
    expect(r.warnings).toEqual([]);
    expect(r.languages.map((l) => [l.id, l.label, l.extensions])).toEqual([["graphql", "GraphQL", [".graphql", ".gql"]]]);
  });
  test("a broken grammar is a warning on the row, not an error", () => {
    const manifest = JSON.parse(read("graphql-lang/plugin.json"));
    const info: PluginInfo = { id: "graphql-lang", manifest, errors: [], warnings: [], hasCode: false, integrity: "x", files: [{ path: "graphql.grammar.json", text: '{"states":{"start":[{"regex":"a*","token":"keyword"}]}}' }] };
    const r = pluginLanguageInputs(info);
    expect(r.languages).toEqual([]);
    expect(r.warnings[0]).toContain("matches the empty string");
  });
});

describe("the crash-loop guard (A20)", () => {
  test("code plugins pause when the app closed while starting them", () => {
    expect(shouldPauseCode(Date.now())).toBe(true);
    expect(shouldPauseCode(null)).toBe(false);
    expect(shouldPauseCode(undefined)).toBe(false);
    expect(shouldPauseCode("1")).toBe(false);
  });
});

describe("plugin chip colours", () => {
  test("every chip colour is a real colour token (TagChip turns it into a CSS variable as is)", () => {
    for (const [use, token] of Object.entries(PLUGIN_CHIP_COLOR)) {
      expect({ use, value: system.token(`colors.${token}`) }).toEqual({ use, value: expect.stringMatching(/^var\(--chakra-colors-/) });
    }
  });

  test("permission chips are amber (the diff 'changed' hue), contributions are not", () => {
    expect(PLUGIN_CHIP_COLOR.permission).toStartWith("diff.changed.");
    expect(PLUGIN_CHIP_COLOR.newPermission).toStartWith("diff.changed.");
    expect(PLUGIN_CHIP_COLOR.contribution).toStartWith("kind.module.");
  });
});

describe("status timers on stop (re-check 2, N-R2a)", () => {
  test("a stopped plugin's pending status updates are cancelled; other plugins' stay", async () => {
    const timers = new Map<string, ReturnType<typeof setTimeout>>();
    const fired: string[] = [];
    for (const key of ["word-count/words", "word-count/lines", "other/x"]) timers.set(key, setTimeout(() => fired.push(key), 5));
    dropTimers(timers, "word-count");
    expect([...timers.keys()]).toEqual(["other/x"]);
    await new Promise((r) => setTimeout(r, 20));
    expect(fired).toEqual(["other/x"]);
  });
});

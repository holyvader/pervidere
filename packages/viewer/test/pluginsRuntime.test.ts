import { afterAll, describe, expect, test } from "bun:test";
import type { PluginInfo } from "@pervidere/schema/plugins";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/*
 * lib/plugins.ts driven as the app drives it, with a fake /api/plugins and localStorage (bun has
 * neither): the guards and the consent path of review S1, S2, S3, S5, S7.
 */
const store = new Map<string, string>();
const g = globalThis as Record<string, unknown>;
const saved = { localStorage: g.localStorage, fetch: g.fetch, document: g.document };
afterAll(() => Object.assign(g, saved));
g.localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
};

// what the theme layer touches when the plugins' themes are applied
const el = () => ({ id: "", textContent: "", before: () => {} });
g.document = {
  documentElement: { style: { setProperty: () => {}, removeProperty: () => {} }, classList: { toggle: () => {}, contains: () => false }, setAttribute: () => {}, removeAttribute: () => {}, getAttribute: () => null },
  getElementById: () => null,
  createElement: el,
  head: { appendChild: () => {} },
};

const fixtures = join(import.meta.dir, "../../fixtures/plugins");
const read = (p: string) => readFileSync(join(fixtures, p), "utf8");
const graphql = (): PluginInfo => {
  const manifest = JSON.parse(read("graphql-lang/plugin.json"));
  return { id: "graphql-lang", manifest, errors: [], warnings: [], hasCode: false, integrity: "g1", files: ["graphql.grammar.json", "snippets.json"].map((p) => ({ path: p, text: read(`graphql-lang/${p}`) })) };
};
const wordCount = (integrity: string, permissions: ("editor:read" | "editor:write")[]): PluginInfo => ({
  id: "word-count",
  manifest: { id: "word-count", name: "Word Count", version: "1.0.0", apiVersion: 1, main: "main.js", permissions },
  errors: [],
  warnings: [],
  hasCode: true,
  integrity,
  files: [],
});
let list: PluginInfo[] = [graphql(), wordCount("w2", ["editor:read", "editor:write"])];
g.fetch = async (url: string) => {
  if (String(url).startsWith("/api/plugins/code")) return new Response(JSON.stringify({ error: "not in tests" }), { status: 500 });
  return new Response(JSON.stringify({ dir: "/p", apiVersion: 1, plugins: list }), { status: 200 });
};

// the last session froze on GraphQL's first parse, and quit (no pagehide) while starting code plugins
store.set("pervidere.pluginLangParsing", JSON.stringify("graphql-lang/graphql"));
store.set("pervidere.plugins", JSON.stringify({ "graphql-lang": { on: true, integrity: "g1", permissions: [] } }));
const P = { ...(await import("../src/lib/plugins.ts")), ...(await import("../src/lib/pluginsStore.ts")) };
// another test file may have loaded lib/plugins.ts first (one bun process): start from this file's storage
P.usePlugins.setState({ list: undefined, consents: JSON.parse(store.get("pervidere.plugins")!), masterOff: false, paused: false, runtime: {}, dropped: {}, found: {}, slow: {}, status: {} });
const L = await import("../src/lib/pluginLanguages.ts");
const { PARSING_KEY, STARTING_KEY } = await import("../src/lib/pluginRules.ts");
const registered = () => L.pluginLanguages().map((l) => l.id);
const settle = () => new Promise((r) => setTimeout(r, 20));

describe("the language guard at boot (review S1)", () => {
  test("a language the app froze on last time stays off, and its row says why", async () => {
    P.startPlugins();
    await settle();
    expect(P.usePlugins.getState().list?.plugins.length).toBe(2);
    expect(registered()).not.toContain("graphql");
    expect(P.usePlugins.getState().slow["graphql-lang"]).toContain("stopped responding");
    expect(store.has(PARSING_KEY)).toBe(false);
  });
  test("turning the plugin off and on brings it back; its first parse leaves the mark, leaving the page clears it", async () => {
    P.setOn("graphql-lang", false);
    P.setOn("graphql-lang", true);
    expect(registered()).toContain("graphql");
    expect(P.usePlugins.getState().slow["graphql-lang"]).toBeUndefined();
    L.languageEvents.parsing(L.pluginLanguages()[0]!);
    expect(store.get(PARSING_KEY)).toBe(JSON.stringify("graphql-lang/graphql"));
    dispatchEvent(new Event("pagehide"));
    expect(store.has(PARSING_KEY)).toBe(false);
  });
});

describe("a language the breaker turned off stays off (review S2)", () => {
  test("the next apply (Reload, any toggle, the master switch) doesn't bring it back", async () => {
    const lang = L.pluginLanguages().find((l) => l.id === "graphql");
    expect(lang).toBeDefined();
    L.languageEvents.failed(lang!, "too slow");
    P.setMasterOff(true);
    P.setMasterOff(false);
    await P.load();
    expect(registered()).not.toContain("graphql");
    P.setOn("graphql-lang", false);
    P.setOn("graphql-lang", true);
    expect(registered()).toContain("graphql");
  });
});

describe("leaving the page isn't a crash (review S3)", () => {
  test("pagehide clears the crash-loop mark, so a reload within 10 s doesn't pause code plugins", () => {
    store.set(STARTING_KEY, JSON.stringify(Date.now()));
    dispatchEvent(new Event("pagehide"));
    expect(store.has(STARTING_KEY)).toBe(false);
  });
});

describe("the master switch keeps each row's state (review S5, design D4)", () => {
  test("a code plugin that would run reads On (· all off), not Starting…", () => {
    const info = wordCount("w2", ["editor:read"]);
    const s = { consents: { "word-count": { on: true, integrity: "w2", permissions: ["editor:read" as const] } }, runtime: {}, paused: false };
    expect(P.stateOf(info, { ...s, masterOff: true }).state).toBe("on");
    expect(P.stateOf(info, { ...s, masterOff: false }).state).toBe("starting");
  });
});

describe("consent records what the dialog showed (review S7)", () => {
  test("the plugin changed while the dialog was open: nothing is allowed", () => {
    const shown = wordCount("w1", ["editor:read"]);
    expect(P.setOn("word-count", true, shown)).toBe(false);
    expect(P.usePlugins.getState().consents["word-count"]).toBeUndefined();
  });
  test("the permissions recorded are the dialog's, so one added since still needs review", () => {
    list = [graphql(), wordCount("w2", ["editor:read", "editor:write"])];
    // same files, but the dialog was opened from a listing that asked for less
    const shown = wordCount("w2", ["editor:read"]);
    expect(P.setOn("word-count", true, shown)).toBe(true);
    const c = P.usePlugins.getState().consents["word-count"]!;
    expect(c).toMatchObject({ on: true, integrity: "w2", permissions: ["editor:read"] });
    expect(P.stateOf(list[1]!).state).toBe("needs-review");
    P.setOn("word-count", false);
  });
});

describe("a built-in plugin after an app update", () => {
  const allowed = { on: true, integrity: "w2", permissions: ["editor:read" as const], hosts: [] };
  const loadWith = async (info: PluginInfo) => {
    P.usePlugins.setState({ consents: { "word-count": allowed } });
    list = [info];
    await P.load();
    const s = P.usePlugins.getState();
    return { state: P.stateOf(s.list!.plugins[0]!).state, kept: JSON.parse(store.get("pervidere.plugins") ?? "{}")["word-count"]?.integrity };
  };
  test("IDE-151 its new files go on without a review, and are the ones allowed from then on", async () => {
    const r = await loadWith({ ...wordCount("w3", ["editor:read"]), builtin: true });
    expect(r.state).not.toBe("needs-review");
    expect(r.kept).toBe("w3");
  });
  test("IDE-151 one that asks for more waits for the review", async () => {
    expect((await loadWith({ ...wordCount("w4", ["editor:read", "editor:write"]), builtin: true })).state).toBe("needs-review");
    expect(P.usePlugins.getState().consents["word-count"]!.integrity).toBe("w2");
  });
  test("IDE-8 one you added, changed, waits for the review", async () => {
    expect((await loadWith(wordCount("w5", ["editor:read"]))).state).toBe("needs-review");
    expect(P.usePlugins.getState().consents["word-count"]!.integrity).toBe("w2");
  });
});

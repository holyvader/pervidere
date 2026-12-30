import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import type { MenuEntry } from "@pervidere/design-system";
import { type Panel, panelRows, pluginPanelSources } from "@pervidere/schema/panels";
import type { PluginInfo, PluginManifest, PluginSourceDecl } from "@pervidere/schema/plugins";

/*
 * A plugin's data sources in a custom panel (API v5; contracts IDE-140 … IDE-142 and IDE-93): what the app
 * keeps of a plugin's answer, what it asks, where the rows are kept and what a row does. The worker sends
 * are recorded (there is no sandbox under bun), with a fake localStorage as in pluginBridge.test.ts.
 */
const store = new Map<string, string>();
const g = globalThis as Record<string, unknown>;
const saved = { localStorage: g.localStorage };
g.localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };

const { answerSource, askSource, readAnswer, sourceBlocked, sourceIo } = await import("../src/lib/pluginSources.ts");
const { catalogue, sourcesOn } = await import("../src/lib/panelCatalogue.ts");
const { gotKey, loadSource, panelReads, usePanelData } = await import("../src/lib/panelSources.ts");
const { pluginRows, rowLook } = await import("../src/lib/panelRows.ts");
const { openRow, rowMenu } = await import("../src/components/panels/panelMenus.tsx");
const { hostCall } = await import("../src/lib/pluginHost.ts");
const { v2Ctx, viewKeyOf } = await import("../src/lib/pluginBridge.ts");
const { usePlugins } = await import("../src/lib/pluginsStore.ts");
const { usePluginViews } = await import("../src/lib/pluginViews.ts");
const { consentHosts } = await import("../src/lib/pluginRules.ts");
const { useExplorer } = await import("../src/store.ts");

const decl: PluginSourceDecl = {
  id: "issues",
  title: "Tickets",
  says: "the tracker's tickets",
  view: "issues",
  row: { label: "title", kicker: "key", status: "status", tail: "updated" },
  sort: { by: "updated", desc: true },
  fields: [
    { id: "key", label: "Number", type: "text" },
    { id: "title", label: "Title", type: "text" },
    { id: "status", label: "Status", type: "text" },
    { id: "stage", label: "Stage", type: "choice", choices: ["to do", "done"] },
    { id: "mine", label: "Mine", type: "boolean" },
    { id: "points", label: "Points", type: "number" },
    { id: "updated", label: "Updated", type: "time" },
  ],
};
const manifest = (id: string, sources: PluginSourceDecl[]): PluginManifest =>
  ({ id, name: id === "trk" ? "Tracker" : id, version: "1.0.0", apiVersion: 5, main: "main.js", permissions: [], links: ["tracker.example"], contributes: { views: [{ id: "issues", title: "Tracker", icon: "ticket", tabs: true }], sources } }) as unknown as PluginManifest;
const info = (id: string, sources: PluginSourceDecl[] = [decl]): PluginInfo => ({ id, manifest: manifest(id, sources), errors: [], warnings: [], hasCode: true, integrity: `i-${id}`, files: [] }) as unknown as PluginInfo;
const TRK = info("trk");
const OTHER = info("other");
const consent = (p: PluginInfo, on = true) => ({ on, integrity: p.integrity, permissions: [], hosts: consentHosts(p.manifest!) });
const sends: { id: string; source: string; n: number; ask: { where: Record<string, unknown>; hints: boolean } }[] = [];
const realSend = sourceIo.sendSource;
sourceIo.sendSource = (id, source, n, ask) => (sends.push({ id, source, n, ask: ask as never }), true);
const LINKS = ["tracker.example"];
const SRC = "plugin:trk/issues";

beforeEach(() => {
  sends.length = 0;
  usePlugins.setState({ list: { plugins: [TRK, OTHER] } as never, consents: { trk: consent(TRK), other: consent(OTHER) } as never, runtime: { trk: { status: "running" }, other: { status: "running" } } as never, masterOff: false });
  usePanelData.setState({ dir: undefined, got: {} });
});
afterAll(() => {
  sourceIo.sendSource = realSend;
  Object.assign(g, saved);
  useExplorer.getState().leavePluginSpace();
  usePlugins.setState({ list: undefined, consents: {}, runtime: {} });
  usePluginViews.setState({ tabs: {}, docs: {} });
});

const hostile = {
  rows: [
    { id: "T-1", url: "https://tracker.example/T-1", icon: "check", tone: "success", html: "<img src=x>", values: { key: "T-1", title: "Fix <b>login</b>\nnow", status: "In Review", stage: "to do", mine: true, points: 3, updated: "2026-12-29T10:00:00Z", secret: "tok", onClick: "run()" } },
    { id: "T-2", url: "https://evil.example/T-2", icon: "skull", tone: "loud", values: { key: 7, title: "Two", status: "Done", stage: "anything", mine: "yes", points: "3", updated: "soon" } },
    { id: "T-2", values: { title: "Twice" } },
    { id: "", values: {} },
    "not a row",
  ],
  note: "Showing the 100\nmost recently updated",
  hints: { status: ["In Review", "In Review", "x".repeat(80), 7, "Done\nnow"], mine: ["true"], secret: ["a"] },
};

describe("what the app keeps of a plugin's answer", () => {
  test("IDE-140 a row keeps the declared fields of the declared type, a link to the plugin's own sites, and nothing else", () => {
    const a = readAnswer(hostile, decl, LINKS);
    if (typeof a === "string") throw new Error(a);
    expect(a.rows.map((r) => r.id)).toEqual(["T-1", "T-2"]);
    const [one, two] = a.rows;
    expect(Object.keys(one!).sort()).toEqual(["icon", "id", "tone", "url", "values"]);
    expect(one!.values).toEqual({ key: "T-1", title: "Fix <b>login</b> now", status: "In Review", stage: "to do", mine: true, points: 3, updated: "2026-12-29T10:00:00Z" });
    // a link elsewhere, an icon or tone the app doesn't have, and values of another type are dropped
    expect([two!.url, two!.icon, two!.tone]).toEqual([undefined, undefined, undefined]);
    expect(two!.values).toEqual({ key: undefined, title: "Two", status: "Done", stage: undefined, mine: undefined, points: undefined, updated: undefined });
    expect(a.note).toBe("Showing the 100 most recently updated");
    expect(a.hints).toEqual({ status: ["In Review", "x".repeat(60), "Done now"] });
  });

  test("IDE-140 at most 200 rows are kept, and an answer that isn't rows is refused with why", () => {
    const many = readAnswer({ rows: Array.from({ length: 500 }, (_, i) => ({ id: `T-${i}`, values: { title: "t" } })) }, decl, LINKS);
    expect(typeof many === "string" ? 0 : many.rows.length).toBe(200);
    expect(readAnswer("<html>", decl, LINKS)).toContain("object");
    expect(readAnswer({ rows: "all" }, decl, LINKS)).toContain("list");
  });

  test("IDE-140 a plugin's row is drawn by the app from the fields its source names: number, status, title, age", () => {
    const a = readAnswer(hostile, decl, LINKS);
    const source = catalogue().find((s) => s.id === SRC)!;
    const [row] = pluginRows(source, typeof a === "string" ? [] : a.rows);
    expect(row!.kind).toBe("plugin");
    const look = rowLook(row!, Date.parse("2026-12-30T10:00:00Z"));
    expect(look).toEqual({ icon: "check", tone: "success", kicker: "T-1", label: "Fix <b>login</b> now", status: "In Review", tail: "1 d ago" });
    // the source's own order: the newest first
    expect(panelRows(pluginRows(source, [{ id: "a", values: { updated: "2026-01-01T00:00:00Z" } }, { id: "b", values: { updated: "2026-06-01T00:00:00Z" } }]), { source: SRC }, undefined, catalogue()).rows.map((r) => r.id)).toEqual(["b", "a"]);
  });
});

describe("asking a plugin", () => {
  test("IDE-140 the plugin's code may only answer for a source it declared, and only its own request", async () => {
    const ctx = { plugin: { id: "trk", name: "Tracker", permissions: [], commands: new Set<string>(), statusItems: new Set<string>() }, userAction: () => false, ...v2Ctx(TRK) } as never;
    expect(await hostCall(ctx, "sources.provide", ["issues"])).toEqual({ ok: true, value: null });
    expect(((await hostCall(ctx, "sources.provide", ["files"])) as { ok: boolean }).ok).toBe(false);
    const asked = askSource("trk", "issues", { where: {} });
    await Promise.resolve();
    const n = sends.at(-1)!.n;
    // another plugin answering with that number changes nothing
    expect(answerSource("other", n, { rows: [{ id: "X", values: { title: "spoof" } }] }, LINKS)).toBe("Unknown request");
    expect(((await hostCall(ctx, "sources.answer", [n, hostile])) as { ok: boolean }).ok).toBe(true);
    expect((await asked).rows.map((r) => r.id)).toEqual(["T-1", "T-2"]);
    expect(((await hostCall(ctx, "sources.answer", [n, hostile])) as { ok: boolean }).ok).toBe(false);
  });

  test("IDE-141 what a block wants equal goes to the plugin, declared fields only; each different ask is read and kept apart", async () => {
    const panel: Panel = {
      version: 1,
      name: "t",
      title: "T",
      blocks: [
        { type: "list", source: SRC, where: { status: "In Review", mine: true } },
        { type: "table", source: SRC, columns: ["key"], where: { mine: true, status: ["in review"], title: { contains: "x" } } },
        { type: "count", items: [{ label: "All", source: SRC }, { label: "Done", source: SRC, where: { status: { not: "Done" } } }] },
        { type: "list", source: "git.changes" },
      ],
    };
    const reads = panelReads(panel);
    // the two status asks differ (the tracker decides about case), "not" and "contains" are the app's to test
    expect(reads.map((r) => r.key)).toEqual([`${SRC}?[["mine",[true]],["status",["In Review"]]]`, `${SRC}?[["mine",[true]],["status",["in review"]]]`, SRC, "git.changes"]);
    expect(gotKey("git.requests", { mine: true })).toBe("git.requests");
    const done = loadSource(SRC, undefined, false, { status: "In Review", secret: "x" } as never);
    await Promise.resolve();
    expect(sends.at(-1)).toMatchObject({ id: "trk", source: "issues", ask: { where: { status: ["In Review"] }, hints: false } });
    answerSource("trk", sends.at(-1)!.n, hostile, LINKS);
    await done;
    const got = usePanelData.getState().got[gotKey(SRC, { status: "In Review" })]!;
    expect(got.rows.map((r) => [r.id, r.kind, r.url])).toEqual([["T-1", "plugin", "https://tracker.example/T-1"], ["T-2", "plugin", undefined]]);
    // the app tests the rows again: only the one in review passes
    expect(panelRows(got.rows, { source: SRC, where: { status: "in review" } }, undefined, catalogue()).rows.map((r) => r.id)).toEqual(["T-1"]);
  });

  test("IDE-141 a plugin that is off, missing, stopped or silent gives no rows and says how to put it right", async () => {
    usePlugins.setState({ consents: { trk: consent(TRK, false) } as never });
    expect(sourceBlocked("trk", "issues")).toBe("Tracker is off. Turn it on in Settings › Plugins to see its rows here.");
    expect((await askSource("trk", "issues", { where: {} })).note).toContain("Settings › Plugins");
    expect(sends).toEqual([]);
    expect(sourceBlocked("gone", "issues")).toContain("isn't installed");
    expect(sourceBlocked("other", "files")).toContain("no list named");
    usePlugins.setState({ consents: { trk: consent(TRK) } as never, runtime: { trk: { status: "failed", reason: "x" } } as never });
    expect((await askSource("trk", "issues", { where: {} })).note).toContain("isn't running");
    usePlugins.setState({ runtime: { trk: { status: "running" } } as never });
    const asked = askSource("trk", "issues", { where: {} });
    await Promise.resolve();
    answerSource("trk", sends.at(-1)!.n, null, LINKS);
    expect(await asked).toEqual({ rows: [], note: "Tracker gave no rows. Try Refresh." });
  });

  test("IDE-142 the assistant is told about the sources of the plugins that are on, by their own names", () => {
    expect(sourcesOn().map((s) => s.id)).toEqual([SRC, "plugin:other/issues"]);
    usePlugins.setState({ consents: { trk: consent(TRK), other: consent(OTHER, false) } as never });
    expect(sourcesOn().map((s) => [s.id, s.title])).toEqual([[SRC, "Tracker: Tickets"]]);
    usePlugins.setState({ masterOff: true });
    expect(sourcesOn()).toEqual([]);
    // off or on, a panel made with it stays a panel
    expect(catalogue().some((s) => s.id === "plugin:other/issues")).toBe(true);
    expect(pluginPanelSources([TRK])[0]!.plugin).toEqual({ id: "trk", name: "Tracker", source: "issues", row: decl.row, view: "issues" });
  });
});

describe("a ticket row", () => {
  const labels = (es: MenuEntry[]) => es.map((e) => (e.type === "separator" ? "|" : String(e.label)));
  const row = () => {
    const a = readAnswer(hostile, decl, LINKS);
    return pluginRows(catalogue().find((s) => s.id === SRC)!, typeof a === "string" ? [] : a.rows)[0]!;
  };

  test("IDE-93 a ticket row has its own menu in the shared order: open in the plugin, copy, browser, ask the assistant", () => {
    const menu = rowMenu(SRC, row());
    expect(labels(menu)).toEqual(["Open in Tracker", "|", "Copy", "Open in browser", "|", "Ask Claude about this ticket"]);
    const copy = menu.find((e) => "value" in e && e.value === "copy");
    expect(copy?.type === "submenu" ? labels(copy.entries) : []).toEqual(["Number", "Title", "Status", "Stage", "Points", "Updated", "Link"]);
    // a row whose link wasn't the plugin's own has no browser entry
    const a = readAnswer(hostile, decl, LINKS);
    const second = pluginRows(catalogue().find((s) => s.id === SRC)!, typeof a === "string" ? [] : a.rows)[1]!;
    expect(labels(rowMenu(SRC, second))).not.toContain("Open in browser");
  });

  test("IDE-93 a click opens the ticket's tab in the plugin's workspace, inside the app", () => {
    openRow(row());
    const tabs = usePluginViews.getState().tabs[viewKeyOf("trk", "issues")];
    expect(tabs?.tabs.map((t) => [t.row, t.kicker, t.title, t.url])).toEqual([["T-1", "T-1", "Fix <b>login</b> now", "https://tracker.example/T-1"]]);
    expect(tabs?.shown).toBe("T-1");
  });
});

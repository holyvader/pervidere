import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { PANEL_SOURCES, type Panel, panelFormat, panelHints, parsePanel, pluginPanelSources, pushedWhere } from "@pervidere/schema/panels";
import { fakePanel, panelDraftRequest, panelFromAnswer, panelPrompt, readPanel } from "../src/panels.ts";
import { pluginSourcesOf, validateManifest } from "../src/plugins.ts";

/*
 * Plugin data sources (API v5) on the servers' side: the manifest's `contributes.sources`, the catalogue a
 * recipe may name, and what an assistant is told (contracts IDE-140 … IDE-142).
 */
const source = {
  id: "issues",
  title: "Tickets",
  says: "the tracker's tickets",
  view: "issues",
  row: { label: "title", kicker: "key", status: "status" },
  sort: { by: "updated", desc: true },
  fields: [
    { id: "key", label: "Number", type: "text" },
    { id: "title", label: "Title", type: "text" },
    { id: "status", label: "Status", type: "text", says: "the status's name" },
    { id: "stage", label: "Stage", type: "choice", choices: ["to do", "done"] },
    { id: "mine", label: "Mine", type: "boolean" },
    { id: "updated", label: "Updated", type: "time" },
  ],
};
const base = { id: "trk", name: "Tracker", version: "1.0.0", apiVersion: 5, main: "main.js" };
const view = { id: "issues", title: "Tracker", icon: "ticket", tabs: true };
const check = (s: object, more: object = {}) => validateManifest({ ...base, ...more, contributes: { views: [view], sources: [s] } }, "trk");
const errors = (s: object, more: object = {}) => check(s, more).errors.join(" | ");
const catalogue = () => [...PANEL_SOURCES, ...pluginPanelSources([{ id: "trk", manifest: check(source).manifest! }])];
const SRC = "plugin:trk/issues";

describe("plugin.json: contributes.sources", () => {
  test("a source with its fields, row and view is taken as declared", () => {
    const r = check(source);
    expect(r.errors).toEqual([]);
    expect(r.manifest!.contributes!.sources![0]!.fields.map((f) => f.id)).toEqual(["key", "title", "status", "stage", "mine", "updated"]);
  });

  test("IDE-140 a source names its fields, their types and the fields a row is drawn from; anything else is an error", () => {
    expect(errors({ ...source, fields: [] })).toContain("fields");
    expect(errors({ ...source, fields: [...source.fields, { id: "Bad Id", label: "x", type: "text" }] })).toContain("field id");
    expect(errors({ ...source, fields: [...source.fields, { id: "key", label: "x", type: "text" }] })).toContain("field id");
    expect(errors({ ...source, fields: [{ id: "title", label: "T", type: "html" }] })).toContain("type");
    expect(errors({ ...source, fields: [...source.fields, { id: "kind", label: "Kind", type: "choice" }] })).toContain("choices");
    expect(errors({ ...source, fields: [...source.fields, { id: "extra", label: "Extra", type: "text", choices: ["a"] }] })).toContain("choices");
    expect(errors({ ...source, row: { label: "nope" } })).toContain("row");
    expect(errors({ ...source, row: { label: "title", url: "key" } })).toContain("row");
    expect(errors({ ...source, sort: { by: "nope" } })).toContain("sort");
    expect(errors({ ...source, view: "other" })).toContain("view");
    expect(errors({ ...source, says: "" })).toContain("says");
    expect(errors(source, { main: undefined })).toContain("need main");
  });

  test("an older plugin's sources are left out with a warning, and it still loads", () => {
    const r = check(source, { apiVersion: 4 });
    expect(r.errors).toEqual([]);
    expect(r.warnings.join(" ")).toContain("apiVersion 5");
    expect(r.manifest!.contributes!.sources).toBeUndefined();
  });

  test("the built-in Jira and Linear plugins each offer their tickets, opening in their own view", () => {
    const list = pluginSourcesOf(join(import.meta.dir, "no-such-folder"), join(import.meta.dir, "../../../plugins"), 1);
    expect(list.map((s) => s.id)).toEqual(["plugin:jira/issues", "plugin:linear/issues"]);
    for (const s of list) {
      expect(s.row).toBe("plugin");
      expect(s.plugin!.view).toBe("issues");
      expect(s.fields.map((f) => f.id)).toEqual(expect.arrayContaining(["key", "title", "status", "mine", "open", "updated"]));
    }
  });
});

describe("a recipe that names a plugin's source", () => {
  const recipe = { version: 1, name: "tickets", title: "Tickets", blocks: [{ type: "list", source: SRC, where: { status: "In Review", mine: true }, group: "status" }] };

  test("IDE-140 it is a panel only where that plugin is installed, with the plugin's fields and no others", () => {
    expect(Array.isArray(parsePanel(recipe, catalogue()))).toBe(false);
    expect((parsePanel(recipe) as string[]).join(" ")).toContain('"source"');
    expect((parsePanel({ ...recipe, blocks: [{ type: "list", source: SRC, where: { token: "x" } }] }, catalogue()) as string[]).join(" ")).toContain("token");
    expect((parsePanel({ ...recipe, blocks: [{ type: "table", source: SRC, columns: ["key", "url"] }] }, catalogue()) as string[]).join(" ")).toContain('"columns"');
    expect((parsePanel({ ...recipe, blocks: [{ type: "list", source: SRC, where: { stage: "later" } }] }, catalogue()) as string[]).join(" ")).toContain("to do, done");
    expect(typeof readPanel(JSON.stringify(recipe), "tickets")).toBe("string");
    expect(typeof readPanel(JSON.stringify(recipe), "tickets", catalogue())).toBe("object");
  });

  test("IDE-141 only what must equal a value is the tracker's to search for; the rest is the app's to test", () => {
    expect(pushedWhere({ status: "In Review", mine: true, project: ["ACME", "MOB"], title: { contains: "x" }, stage: { not: "done" }, updated: { newer: "7d" } })).toEqual({ status: ["In Review"], mine: [true], project: ["ACME", "MOB"] });
    expect(pushedWhere(undefined)).toEqual({});
  });
});

describe("what an assistant is told", () => {
  test("IDE-142 the names a tracker has now are told as names: one line each, text fields of plugin sources only, capped", () => {
    const hints = panelHints(
      { [SRC]: { status: ["In Review", "QA", "QA", 'Say "hi"', "two\nlines", "x".repeat(61), 7], stage: ["later"], nope: ["x"] }, "git.requests": { title: ["a secret title"] }, "plugin:other/issues": { status: ["x"] } },
      catalogue().filter((s) => s.plugin),
    );
    expect(hints).toEqual({ [SRC]: { status: ["In Review", "QA"] } });
    const format = panelFormat(catalogue(), hints);
    expect(format).toContain(`- ${SRC}: the tracker's tickets (from the Tracker plugin).`);
    expect(format).toContain('status (text: the status\'s name; now it holds "In Review", "QA")');
    expect(format).not.toContain("a secret title");
    expect(panelFormat()).not.toContain("plugin:");
    expect(Object.keys(panelHints({ [SRC]: { status: Array.from({ length: 90 }, (_, i) => `S${i}`) } }, catalogue())[SRC]!.status!).length).toBe(40);
  });

  test("IDE-142 the prompt has the sources and names it was given and no row; the answer is checked against the same list", () => {
    const p = panelPrompt({ ask: "tickets in review", sources: catalogue(), hints: { [SRC]: { status: ["In Review"] } } });
    for (const has of ["tickets in review", SRC, '"In Review"', "git.requests"]) expect(p).toContain(has);
    expect(Object.keys({ ask: "", panel: undefined, again: undefined, sources: undefined, hints: undefined } satisfies Parameters<typeof panelPrompt>[0]).sort()).toEqual(["again", "ask", "hints", "panel", "sources"]);
    const answer = JSON.stringify({ title: "In review", blocks: [{ type: "list", source: SRC, where: { status: "In Review" } }] });
    expect(Array.isArray(panelFromAnswer(answer, undefined, catalogue()))).toBe(false);
    expect(Array.isArray(panelFromAnswer(answer))).toBe(true);
  });

  test("IDE-142 a draft tells of the plugin sources the app says are on, and of no other", async () => {
    process.env.PERVIDERE_FAKE_AGENT = "1";
    try {
      const ctx = { pluginSources: () => catalogue().filter((s) => s.plugin) };
      const ask = (body: object) => panelDraftRequest("POST", "application/json", { path: process.cwd(), ask: 'In review [[tickets]] status "In Review"', ...body }, ctx);
      const on = await ask({ sources: [SRC], hints: { [SRC]: { status: ["In Review"] } } });
      expect((on.body as { panel: Panel }).panel.blocks).toEqual([{ type: "list", source: SRC, title: "Tracker: Tickets", where: { status: "In Review" }, empty: "No tickets" }]);
      // the plugin is off: the assistant isn't told of it, so it makes the app's own panel
      const off = await ask({});
      expect(JSON.stringify((off.body as { panel: Panel }).panel)).not.toContain("plugin:");
      expect((await ask({ sources: "all" })).status).toBe(400);
      expect(JSON.stringify(fakePanel("x [[tickets]]", undefined, PANEL_SOURCES))).not.toContain("plugin:");
    } finally {
      delete process.env.PERVIDERE_FAKE_AGENT;
    }
  });
});

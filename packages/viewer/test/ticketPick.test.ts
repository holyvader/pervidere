import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import type { MenuEntry } from "@pervidere/design-system";
import type { PluginInfo, PluginManifest } from "@pervidere/schema/plugins";
import type { ViewRow, ViewState } from "../src/lib/pluginViews.ts";

/* lib/ticketPick.ts: what the ticket picker lists, its search through the plugins, and the menus. */
const store = new Map<string, string>();
const g = globalThis as Record<string, unknown>;
const saved = { localStorage: g.localStorage, fetch: g.fetch };
g.localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };

const { bridgeIo, forgetRuntime, peekDoc, v2Ctx } = await import("../src/lib/pluginBridge.ts");
const { consentHosts } = await import("../src/lib/pluginRules.ts");
await import("../src/lib/plugins.ts");
const { usePlugins } = await import("../src/lib/pluginsStore.ts");
const { usePluginViews } = await import("../src/lib/pluginViews.ts");
const { attachedBranches, closeTicketPick, excerpt, openTicketPick, pickSections, searchTickets, ticketRows, trackers, trackersFor, useTicketPick } = await import("../src/lib/ticketPick.ts");
const { attachEntries, fieldMenu, pickerMenu } = await import("../src/components/tickets/ticketMenus.tsx");

const JIRA = { key: "jira/issues", name: "Jira", running: true };
const LINEAR = { key: "linear/issues", name: "Linear", running: true };
const jiraRow = (key: string, title: string, status: string): ViewRow => ({ id: key, kicker: key, label: title, description: status, url: `https://acme.atlassian.net/browse/${key}`, actions: [] });
const linearRow = (key: string, title: string): ViewRow => ({ id: key, label: `${key} ${title}`, description: "ENG", url: `https://linear.app/acme/issue/${key}`, actions: [] });
const me = [{ id: "assignee", label: "Assignee", options: [], value: "me", default: "me" }];
const STATES: Record<string, ViewState> = {
  "jira/issues": { busy: false, filters: me, tickets: { url: "https://acme.atlassian.net/browse/", keys: ["ACME"] }, rows: [{ id: "p:ACME", label: "Acme", section: true, actions: [], children: [jiraRow("ACME-12", "Hide sold out seats", "In progress")] }] },
  "linear/issues": { busy: false, filters: me, tickets: { url: "https://linear.app/acme/issue/", keys: ["ENG"] }, rows: [{ id: "g:started", label: "In Progress · 1", actions: [], children: [linearRow("ENG-88", "Faster seat map")] }, { id: "more", label: "Showing the 50 most recently updated", actions: [] }] },
};
const input = (over: object = {}) => ({ trackers: [JIRA, LINEAR], states: STATES, tabs: {}, query: "", only: "all", ...over });
const brief = (s: ReturnType<typeof pickSections>) => s.map((x) => [x.title, ...x.rows.map((r) => `${r.issue.kicker} ${r.issue.title} (${r.sub})`), ...(x.message ? [`! ${x.message.title}`] : []), ...(x.busy ? ["…"] : [])]);

describe("what the picker lists", () => {
  test("tickets of both plugins, however their rows are written; headers and notes aren't tickets", () => {
    expect(brief(pickSections(input()))).toEqual([["Assigned to you", "ACME-12 Hide sold out seats (In progress · Jira)", "ENG-88 Faster seat map (In Progress · Linear)"]]);
    expect(ticketRows(LINEAR, STATES["linear/issues"]!.rows)[0]!.issue).toEqual({ plugin: "linear", view: "issues", row: "ENG-88", kicker: "ENG-88", title: "Faster seat map", url: "https://linear.app/acme/issue/ENG-88" });
  });
  test("one tracker; another filter isn't “Assigned to you”; opened tickets come after, once", () => {
    const tabs = { "jira/issues": { tabs: [{ row: "ACME-12", title: "Hide sold out seats", kicker: "ACME-12" }, { row: "ACME-81", title: "ACME-81 Seat colours" }], recent: [] } };
    const anyone = { ...STATES, "jira/issues": { ...STATES["jira/issues"]!, filters: [{ ...me[0]!, value: "anyone" }] } };
    expect(brief(pickSections(input({ only: "jira/issues", tabs, states: anyone })))).toEqual([
      ["In your lists", "ACME-12 Hide sold out seats (In progress · Jira)"],
      ["Looked at recently", "ACME-81 Seat colours (Jira)"],
    ]);
  });
  test("a tracker that isn't connected, is loading or stopped says so", () => {
    const states = { "jira/issues": { busy: false, rows: [], message: { title: "Connect Jira", action: "connect" } } };
    expect(brief(pickSections(input({ states })))).toEqual([["Jira", "! Connect Jira"], ["Linear", "…"]]);
    expect(brief(pickSections(input({ trackers: [{ ...JIRA, running: false, reason: "Plugins are turned off." }] })))).toEqual([["Jira", "! Jira isn't running"]]);
  });
  test("a search lists only what answers it: rows of another search never show", () => {
    const states = { ...STATES, "jira/issues": { ...STATES["jira/issues"]!, search: "seat" }, "linear/issues": { ...STATES["linear/issues"]!, search: "sea" } };
    expect(brief(pickSections(input({ states, query: " seat " })))).toEqual([["Jira", "ACME-12 Hide sold out seats (In progress · Jira)"], ["Linear", "…"]]);
  });
  test("a pasted link is asked only where it's from", () => {
    expect(trackersFor("https://linear.app/acme/issue/ENG-88/faster", [JIRA, LINEAR], STATES)).toEqual([LINEAR]);
    expect(trackersFor("https://elsewhere.test/1", [JIRA, LINEAR], STATES)).toEqual([JIRA, LINEAR]);
  });
  test("the branches a ticket is on, each once", () => {
    const i = { plugin: "jira", view: "issues", row: "ACME-12", kicker: "ACME-12", title: "x" };
    expect(attachedBranches([["hotfix", i], ["hotfix", i], ["seats", i]])).toEqual({ "jira/issues|ACME-12": ["hotfix", "seats"] });
  });
});

describe("the search through the plugins", () => {
  const manifest = (id: string): PluginManifest => ({ id, name: id === "jira" ? "Jira" : "Linear", version: "1.0.0", apiVersion: 4, main: "main.js", permissions: [], links: ["linear.app"], contributes: { views: [{ id: "issues", title: "Issues", icon: "issues", tabs: true, search: "Search" }] } }) as unknown as PluginManifest;
  const plugins = ["jira", "linear"].map((id) => ({ id, manifest: manifest(id), errors: [], warnings: [], hasCode: true, integrity: `i-${id}`, files: [] }) as unknown as PluginInfo);
  const sent: string[] = [];
  const opens: { row: string; n: number }[] = [];
  const io = { ...bridgeIo };
  const views = usePluginViews.getState();
  beforeEach(() => {
    sent.length = 0;
    bridgeIo.sendSearch = (id, _view, q) => void sent.push(`${id}:${q}`);
    bridgeIo.sendOpen = (_id, _view, row, n) => (opens.push({ row, n }), true);
    usePlugins.setState({ list: { plugins } as never, consents: Object.fromEntries(plugins.map((p) => [p.id, { on: true, integrity: p.integrity, permissions: [], hosts: consentHosts(p.manifest!) }])), runtime: { jira: { status: "running" }, linear: { status: "running" } } as never });
    usePluginViews.setState({ states: STATES, search: {} });
  });
  afterAll(() => {
    Object.assign(bridgeIo, io);
    usePluginViews.setState(views, true);
    usePlugins.setState({ list: undefined, consents: {}, runtime: {} });
    Object.assign(g, saved);
  });

  test("a flow's ticket event: a new row in your list, not another filter's rows nor a search's", async () => {
    const { startFlowSignals } = await import("../src/lib/flowSignals.ts");
    const { appSignals } = await import("../src/lib/flowEvents.ts");
    const { useExplorer } = await import("../src/store.ts");
    startFlowSignals();
    useExplorer.setState({ snapshot: { rootDir: "/t", nodes: {}, edges: [] } } as never);
    const told: { title: string }[] = [];
    const w = appSignals.watch!("/t", ["ticket"], (e) => told.push(e));
    // the text of the ticket doesn't come: the event does without it
    bridgeIo.sendOpen = (_id, _view, row, n) => (opens.push({ row, n }), false);
    const jira = STATES["jira/issues"]!;
    const put = (over: Partial<ViewState>) => usePluginViews.setState({ states: { ...STATES, "jira/issues": { ...jira, ...over } } });
    const more = [...jira.rows, jiraRow("ACME-99", "Refund twice", "To do")];
    put({ search: "refund", rows: [jiraRow("ACME-70", "Refund", "To do")] });
    put({ filters: [{ ...me[0]!, value: "anyone" }], rows: [jiraRow("ACME-71", "Theirs", "To do")] });
    put({ busy: true, rows: more });
    expect(opens).toEqual([]);
    put({ rows: more });
    expect(opens.map((o) => o.row)).toEqual(["ACME-99"]);
    await new Promise((r) => setTimeout(r, 0));
    expect(told.map((e) => e.title)).toEqual(["ACME-99 is yours: Refund twice"]);
    put({ rows: [...more] });
    expect(opens).toHaveLength(1);
    w.stop();
    appSignals.watch = undefined;
    useExplorer.setState({ snapshot: null } as never);
    opens.length = 0;
  });
  test("typed text goes to both, never into the views' own boxes; closing clears it", () => {
    expect(trackers().map((t) => t.name)).toEqual(["Jira", "Linear"]);
    openTicketPick({ onPick: () => {} });
    expect(sent).toEqual([]);
    searchTickets("seat", true);
    expect(sent).toEqual(["jira:seat", "linear:seat"]);
    expect(usePluginViews.getState().search).toEqual({});
    closeTicketPick();
    expect(sent.slice(2)).toEqual(["jira:", "linear:"]);
    expect(useTicketPick.getState().ask).toBeUndefined();
  });
  test("cleared before the answer: the clearing is sent too", () => {
    openTicketPick({ onPick: () => {} });
    searchTickets("seat", true);
    searchTickets("");
    expect(sent).toEqual(["jira:seat", "linear:seat", "jira:", "linear:"]);
    closeTicketPick();
    expect(sent).toHaveLength(4);
  });
  test("a view left on its own search lists all here, and gets its search back", () => {
    usePluginViews.setState({ states: { ...STATES, "jira/issues": { ...STATES["jira/issues"]!, search: "login" } }, search: { "jira/issues": "login " } });
    openTicketPick({ onPick: () => {} });
    expect(sent).toEqual(["jira:"]);
    closeTicketPick();
    expect(sent).toEqual(["jira:", "jira:login"]);
  });
  test("a ticket's text without a tab: the answer, or null when the plugin stops", async () => {
    const doc = { title: "Hide sold out seats", body: "x", crumbs: [], fields: [], sections: [], actions: [] };
    const read = peekDoc("jira/issues", "ACME-12");
    v2Ctx(plugins[0]!).views!.detail(opens.at(-1)!.n, doc);
    expect((await read)?.body).toBe("x");
    expect(usePluginViews.getState().docs["jira/issues|ACME-12"]).toBeUndefined();
    const lost = peekDoc("jira/issues", "ACME-13");
    forgetRuntime("jira");
    expect(await lost).toBeNull();
  });
});

describe("a ticket's text as plain words", () => {
  test("markup, pictures and code go; mentions and links keep their words", () => {
    expect(excerpt("## Steps\n\n1. Open **checkout** as [@Dana](mention:x)\n- [ ] see `seat_map` in [the docs](https://a.test)\n\n![shot](https://a.test/x.png)\n```ts\nlet a\n```\n*Soon* _now_ 2 * 3\\\nEnd")).toBe("Open checkout as @Dana see seat_map in the docs Soon now 2 * 3 End");
    expect(excerpt(undefined)).toBe("");
  });
  test("a long one is cut at a word", () => {
    const t = excerpt("People land on the home page, instead. ".repeat(20));
    expect(t.length).toBeLessThanOrEqual(261);
    expect(t).toMatch(/\w…$/);
  });
});

describe("menus", () => {
  const noop = () => {};
  const labels = (es: MenuEntry[]) => es.map((e) => (e.type === "separator" ? "|" : (e as { label: string }).label));
  const issue = { plugin: "none", view: "issues", row: "ACME-12", kicker: "ACME-12", title: "Hide sold out seats" };
  test("the picker's rows and empty area, the field, any branch", () => {
    expect(labels(pickerMenu({ issue, attach: noop, label: "Attach ACME-12", query: "seat", clear: noop, cancel: noop }))).toEqual(["Attach ACME-12", "Clear the search", "|", "Copy ACME-12", "|", "Cancel"]);
    expect(labels(pickerMenu({ label: "Attach", query: "", clear: noop, cancel: noop }))).toEqual(["Cancel"]);
    expect(labels(fieldMenu(issue, { pick: noop, remove: noop }))).toEqual(["Change ticket…", "|", "Copy ACME-12", "|", "Remove the ticket"]);
    expect(labels(fieldMenu(undefined, { pick: noop, remove: noop }))).toEqual(["Attach a ticket…"]);
    expect(labels(attachEntries(undefined, { attach: noop, detach: noop }))).toEqual(["Attach a ticket…"]);
  });
});

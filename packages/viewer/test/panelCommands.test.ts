import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { MenuEntry } from "@pervidere/design-system";
import { PANEL_COMMANDS, PANEL_COMMANDS_HELD, PANEL_COMMANDS_WHY, PANEL_LIMITS, type PanelEntry, panelCommandRefusal, panelFormat, parsePanel, READY_PANELS, readyPanel } from "@pervidere/schema/panels";
import { buttonMenu, newPanelMenu, panelMenu } from "../src/components/panels/panelMenus.tsx";
import { NEEDS_TICKETS, readyMenu } from "../src/components/panels/ReadyPanels.tsx";
import type { Command } from "../src/lib/commands.ts";
import { liveButton, TRUST_FIRST } from "../src/lib/panelCommands.ts";
import { forgetPanel, isShown, markOf, markSeen, setShown, toTell } from "../src/lib/panelPlaces.ts";
import { isPanelView, panelClip, readyUsable, shownPanels, usePanels } from "../src/lib/panels.ts";
import { allViews } from "../src/lib/viewContainers.ts";

// what the app remembers per computer (lib/settings.ts) needs a store to write to
const kept = new Map<string, string>();
(globalThis as { localStorage?: unknown }).localStorage ??= { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) };
const source = readFileSync(join(import.meta.dir, "../src/lib/commands.ts"), "utf8");
/** Every command id the palette's source writes out, and the ones it builds from a name (`script.${name}`). */
const literal = [...new Set(source.split('id: "').slice(1).map((s) => s.slice(0, s.indexOf('"'))))];
const built = [...new Set(source.split("id: `").slice(1).map((s) => s.slice(0, s.indexOf("${"))))].sort();
const labels = (es: MenuEntry[]) => es.map((e) => (e.type === "separator" ? "|" : String(e.label)));
const inner = (es: MenuEntry[], value: string) => {
  const e = es.find((x) => "value" in x && x.value === value);
  return e?.type === "submenu" ? labels(e.entries) : [];
};
const recipe = (items: unknown, more: object = {}) => parsePanel({ name: "p", title: "P", blocks: [{ type: "buttons", items, ...more }] });
const palette = (...ids: string[]): Command[] => ids.map((id) => ({ id, label: `Palette: ${id}`, keys: "⌘K", run: () => ran.push(id) }));
/** Commands whose name in the palette depends on the moment (Show / Hide, the assistant, the provider): the list has one of them. */
const SAYS_MORE: string[] = [];
let ran: string[] = [];
let n = 0;
/** A project folder of its own per test: what is remembered is kept per folder. */
const fresh = () => `/p${++n}`;
const shared = (name: string, digest = "d1"): PanelEntry => ({ name, scope: "project", digest, panel: { version: 1, name, title: name, blocks: [{ type: "list", source: "git.requests" }] } });

// the other files' tests start with no panels
afterAll(() => usePanels.setState({ root: undefined, list: undefined, dialog: undefined }));
beforeEach(() => {
  ran = [];
  usePanels.setState({ root: "/p", list: [], dialog: undefined });
});

describe("buttons for the app's commands in a panel", () => {
  test("IDE-192 every command of the palette is either one a button can run or one held back with a reason", () => {
    expect(literal.length).toBeGreaterThan(80);
    const allowed = new Set(PANEL_COMMANDS.map((c) => c.id));
    const neither = literal.filter((id) => !allowed.has(id) && !Object.hasOwn(PANEL_COMMANDS_HELD, id));
    expect(neither).toEqual([]);
    expect(PANEL_COMMANDS.filter((c) => Object.hasOwn(PANEL_COMMANDS_HELD, c.id))).toEqual([]);
    // a list names what exists: no id the palette doesn't have
    expect([...allowed, ...Object.keys(PANEL_COMMANDS_HELD)].filter((id) => !literal.includes(id) && !built.some((b) => id.startsWith(b)))).toEqual([]);
    for (const why of Object.values(PANEL_COMMANDS_HELD)) expect(PANEL_COMMANDS_WHY[why]).toBeTruthy();
    // commands made from a name (a script, a theme, a project) are a known few; none of them is a button unless listed
    expect(built).toEqual(["flows.run:", "project.switch.", "script.", "theme.", "view."]);
  });

  test("IDE-192 a button says what the palette says: its name there, or the list's when the command isn't offered now", () => {
    expect(PANEL_COMMANDS.filter((c) => literal.includes(c.id) && !source.includes(JSON.stringify(c.label)) && !SAYS_MORE.includes(c.id)).map((c) => `${c.id}: ${c.label}`)).toEqual([]);
    const b = liveButton("side.changes", palette("side.changes"), true)!;
    expect([b.label, b.keys, b.blocked]).toEqual(["Palette: side.changes", "⌘K", undefined]);
    const off = liveButton("tests.runFailed", [], true)!;
    expect(off.label).toBe("Tests: Run failed");
    expect(off.blocked).toBe("Tests: Run failed needs a failed test");
    expect(liveButton("git.commitPush", palette("git.commitPush"), true)).toBeUndefined();
  });

  test("IDE-192 a panel's file names a command and nothing else: no label, no arguments, no chain, at most a few", () => {
    expect(recipe(["side.changes", "tests.runAll"], { title: "Do next" })).toMatchObject({ blocks: [{ type: "buttons", title: "Do next", items: ["side.changes", "tests.runAll"] }] });
    for (const items of [[{ id: "side.changes", label: "Free pizza" }], [{ id: "side.changes", args: ["x"] }], [["side.changes", "tests.runAll"]], ["side.changes", "side.changes"], ["side.changes && rm -rf"], [], "side.changes", Array.from({ length: PANEL_LIMITS.buttons + 1 }, (_, i) => PANEL_COMMANDS[i]!.id)])
      expect(Array.isArray(recipe(items))).toBe(true);
    for (const more of [{ run: "side.changes" }, { label: "x" }, { onOpen: true }, { command: "ls" }]) expect(Array.isArray(recipe(["side.changes"], more))).toBe(true);
  });

  test("IDE-193 a command that commits, pushes, deletes, starts a program or an assistant is refused with why, and the assistant isn't told of it", () => {
    for (const [id, why] of Object.entries(PANEL_COMMANDS_HELD)) {
      const got = recipe([id]);
      expect(Array.isArray(got) && got[0]).toContain(PANEL_COMMANDS_WHY[why]);
      expect(liveButton(id, palette(id), true)).toBeUndefined();
      expect(panelFormat()).not.toContain(`- ${id}:`);
    }
    for (const id of ["git.commit", "git.commitPush", "git.pull", "git.switch", "terminal.new", "project.close", "mcp.manage"]) expect(Object.hasOwn(PANEL_COMMANDS_HELD, id)).toBe(true);
    expect(panelCommandRefusal("script.build")).toContain("runs a script");
    expect(panelCommandRefusal("made.up")).toContain("isn't a command a button can run");
    expect(panelCommandRefusal("side.changes")).toBeUndefined();
  });

  test("IDE-194 a button that runs something in your project does nothing until you trust the project, and says so", () => {
    const runs = PANEL_COMMANDS.filter((c) => c.group === "run").map((c) => c.id);
    expect(runs).toContain("tests.runAll");
    for (const id of runs) {
      const b = liveButton(id, palette(id), false)!;
      expect([b.blocked, b.untrusted]).toEqual([TRUST_FIRST, true]);
      b.run();
    }
    expect(ran).toEqual([]);
    // one that only looks or moves works in Restricted mode too
    expect(liveButton("side.changes", palette("side.changes"), false)!.blocked).toBeUndefined();
    expect(liveButton("tests.runAll", palette("tests.runAll"), true)!.blocked).toBeUndefined();
  });

  test("a button's menu: run │ trust (when it waits for that), palette │ copy │ change", () => {
    const ok = liveButton("side.changes", palette("side.changes"), true)!;
    expect(labels(buttonMenu("project/p", ok))).toEqual(["Run", "|", "Show the command palette", "|", "Copy", "|", "Change with an assistant…"]);
    expect(inner(buttonMenu("project/p", ok), "copy")).toEqual(["Name", "Shortcut"]);
    const waits = liveButton("tests.runAll", palette("tests.runAll"), false)!;
    const menu = buttonMenu("project/p", waits);
    expect(labels(menu)).toEqual(["Run", "|", "Trust the project…", "Show the command palette", "|", "Copy", "|", "Change with an assistant…"]);
    expect(menu[0]).toMatchObject({ disabled: true });
    expect(inner(menu, "copy")).toEqual(["Name", "Shortcut", "Why it can't run"]);
  });
});

describe("a project's shared panels", () => {
  test("IDE-195 a panel that came with the project is listed, and gets its place in the side bar only when you show it; yours has it at once", () => {
    const root = fresh();
    const list: PanelEntry[] = [shared("team"), { ...shared("mine"), scope: "user" }];
    usePanels.setState({ root, list });
    expect(shownPanels(list, root).map((e) => e.key)).toEqual(["user/mine"]);
    expect(allViews().filter((v) => isPanelView(v.id)).map((v) => v.id)).toEqual(["panel:user/mine"]);
    setShown(root, ["team"], true);
    expect(isShown(root, list[0]!)).toBe(true);
    expect(allViews().filter((v) => isPanelView(v.id)).map((v) => v.id).sort()).toEqual(["panel:project/team", "panel:user/mine"]);
    // another project's folder knows nothing of it
    expect(isShown(fresh(), list[0]!)).toBe(false);
    setShown(root, ["team"], false);
    expect(isShown(root, list[0]!)).toBe(false);
  });

  test("IDE-195 the project's panels are told of once, and one is marked new, then changed when its file changes, until you look", () => {
    const root = fresh();
    const list = [shared("team"), shared("other")];
    expect(toTell(root, list).map((e) => e.name)).toEqual(["team", "other"]);
    expect(toTell(root, list)).toEqual([]);
    expect(markOf(root, list[0]!)).toBe("new");
    markSeen(root, [list[0]!]);
    expect(markOf(root, list[0]!)).toBeUndefined();
    expect(markOf(root, shared("team", "d2"))).toBe("changed");
    expect(markOf(root, list[1]!)).toBe("new");
    expect(markOf(root, { ...shared("x"), scope: "user" })).toBeUndefined();
    forgetPanel(root, "team");
    expect(markOf(root, list[0]!)).toBe("new");
    // nothing to tell where every panel is shown already
    const quiet = fresh();
    setShown(quiet, ["team"], true);
    expect(toTell(quiet, [shared("team")])).toEqual([]);
  });

  test("the panel's menu shares yours and keeps or takes back the project's; what is copied is the recipe and nothing else", () => {
    const root = fresh();
    usePanels.setState({ root, list: [shared("team"), { ...shared("mine"), scope: "user" }] });
    expect(labels(panelMenu("user/mine"))).toContain("Share with the project");
    expect(labels(panelMenu("project/team"))).toEqual(expect.arrayContaining(["Keep a copy for me", "Stop sharing (keep for me only)", "Show its file"]));
    expect(labels(panelMenu("project/team"))).not.toContain("Hide from the side bar");
    setShown(root, ["team"], true);
    expect(labels(panelMenu("project/team"))).toContain("Hide from the side bar");
    expect(labels(panelMenu("user/mine"))).not.toContain("Keep a copy for me");
    expect(inner(panelMenu("project/team"), "copy")).toEqual(["Title", "File path", "Panel, to paste elsewhere"]);
    expect(labels(newPanelMenu())).toEqual(["New panel…", "Paste panel"]);
    const clip = JSON.parse(panelClip("project/team")!);
    expect(parsePanel(clip)).toMatchObject({ name: "team" });
    expect(Object.keys(clip).sort()).toEqual(["blocks", "name", "title", "version"]);
  });
});

describe("ready-made panels", () => {
  test("IDE-196 each ready-made panel is a recipe that passes the check an assistant's answer passes", () => {
    expect(READY_PANELS.map((r) => r.title)).toEqual(["My day", "Review queue", "Before I push", "My tickets", "Branches to tidy", "Quick switches"]);
    for (const r of READY_PANELS.filter((r) => !r.tickets)) {
      const p = readyPanel(r.id, r.id);
      expect(Array.isArray(p) ? p : []).toEqual([]);
      expect(p).toMatchObject({ name: r.id, title: r.title });
    }
    expect(readyPanel("nope", "x")).toEqual(['The app has no ready-made panel "nope"']);
  });

  test("IDE-196 the one that lists tickets needs a tracker that is on: off it is dimmed and says why, on it lists that tracker's tickets", () => {
    const tickets = READY_PANELS.find((r) => r.tickets)!;
    expect(readyPanel(tickets.id, "t")).toEqual(["My tickets lists tickets: turn on Jira or Linear in Settings › Plugins first"]);
    expect(readyUsable(tickets)).toBe(false);
    expect(readyMenu(tickets)[0]).toMatchObject({ label: "Add to this project", disabled: true });
    expect(NEEDS_TICKETS).toContain("Jira or Linear");
    const field = (id: string, type: string) => ({ id, label: id, type });
    const jira = { id: "plugin:jira/issues", title: "Tickets", says: "Jira tickets", plugin: { id: "jira", name: "Jira" }, fields: [field("title", "text"), field("status", "text"), field("mine", "boolean"), field("open", "boolean")] };
    const got = readyPanel(tickets.id, "t", [jira as never]);
    expect(got).toMatchObject({ blocks: [{ type: "list", source: "plugin:jira/issues", where: { mine: true, open: true }, group: "status" }] });
  });

  test("a card's menu: add here, add for me │ copy", () => {
    const day = READY_PANELS[0]!;
    expect(labels(readyMenu(day))).toEqual(["Add to this project", "Add for me", "|", "Copy"]);
    expect(inner(readyMenu(day), "copy")).toEqual(["Title", "What it shows"]);
    expect(readyMenu(day)[0]).toMatchObject({ disabled: false });
  });
});

test("IDE-197 a pasted panel goes to the server's check under a free name and is saved for you; what isn't a panel is refused before that", async () => {
  const { pastePanel } = await import("../src/lib/panels.ts");
  const root = fresh();
  usePanels.setState({ root, list: [{ ...shared("my-day"), scope: "user" }] });
  const sent: { url: string; body: Record<string, unknown> }[] = [];
  const was = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: { body?: string }) => {
    sent.push({ url: String(url), body: init?.body ? JSON.parse(init.body) : {} });
    return new Response(JSON.stringify(String(url).includes("save") ? { error: 'The panel has a key it doesn\'t know: "script"' } : { panels: [] }), { status: String(url).includes("save") ? 400 : 200, headers: { "content-type": "application/json" } });
  }) as never;
  try {
    expect(await pastePanel("hello there")).toContain("isn't a panel");
    expect(await pastePanel("[1, 2]")).toContain("isn't a panel");
    expect(sent).toEqual([]);
    // the server's answer is what the user is told; the name in the text is never used as it is
    const wrong = await pastePanel(JSON.stringify({ name: "../../evil", title: "My day", script: "x", blocks: [] }));
    expect(wrong).toContain('"script"');
    const save = sent.find((s) => s.url.includes("save"))!;
    expect(save.body).toMatchObject({ path: root, scope: "user", create: true, panel: { name: "my-day-2", title: "My day", script: "x" } });
  } finally {
    globalThis.fetch = was;
  }
});

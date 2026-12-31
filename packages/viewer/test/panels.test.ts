import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import type { MenuEntry } from "@pervidere/design-system";
import type { Panel, PanelEntry } from "@pervidere/schema/panels";
import { blockMenu, browserEntry, newPanelMenu, panelMenu, rowMenu, rowTitle, withNewPanel } from "../src/components/panels/panelMenus.tsx";
import { branchRows, cellText, changeRows, columnsOf, requestRows, scriptRows, testRows, type LiveRow } from "../src/lib/panelRows.ts";
import { railSpaceMenu } from "../src/components/containers/railIcons.tsx";
import { addReady, BAR_PANELS, isPanelView, keyOfView, openPanelDialog, panelViewId, usablePanels, usePanels } from "../src/lib/panels.ts";
import { setShown } from "../src/lib/panelPlaces.ts";
import { allViews, moveViewTo, placeOfView, resetAllLocations } from "../src/lib/viewContainers.ts";

// what the app remembers per computer (lib/settings.ts) needs a store to write to
const kept = new Map<string, string>();
(globalThis as { localStorage?: unknown }).localStorage ??= { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) };
const labels = (es: MenuEntry[]) => es.map((e) => (e.type === "separator" ? "|" : String(e.label)));
const inner = (es: MenuEntry[], value: string) => {
  const e = es.find((x) => "value" in x && x.value === value);
  return e?.type === "submenu" ? labels(e.entries) : [];
};
const panel = (name: string, title = name): Panel => ({ version: 1, name, title, blocks: [{ type: "list", source: "git.requests" }] });
const entries = (...es: PanelEntry[]) => usePanels.setState({ root: "/p", list: es });

const request = { number: 15, title: "Fix the typo", author: "Eve", headBranch: "fix/typo", baseBranch: "main", state: "open", sha: "abc", url: "https://github.com/acme/demo/pull/15", reviewers: ["bob"], ci: "passed", updatedAt: "2026-01-11T09:00:00Z" };
const rows = {
  request: requestRows({ requests: [request, { ...request, number: 16, author: "bob", reviewers: ["EVE"], url: "javascript:alert(1)" }] as never, me: "eve" }),
  branch: branchRows({ local: [{ ref: "refs/heads/main", name: "main", current: true, author: "eve", subject: "init", date: "2026-01-01T00:00:00Z" }], remote: [], me: "Eve" } as never),
  file: changeRows([{ path: "src/a.ts", status: "modified", additions: 3, deletions: 1 }, { path: "old.ts", status: "deleted" }] as never),
  test: testRows({ "a.test.ts::adds": { id: "a.test.ts::adds", file: "a.test.ts", titles: ["math", "adds"], status: "failed", durationMs: 12 } } as never),
  script: scriptRows({ build: "vite build" }, {}),
};

// the other files' tests start with no panels
afterAll(() => usePanels.setState({ root: undefined, list: undefined, dialog: undefined }));
beforeEach(() => usePanels.setState({ root: "/p", list: [], dialog: undefined }));

describe("rows from the app's data", () => {
  test("IDE-92 a merge request row has the list's fields, and says whether it is mine or mine to review whatever the letters' case", () => {
    const [mine, review] = rows.request as [LiveRow, LiveRow];
    expect([mine.values.mine, mine.values.review, review.values.mine, review.values.review]).toEqual([true, false, false, true]);
    expect([mine.kind, mine.values.number, mine.values.branch, mine.values.target]).toEqual(["request", 15, "fix/typo", "main"]);
    expect(rowTitle(mine)).toContain("Fix the typo");
  });

  test("IDE-91 a row's link is the source's own web address, and nothing else is a link", () => {
    expect(rows.request[0]!.url).toBe("https://github.com/acme/demo/pull/15");
    expect(rows.request[1]!.url).toBeUndefined();
    for (const r of [...rows.branch, ...rows.file, ...rows.test, ...rows.script]) expect(r.url).toBeUndefined();
    expect(browserEntry(rows.file[0]!)).toEqual([]);
  });

  test("each kind of row carries what it opens", () => {
    expect(rows.branch[0]!.branch?.name).toBe("main");
    expect(rows.branch[0]!.values.mine).toBe(true);
    expect(rows.file.map((r) => [r.file?.path, r.values.status])).toEqual([["src/a.ts", "modified"], ["old.ts", "deleted"]]);
    expect([rows.test[0]!.test?.file, rows.test[0]!.values.status]).toEqual(["a.test.ts", "failed"]);
    expect([rows.script[0]!.script?.name, rows.script[0]!.values.state]).toEqual(["build", "idle"]);
  });

  test("a table's columns are the catalogue's fields; what it doesn't have is left out", () => {
    const cols = columnsOf("git.changes", ["path", "nope", "additions"]);
    expect(cols.map((c) => c.label)).toEqual(["File", "Added lines"]);
    expect(cellText(cols[1]!, 3)).toBe("3");
    expect(cellText(cols[1]!, undefined)).toBe("");
  });
});

describe("menus", () => {
  test("IDE-93 a row has the menu of what it is, in the shared order", () => {
    const mr = labels(rowMenu("git.requests", rows.request[0]!));
    expect(mr[0]).toBe("Open in Compare");
    expect(mr).toContain("Open in browser");
    expect(mr.at(-1)).toBe("Ask Claude to review");
    expect(labels(rowMenu("git.branches", rows.branch[0]!))).toEqual(["Show its history", "|", "Copy", "|", "Ask Claude about this branch"]);
    const file = labels(rowMenu("git.changes", rows.file[0]!));
    expect(file.slice(0, 3)).toEqual(["Show changes", "Open file", "|"]);
    expect(file.at(-1)).toBe("Ask Claude about this file");
    expect(labels(rowMenu("git.changes", rows.file[1]!))).toEqual(["Show changes", "|", "Copy"]);
    expect(labels(rowMenu("tests.results", rows.test[0]!))).toEqual(["Open the test", "Show in Tests", "|", "Copy", "|", "Ask Claude about this file"]);
    expect(labels(rowMenu("scripts", rows.script[0]!))).toEqual(["Show its output", "|", "Copy"]);
    expect(inner(rowMenu("scripts", rows.script[0]!), "copy")).toEqual(["Script", "Command", "State"]);
  });

  test("IDE-93 nothing in a row's menu opens another editor", () => {
    for (const [source, r] of [["git.requests", rows.request[0]!], ["git.branches", rows.branch[0]!], ["git.changes", rows.file[0]!], ["tests.results", rows.test[0]!], ["scripts", rows.script[0]!]] as const)
      expect(JSON.stringify(labels(rowMenu(source, r)))).not.toMatch(/editor|VS Code|Finder only/i);
  });

  test("the panel's own menu: show, refresh, new │ rename, duplicate, move │ copy, file │ change │ delete last", () => {
    entries({ name: "my-day", scope: "project", panel: panel("my-day", "My day") }, { name: "mine", scope: "user", panel: panel("mine") }, { name: "evil", scope: "project", invalid: 'The panel has a key it doesn\'t know: "script"' });
    expect(labels(panelMenu("project/my-day", { show: () => {} }))).toEqual(["Show panel", "Refresh", "New panel…", "|", "Rename…", "Duplicate", "|", "Keep a copy for me", "Stop sharing (keep for me only)", "|", "Copy", "Show its file", "|", "Change with an assistant…", "|", "Delete…"]);
    expect(labels(panelMenu("project/my-day"))[0]).toBe("Refresh");
    expect(inner(panelMenu("project/my-day"), "copy")).toEqual(["Title", "File path", "Panel, to paste elsewhere"]);
    // a user's panel is outside the project: no file to show in Code
    expect(labels(panelMenu("user/mine"))).not.toContain("Show its file");
    // one that can't be used is never drawn, changed or renamed: it can be read and deleted
    expect(labels(panelMenu("project/evil", { show: () => {} }))).toEqual(["New panel…", "|", "Copy", "Show its file", "|", "Delete…"]);
    expect(labels(panelMenu("project/gone"))).toEqual(["New panel…", "Paste panel"]);
    expect(labels(newPanelMenu())).toEqual(["New panel…", "Paste panel"]);
  });

  test("a block's menu: refresh, what it reads, change", () => {
    entries({ name: "my-day", scope: "project", panel: panel("my-day") });
    expect(labels(blockMenu("project/my-day", "git.requests"))).toEqual(["Refresh", "|", "Copy what it reads (Merge requests)", "|", "Change with an assistant…"]);
    expect(labels(blockMenu("project/my-day", undefined))).toEqual(["Refresh", "|", "Change with an assistant…"]);
  });
});

describe("IDE-209 New panel… from the rails", () => {
  const pick = (es: MenuEntry[], value: string) => {
    const e = es.find((x) => "value" in x && x.value === value);
    if (e?.type === "item") e.onSelect();
  };
  const dialog = async () => (await new Promise((r) => setTimeout(r, 50)), usePanels.getState().dialog);
  const icon: MenuEntry[] = [{ type: "item", value: "show", label: "Show Details", onSelect: () => {} }, { type: "separator" }, { type: "item", value: "hide-rail", label: "Hide the icon rail", onSelect: () => {} }];

  test("IDE-209 an icon's menu has it after what the icon shows, for that icon's place", async () => {
    const es = withNewPanel(icon, "right-low");
    expect(labels(es)).toEqual(["Show Details", "|", "New panel…", "|", "Hide the icon rail"]);
    pick(es, "new");
    expect(await dialog()).toEqual({ mode: "new", at: "right-low" });
  });
  test("IDE-209 beside the icons: New panel… and Paste panel first, then the rail's own", async () => {
    const o = { low: false, project: true, open: true, moved: false, held: false };
    const left = railSpaceMenu({ ...o, side: "left" });
    expect(labels(left)).toEqual(["New panel…", "Paste panel", "|", "Reset all view locations", "|", "Hide the side panel"]);
    pick(left, "new");
    expect(await dialog()).toEqual({ mode: "new", at: "left" });
    expect(labels(railSpaceMenu({ ...o, side: "right", open: false }))).toEqual(["New panel…", "Paste panel", "|", "Reset all view locations", "Hide the icon rail", "|", "Show the sidebar"]);
    pick(railSpaceMenu({ ...o, side: "right", low: true }), "new");
    expect(await dialog()).toEqual({ mode: "new", at: "right-low" });
  });
  test("IDE-209 with no project open it is there, off, and says why", () => {
    usePanels.setState({ root: undefined, list: undefined });
    expect(withNewPanel(icon, "left").find((e) => "value" in e && e.value === "new")).toMatchObject({ disabled: true, note: "Open a project first" });
    expect(labels(railSpaceMenu({ side: "left", low: false, project: false, open: true, moved: false, held: false }))).toEqual(["New panel…", "Paste panel", "|", "Reset all view locations"]);
  });
  test("IDE-209 the panel made lands in the place that was clicked, also when one of its name lived elsewhere", async () => {
    const saved: PanelEntry[] = [];
    const gone = () => ((saved.length = 0), usePanels.setState({ list: [] }));
    const real = globalThis.fetch;
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (String(url).endsWith("/save")) {
        const b = JSON.parse(String(init!.body)) as { scope: "project"; panel: Panel };
        saved.push({ name: b.panel.name, scope: b.scope, panel: b.panel });
        return Response.json({});
      }
      return Response.json({ panels: saved });
    }) as never;
    try {
      openPanelDialog({ mode: "new", at: "right-low" });
      expect(await addReady("branches-to-tidy", "project")).toBeUndefined();
      const id = panelViewId(`project/${saved[0]!.name}`);
      expect(placeOfView(id)).toBe("right-low");
      expect(usePanels.getState().dialog).toBeUndefined();
      // deleted, then made again from the left rail
      gone();
      openPanelDialog({ mode: "new", at: "left" });
      expect(await addReady("branches-to-tidy", "project")).toBeUndefined();
      expect(placeOfView(id)).toBe("left");
      // from Agents & flows: no place asked for, so it stays where it lives
      moveViewTo(id, "left-low");
      gone();
      openPanelDialog({ mode: "new" });
      expect(await addReady("branches-to-tidy", "project")).toBeUndefined();
      expect(placeOfView(id)).toBe("left-low");
    } finally {
      globalThis.fetch = real;
      resetAllLocations();
    }
  });
});

describe("panels as views", () => {
  test("IDE-90 a usable panel is a side view that starts on the left and can move; an unusable one is none", () => {
    entries({ name: "my-day", scope: "project", panel: panel("my-day", "My day") }, { name: "evil", scope: "project", invalid: "no" });
    setShown("/p", ["my-day", "evil"], true);
    const views = allViews().filter((v) => isPanelView(v.id));
    expect(views).toEqual([{ id: "panel:project/my-day", title: "My day", home: "left", movable: true }] as never);
    expect(keyOfView(panelViewId("user/mine"))).toBe("user/mine");
    expect(isPanelView("git")).toBe(false);
  });

  test("the side bar takes the first few; the rest stay listed in Agents & flows", () => {
    const many = Array.from({ length: BAR_PANELS + 3 }, (_, i): PanelEntry => ({ name: `p${i}`, scope: "project", panel: panel(`p${i}`) }));
    entries(...many);
    setShown("/p", many.map((e) => e.name), true);
    expect(allViews().filter((v) => isPanelView(v.id)).length).toBe(BAR_PANELS);
    expect(usablePanels(many).length).toBe(BAR_PANELS + 3);
  });
});

test("LOOK-R30 a table stacks its rows when its columns are wider than its panel, and goes back when there is room", async () => {
  const { tableStacks } = await import("../src/lib/panelRows.ts");
  const columns = { stacked: false, need: 0 };
  expect(tableStacks(columns, { width: 400, content: 400 })).toBe(columns);
  const stacked = tableStacks(columns, { width: 330, content: 412 });
  expect(stacked).toEqual({ stacked: true, need: 412 });
  // stacked rows always fit, so the width the columns needed is what decides
  expect(tableStacks(stacked, { width: 380, content: 380 })).toBe(stacked);
  expect(tableStacks(stacked, { width: 412, content: 412 })).toEqual({ stacked: false, need: 0 });
});

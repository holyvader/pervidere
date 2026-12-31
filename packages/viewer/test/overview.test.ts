import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { MenuEntry } from "@pervidere/design-system";
import type { GitStatusFile, WorktreeList } from "@pervidere/schema";
import { RECOVERY } from "../src/components/errors/recovery.ts";
import { useOverviewDialogs } from "../src/components/overview/OverviewDialogs.tsx";
import { fileMenu, mapMenu, projectMenu, ticketChatMenu, ticketMenu } from "../src/components/overview/overviewMenus.tsx";
import { sendTo, threadHooks, useAgent } from "../src/lib/agent.ts";
import { arrangeAgain, chatDetail, chatFor, filterUnits, foldTicket, GAP, lastWords, layoutUnits, moveUnit, overviewTotals, overviewUnits, pickUnit, UNIT_W, unpick, useOverview } from "../src/lib/overview.ts";
import { againstOf, due, signature, sumCounts } from "../src/lib/overviewChanges.ts";
import { leaveOverview, overviewShown, showOverview, toggleOverview } from "../src/lib/overviewSpace.ts";
import { type PanelContext, panelModel } from "../src/lib/projectsPanel.ts";
import { useExplorer } from "../src/store.ts";

const issue = { plugin: "jira", view: "issues", row: "ACME-7", kicker: "ACME-7", title: "Countdown", url: "https://acme.atlassian.net/browse/ACME-7" };
const repo = (name: string, more: WorktreeList["repos"][number]["worktrees"] = []): WorktreeList["repos"][number] => ({
  key: `/w/${name}/.git`,
  top: `/w/${name}`,
  defaultBranch: "main",
  worktrees: [{ tree: `/w/${name}`, dir: `/w/${name}`, kind: "main", branch: "main", head: "a1", changed: 0 }, { tree: `/t/${name}-7`, dir: `/t/${name}-7`, kind: "worktree", branch: "ACME-7", head: "b2", changed: 2, issue }, ...more],
});
const LIST: WorktreeList = {
  repos: [repo("web", [{ tree: "/t/hotfix", dir: "/t/hotfix", kind: "worktree", branch: "hotfix", head: "c3" }, { tree: "/t/gone", dir: "/t/gone", kind: "worktree", branch: "old", head: "d4", missing: true }]), repo("api")],
  folders: [{ path: "/w/web", repo: "/w/web/.git" }, { path: "/w/api", repo: "/w/api/.git" }, { path: "/w/notes" }],
} as WorktreeList;
const ctx = (over: Partial<PanelContext> = {}): PanelContext => ({ onScreen: "/w/web", open: new Set(["/w/web"]), unsaved: () => 0, activity: () => undefined, label: () => undefined, ...over });
const units = (over?: Partial<PanelContext>) => overviewUnits(panelModel(LIST, ctx(over)));
const labels = (es: MenuEntry[]) => es.map((e) => (e.type === "separator" ? "|" : String(e.label)));
const run = (es: MenuEntry[], value: string) => {
  const e = es.find((x) => x.type === "item" && x.value === value);
  if (e?.type !== "item") throw new Error(`no ${value}`);
  void e.onSelect?.();
};
const start = useOverview.getState();
beforeEach(() => useOverview.setState({ ...start, moved: {}, folded: {}, only: {}, picked: undefined, file: undefined, tab: "changes" }));
afterEach(() => useOverviewDialogs.setState({ commit: undefined, remove: undefined, revert: undefined }));

describe("the map", () => {
  test("IDE-212 a ticket is one frame round its projects; a checkout without a ticket is a card of its own, in no group; one gone from the disk isn't drawn", () => {
    const us = units();
    expect(us.filter((u) => u.ticket).map((u) => u.cards.map((c) => c.key).sort())).toEqual([["/t/api-7", "/t/web-7"]]);
    const alone = us.filter((u) => !u.ticket);
    expect(alone.every((u) => u.cards.length === 1 && u.key === u.cards[0]!.key)).toBe(true);
    expect(alone.map((u) => u.key).sort()).toEqual(["/t/hotfix", "/w/api", "/w/notes", "/w/web"]);
    expect(us[0]!.ticket?.issue.kicker).toBe("ACME-7");
  });
  test("IDE-212 the search and Show leave the cards that pass, inside their ticket", () => {
    const us = units({ activity: ({ dir }) => (dir === "/t/api-7" ? "needs-input" : dir === "/w/web" ? "working" : undefined) });
    expect(filterUnits(us, "", "needs").map((u) => [!!u.ticket, u.cards.map((c) => c.key)])).toEqual([[true, ["/t/api-7"]]]);
    expect(filterUnits(us, "", "working").map((u) => u.key)).toEqual(["/w/web"]);
    expect(filterUnits(us, "hotfix", "all").map((u) => u.key)).toEqual(["/t/hotfix"]);
    expect(filterUnits(us, "acme-7", "all")[0]!.cards).toHaveLength(2);
    expect(overviewTotals(us)).toEqual({ needs: 1, working: 1, running: 0 });
  });
  test("IDE-217 cards of any height never overlap, and one that grows changes no card's column", () => {
    const us = units();
    const heights = Object.fromEntries(us.map((u, i) => [u.key, 60 + i * 40]));
    const at = layoutUnits(us, {}, heights);
    for (const a of us) for (const b of us) if (a !== b && at[a.key]!.x === at[b.key]!.x && at[a.key]!.y < at[b.key]!.y) expect(at[a.key]!.y + heights[a.key]! + GAP).toBeLessThanOrEqual(at[b.key]!.y);
    expect(new Set(Object.values(at).map((p) => p.x % (UNIT_W + GAP)))).toEqual(new Set([0]));
    const taller = layoutUnits(us, {}, { ...heights, [us[0]!.key]: 900 });
    for (const u of us) expect(taller[u.key]!.x).toBe(at[u.key]!.x);
  });
  test("IDE-217 a moved card keeps its place until Arrange again", () => {
    moveUnit("/w/web", { x: 10.4, y: 20.6 });
    expect(useOverview.getState().moved).toEqual({ "/w/web": { x: 10, y: 21 } });
    arrangeAgain();
    expect(useOverview.getState().moved).toEqual({});
  });
  test("a click opens on Changes, and keeps the tab while the panel is open", () => {
    pickUnit("/w/web");
    expect(useOverview.getState()).toMatchObject({ picked: "/w/web", tab: "changes" });
    pickUnit("/w/web", "chat");
    pickUnit("/t/hotfix");
    expect(useOverview.getState()).toMatchObject({ picked: "/t/hotfix", tab: "chat" });
    unpick();
    pickUnit("/w/web");
    expect(useOverview.getState().tab).toBe("changes");
  });
});

describe("what changed", () => {
  const row = (dir: string) => units().flatMap((u) => u.cards).find((c) => c.key === dir)!.row;
  test("IDE-213 a worktree is held against the branch it came from, a main checkout against its last commit", () => {
    expect([againstOf(row("/t/web-7")), againstOf(row("/t/hotfix")), againstOf(row("/w/web"))]).toEqual(["base", "base", "head"]);
  });
  test("a folder is read when it wasn't, when its row changed, and sooner when it is looked at; one without git never", () => {
    const r = row("/t/web-7");
    const had = { at: 1_000, sig: signature(r) };
    expect(due(r, undefined, 1_000)).toBe(true);
    expect(due(r, had, 7_000)).toBe(false);
    expect(due(r, had, 7_000, true)).toBe(true);
    expect(due({ ...r, changed: 9 }, had, 1_001)).toBe(true);
    expect(due(row("/w/notes"), undefined, 1_000)).toBe(false);
  });
  test("a ticket's counts are its projects' together, none while none was read", () => {
    expect(sumCounts([undefined, undefined])).toBeUndefined();
    expect(sumCounts([{ files: 1, additions: 2, deletions: 0 }, undefined, { files: 3, additions: 1, deletions: 4 }])).toEqual({ files: 4, additions: 3, deletions: 4 });
  });
});

describe("the chats", () => {
  test("a card stands for the chat that asks, else one that works, else one that finished unseen, else the one shown there", () => {
    const t = (id: string, state: "idle" | "working" | "needs-input" | "done", seen = true) => ({ rec: { id }, state, seen });
    expect(chatFor([t("main", "working"), t("b", "needs-input")], "main")).toBe("b");
    expect(chatFor([t("main", "idle"), t("b", "working")], "main")).toBe("b");
    expect(chatFor([t("main", "idle"), t("b", "done", false)], "main")).toBe("b");
    expect(chatFor([t("main", "idle"), t("b", "done")], "b")).toBe("b");
    expect(chatFor([], "gone")).toBe("main");
  });
  test("the last words are one line, a tool's work isn't words", () => {
    expect(lastWords([{ kind: "user", text: "hi" }, { kind: "text", text: "First\nsecond" }] as never)).toBe("First");
    expect(lastWords([])).toBe("");
    expect(chatDetail([{ kind: "permission", state: "waiting", tool: "Bash", summary: "bun test" }] as never, "needs-input")).toBe("Bash: bun test");
  });
  test("IDE-214 a message to another project's chat goes there, not to the chat on screen", async () => {
    const before = { key: threadHooks.key, get: threadHooks.get, update: threadHooks.update, send: useAgent.getState().send };
    const calls: unknown[] = [];
    threadHooks.key = () => ({ root: "/w/web", thread: "main" });
    threadHooks.get = () => ({ items: [{ kind: "user", text: "x" }] }) as never;
    useAgent.setState({ send: async (text: string, over: unknown) => (calls.push([text, over]), { ok: true, stopped: false }) } as never);
    try {
      await sendTo({ root: "/t/api-7", thread: "main" }, "hello", { mode: "plan" });
      expect(calls).toEqual([["hello", { target: { root: "/t/api-7", thread: "main" }, files: [], refs: [], mode: "plan" }]]);
    } finally {
      threadHooks.key = before.key;
      threadHooks.get = before.get;
      threadHooks.update = before.update;
      useAgent.setState({ send: before.send });
    }
  });
});

describe("the menus", () => {
  const card = (dir: string, over?: Partial<PanelContext>) => units(over).flatMap((u) => u.cards).find((c) => c.key === dir)!;
  test("IDE-216 a worktree's card: navigate, its own, copy and show, ask, remove last", () => {
    const l = labels(projectMenu(card("/t/web-7")));
    expect(l.slice(0, 3)).toEqual(["Open project", "Show changes", "Show chat"]);
    for (const x of ["Ticket ACME-7", "Run a script…", "Commit…", "Copy", "Show in", "Ask Claude about this worktree"]) expect(l).toContain(x);
    expect(l.slice(-2)).toEqual(["Remove worktree…", "Remove worktree and branch…"]);
    expect(l.indexOf("Ask Claude about this worktree")).toBeGreaterThan(l.indexOf("Show in"));
  });
  test("IDE-216 a main checkout can't be removed, a folder without git has nothing to commit", () => {
    const main = labels(projectMenu(card("/w/web")));
    expect(main).toContain("New worktree…");
    expect(main.at(-1)).toBe("Remove from list");
    expect(main.some((x) => x.startsWith("Remove worktree"))).toBe(false);
    expect(labels(projectMenu(card("/w/notes")))).not.toContain("Commit…");
  });
  test("IDE-216 an assistant that asks is answered first, one that works can be stopped", () => {
    const l = labels(projectMenu(card("/t/web-7", { activity: ({ dir }) => (dir === "/t/web-7" ? "needs-input" : undefined) })));
    expect(l[0]).toMatch(/^Answer .+…$/);
    expect(l.some((x) => /^Stop /.test(x))).toBe(true);
  });
  test("IDE-216 a ticket's Commit and Remove only open their dialogs, with its projects", async () => {
    const u = units().find((x) => x.ticket)!;
    const m = ticketMenu(u, false);
    for (const x of ["Show changes of every project", "Show chats", "Open ticket ACME-7", "Commit in 2 projects…", "Collapse", "Copy", "Ask Claude about this ticket"]) expect(labels(m)).toContain(x);
    expect(labels(m).at(-1)).toBe("Remove its 2 worktrees…");
    expect(labels(ticketMenu(u, true))).toContain("Expand");
    run(m, "commit");
    run(m, "remove");
    await new Promise((r) => setTimeout(r, 50));
    expect(useOverviewDialogs.getState().commit?.cards).toHaveLength(2);
    expect(useOverviewDialogs.getState().remove?.cards).toHaveLength(2);
  });
  test("IDE-216 the empty map: new things, what it shows, and all tickets folded at once", () => {
    const u = units();
    const a = { newWorktree: () => {}, openFolder: () => {}, cloneRepo: () => {}, fit: () => {}, refresh: () => {} };
    expect(labels(mapMenu(u, a)).filter((x) => x !== "|")).toEqual(["New worktree…", "Open folder…", "Clone repository…", "Show", "Fit everything", "Arrange again", "Collapse all tickets", "Read again", "Ask Claude what's in progress"]);
    run(mapMenu(u, a), "fold-all");
    expect(labels(mapMenu(u, a))).toContain("Expand all tickets");
    foldTicket(u.find((x) => x.ticket)!.key, false);
    expect(useOverview.getState().folded).toEqual({});
  });
  test("IDE-216 a file is put back only when it is held against the last commit; a deleted one has nothing to open", () => {
    const f = (status: GitStatusFile["status"]): GitStatusFile => ({ path: "src/a.ts", status, additions: 1, deletions: 0 }) as GitStatusFile;
    const { row } = card("/w/web");
    const m = (s: GitStatusFile["status"], against: "head" | "base") => labels(fileMenu(row, f(s), against, () => {}));
    expect(m("modified", "head").at(-1)).toBe("Revert…");
    expect(m("untracked", "head").at(-1)).toBe("Delete file…");
    expect(m("modified", "base")).not.toContain("Revert…");
    expect(m("deleted", "base")).not.toContain("Open in Code");
  });
  test("IDE-215 a project in a ticket's list of chats can be the only one written to", () => {
    const c = card("/t/api-7");
    expect(labels(ticketChatMenu(c)).filter((x) => x !== "|")).toEqual(["Show chat", "Open project", "Write to this one only", "Copy path"]);
    run(ticketChatMenu(c), "write");
    // under the key its ticket has on the map
    expect(useOverview.getState().only).toEqual({ [units().find((u) => u.ticket)!.key]: ["/t/api-7"] });
  });
});

describe("the view", () => {
  const snapshot = { rootDir: "/p", nodes: {}, edges: [] } as never;
  test("its icon enters it over the main area and leaves it, back to the side view as it was; without a project it doesn't open", () => {
    useExplorer.setState({ snapshot, pluginSpace: null, treeView: "project", treeOpen: true });
    toggleOverview();
    expect(overviewShown()).toBe(true);
    toggleOverview();
    expect(useExplorer.getState()).toMatchObject({ treeView: "project", treeOpen: true, pluginSpace: null });
    useExplorer.setState({ snapshot: undefined });
    showOverview();
    expect(overviewShown()).toBe(false);
    leaveOverview();
  });
  test("Reset the Overview clears its own keys only", () => {
    const r = RECOVERY.overview.reset!;
    expect([r.keys("pervidere.overview.moved"), r.keys("pervidere.overview.folded"), r.keys("pervidere.projects.x")]).toEqual([true, true, false]);
  });
});

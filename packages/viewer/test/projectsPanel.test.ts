import { describe, expect, test } from "bun:test";
import type { MenuEntry } from "@pervidere/design-system";
import type { WorktreeList } from "@pervidere/schema";
import { activityWord, chipCounts, filterModel, knownFolders, type PanelContext, panelModel, reachable, remoteLabel, runningRows, startOf, tellApart, ticketGroups } from "../src/lib/projectsPanel.ts";
import { areaMenuEntries, badgeMenuEntries, groupMenuEntries, noProjectMenuEntries, type RowMenuActions, rowMenuEntries, rowSummary, switcherMenuEntries, ticketMenuEntries } from "../src/components/projects/projectsMenus.tsx";
import { groupTip, missingTip, rowTip, ticketTip, type Tip } from "../src/components/projects/panelRows.ts";
import { byFolder, ranFor, readRunning, type RunningScript, runsLabel, stopRuns, useRunning } from "../src/lib/runningScripts.ts";
import { branchFromTicket } from "../src/components/projects/projectActions.ts";
import { needsYouMenuEntries } from "../src/components/projects/needsYou.tsx";
import { branchMenuEntries } from "../src/components/plugins/branchMenu.tsx";

const labels = (es: MenuEntry[]) => es.map((e) => (e.type === "separator" ? "|" : String(e.label)));
const sub = (es: MenuEntry[], value: string) => {
  const e = es.find((x) => "value" in x && x.value === value);
  return e?.type === "submenu" ? e.entries : [];
};
const noop = () => {};

const LIST: WorktreeList = {
  repos: [
    {
      key: "/w/web/.git",
      top: "/w/web",
      remote: { name: "origin", url: "git@github.com:acme/web.git", provider: "github" } as never,
      defaultBranch: "main",
      worktrees: [
        { tree: "/w/web", dir: "/w/web", kind: "main", branch: "main", head: "abc1234", upstream: "origin/main", ahead: 0, behind: 2, changed: 3 },
        { tree: "/data/worktrees/web-1/ACME-142", dir: "/data/worktrees/web-1/ACME-142", kind: "worktree", branch: "ACME-142-projects-panel", head: "def5678", changed: 0, app: true, issue: { plugin: "jira", view: "issues", row: "ACME-142", kicker: "ACME-142", title: "Projects panel in the sidebar", url: "https://acme.atlassian.net/browse/ACME-142" } },
        { tree: "/data/threads/h/t1/tree", dir: "/data/threads/h/t1/tree", kind: "thread", branch: "pervidere/fix-login-t1", head: "1111111", thread: { rootDir: "/w/web", id: "t1", title: "Fix login" } },
        { tree: "/data/threads/h/t1-a/tree", dir: "/data/threads/h/t1-a/tree", kind: "parallel", branch: "pervidere/par-t1-a", head: "2222222" },
        { tree: "/w/web-hotfix", dir: "/w/web-hotfix", kind: "worktree", branch: "hotfix", head: "3333333", changed: 1 },
        { tree: "/w/web-gone", dir: "/w/web-gone", kind: "worktree", branch: "old", head: "4444444", missing: true },
      ],
    },
  ],
  folders: [
    { path: "/w/web", repo: "/w/web/.git" },
    { path: "/w/notes", pkg: { name: "notes", version: "1.0.0" } },
    { path: "/w/lost", missing: true },
  ],
};

const ctx = (over: Partial<PanelContext> = {}): PanelContext => ({
  onScreen: "/w/web",
  open: new Set(["/w/web", "/data/threads/h/t1/tree"]),
  unsaved: (d) => (d === "/w/web" ? 2 : 0),
  activity: ({ thread }) => (thread?.id === "t1" ? "needs-input" : undefined),
  label: (d) => (d === "/w/web" ? { name: "web", version: "2.1.0" } : undefined),
  ...over,
});

const actions = (): RowMenuActions => ({ open: noop, close: noop, ticket: noop, thread: noop, newWorktree: noop, remove: noop, prune: noop, forget: noop, refresh: noop, attach: noop, detach: noop });

describe("projects panel model", () => {
  test("one group per repository: main first, then the ticket, the thread, the parallel copy, the user's worktree", () => {
    const m = panelModel(LIST, ctx());
    expect(m.groups).toHaveLength(1);
    const g = m.groups[0]!;
    expect(g.title).toBe("web");
    expect(g.version).toBe("2.1.0");
    expect(g.remote).toBe("acme/web");
    expect(g.provider).toBe("github");
    expect(g.rows.map((r) => r.badge)).toEqual(["Main checkout", "ACME-142", "Assistant thread", "Parallel step", "Worktree", "Worktree"]);
    const [main, ticket, thread] = g.rows;
    expect(main!.state).toBe("screen");
    expect(main!.unsaved).toBe(2);
    expect(main!.titleIsBranch).toBe(true);
    expect(ticket!.origin).toBe("jira");
    expect(ticket!.title).toBe("Projects panel in the sidebar");
    expect(ticket!.branch).toBe("ACME-142-projects-panel");
    expect(thread!.origin).toBe("claude");
    expect(thread!.title).toBe("Fix login");
    expect(thread!.state).toBe("open");
    expect(thread!.activity).toBe("needs-input");
    expect(g.rows.find((r) => r.tree === "/w/web-gone")!.state).toBe("missing");
  });

  test("a folder without git is its own row with its package name; a missing folder is listed apart", () => {
    const m = panelModel(LIST, ctx());
    expect(m.folders.map((f) => [f.title, f.version, f.kind])).toEqual([["notes", "1.0.0", "folder"]]);
    expect(m.missing).toEqual(["/w/lost"]);
  });

  test("filter text and chips", () => {
    const m = panelModel(LIST, ctx());
    expect(chipCounts(m)).toEqual({ running: 0, open: 2, needs: 1, tickets: 1 });
    expect(filterModel(m, "acme-142", "all").groups[0]!.rows.map((r) => r.badge)).toEqual(["ACME-142"]);
    // the group's own name keeps all its rows
    expect(filterModel(m, "acme/web", "all").groups[0]!.rows).toHaveLength(6);
    expect(filterModel(m, "", "needs").groups[0]!.rows.map((r) => r.title)).toEqual(["Fix login"]);
    expect(filterModel(m, "", "tickets").folders).toEqual([]);
    expect(filterModel(m, "", "open").missing).toEqual([]);
    expect(filterModel(m, "nothing-like-this", "all").groups).toEqual([]);
  });

  test("IDE-50 the kind, the repository and the folder are in the tooltips; projects of the same name say where each one is", () => {
    const g = panelModel(LIST, ctx()).groups[0]!;
    expect(g.hint).toBeUndefined();
    const lines = (t: Tip) => t.facts.map((f) => `${f.label}: ${f.lead ?? ""}[${f.value}]${f.tail ?? ""}`);
    expect([groupTip(g).title, groupTip(g).version, ...lines(groupTip(g))]).toEqual(["web", "2.1.0", "GitHub: acme/[web]", "Folder: /w/[web]"]);
    expect(lines(rowTip(g.rows[0]!, "web"))).toEqual(["Type: [Main checkout]", "Project: [web]", "Branch: [main] → origin/main", "Changes: [3 files]", "Commits: [2 behind]", "Folder: /w/[web]"]);
    expect(lines(rowTip(g.rows.find((r) => r.tree === "/w/web-hotfix")!))).toEqual(["Type: [Worktree]", "Branch: [hotfix]", "Changes: [1 file]", "Folder: /w/[web-hotfix]"]);
    expect(rowTip(g.rows[1]!).ticket).toBe("ACME-142");
    expect(lines(missingTip("/Users/me/lost"))).toEqual(["Type: [Missing folder]", "Folder: ~/[lost]"]);

    const clone = { ...LIST.repos[0]!, key: "/w/web-2/.git", top: "/w/web-2", worktrees: [{ tree: "/w/web-2", dir: "/w/web-2", kind: "main" as const, branch: "main", head: "abc1234" }] };
    const two = { repos: [...LIST.repos, clone], folders: [LIST.folders[0]!, { path: "/w/notes", pkg: { name: "web" } }, { path: "/w/web-2", repo: clone.key }] };
    const m = panelModel(two, ctx({ label: (d) => (d.startsWith("/w/web") ? { name: "web", version: "2.1.0" } : undefined) }));
    expect(m.groups.map((x) => x.hint).sort()).toEqual(["web", "web-2"]);
    expect(m.folders[0]!.hint).toBe("notes");
    expect(tellApart(["/a/one/packages/web", "/a/two/packages/web", "/a/site"])).toEqual(["one/packages/web", "two/packages/web", "site"]);
  });

  test("activity words and remote labels", () => {
    expect(activityWord({ activity: "needs-input", state: "open" })).toBe("Needs you");
    expect(activityWord({ activity: "needs-input", state: "open", asks: "Codex" })).toBe("Codex asks");
    expect(panelModel(LIST, ctx({ asks: ({ thread }) => (thread ? "Gemini" : undefined) })).groups[0]!.rows.map(activityWord)).toContain("Gemini asks");
    expect(activityWord({ activity: undefined, state: "open" })).toBe("");
    expect(activityWord({ activity: undefined, state: "closed" })).toBe("");
    expect(activityWord({ activity: undefined, state: "missing" })).toBe("Missing");
    expect(remoteLabel("https://gitlab.com/acme/web.git")).toBe("acme/web");
    expect(remoteLabel("git@repo.example.com:team/app.git")).toBe("repo.example.com/team/app");
    expect(knownFolders(undefined, ["/a", "/a", "/b"])).toEqual(["/a", "/b"]);
  });

  test("a branch name from a ticket", () => {
    expect(branchFromTicket("ACME-142", "Projects panel in the sidebar!")).toBe("acme-142-projects-panel-in-the-sidebar");
    expect(branchFromTicket("ENG-1", "Café crème")).toBe("eng-1-cafe-creme");
    expect(branchFromTicket("X-1", "a".repeat(200)).length).toBeLessThanOrEqual(60);
  });
});

describe("From tickets", () => {
  const issue = (kicker: string, title: string, plugin = "jira") => ({ plugin, view: "issues", row: kicker, kicker, title });
  const repo = (name: string, trees: { dir: string; kind?: "main"; branch: string; issue?: ReturnType<typeof issue> }[]) => ({ key: `/w/${name}/.git`, top: `/w/${name}`, defaultBranch: "main", worktrees: trees.map((t) => ({ tree: t.dir, dir: t.dir, kind: t.kind ?? ("worktree" as const), branch: t.branch, head: "abc1234" })).map((w, i) => ({ ...w, ...(trees[i]!.issue ? { issue: trees[i]!.issue } : {}) })) });
  const nav = issue("SK-4030", "Navigation bar");
  const mfa = issue("SK-4046", "MFA");
  const list = {
    repos: [
      repo("web", [{ dir: "/w/web", kind: "main", branch: "nav", issue: nav }, { dir: "/t/web-mfa", branch: "mfa", issue: mfa }, { dir: "/t/web-x", branch: "x" }]),
      repo("skyfall", [{ dir: "/w/skyfall", kind: "main", branch: "main" }, { dir: "/t/sky-nav", branch: "nav", issue: nav }, { dir: "/t/sky-nav-2", branch: "nav-2", issue: nav }, { dir: "/t/sky-old", branch: "old", issue: issue("SK-999", "Old one") }, { dir: "/t/sky-lin", branch: "lin", issue: issue("SK-4030", "Another tracker's", "linear") }]),
    ],
    folders: [{ path: "/w/web", repo: "/w/web/.git" }, { path: "/w/skyfall", repo: "/w/skyfall/.git" }],
  } as WorktreeList;
  const m = panelModel(list, ctx({ onScreen: undefined, open: new Set(), label: () => undefined }));
  const shown = (q = "") => ticketGroups(filterModel(m, q, "tickets"));
  const rows = (t: ReturnType<typeof shown>[number]) => t.rows.map((x) => `${x.group.title}${x.branch ? ` ${x.row.branch}` : ""}`);

  test("IDE-206 by ticket, the newest first, each with its projects; the branch only where a project has it twice", () => {
    expect(shown().map((t) => [t.key, t.projects, rows(t)])).toEqual([
      ["ticket:jira:SK-4046", 1, ["web"]],
      ["ticket:jira:SK-4030", 2, ["skyfall nav", "skyfall nav-2", "web"]],
      ["ticket:linear:SK-4030", 1, ["skyfall"]],
      ["ticket:jira:SK-999", 1, ["skyfall"]],
    ]);
  });

  test("IDE-206 the search finds a ticket and a project, and never a checkout without a ticket", () => {
    expect(shown("mfa").map((t) => t.issue.kicker)).toEqual(["SK-4046"]);
    expect(shown("web").flatMap(rows)).toEqual(["web", "web"]);
  });

  test("a ticket's menu and tooltip", () => {
    const t = shown()[1]!;
    const es = ticketMenuEntries(t, true, { ticket: noop, collapseAll: noop, expandAll: noop });
    expect(labels(es)).toEqual(["Open ticket SK-4030", "|", "Expand", "Collapse all", "Expand all", "|", "Copy", "|", "Ask Claude about this ticket"]);
    expect(labels(sub(es, "copy"))).toEqual(["Ticket key", "Title"]);
    expect(ticketTip(t)).toMatchObject({ title: "Navigation bar", ticket: "SK-4030", facts: [{ label: "Projects", value: "skyfall, web" }] });
  });
});

describe("projects panel menus", () => {
  const m = panelModel(LIST, ctx());
  const g = m.groups[0]!;
  const row = (badge: string) => g.rows.find((r) => r.badge === badge)!;

  test("main checkout: navigate · own actions · copy/reveal · Ask Claude · remove from list", () => {
    const es = rowMenuEntries(row("Main checkout"), actions(), "web");
    expect(labels(es)[0]).toBe("Shown");
    expect(labels(es)).toContain("Close");
    expect(labels(es)).toContain("New worktree…");
    expect(labels(es)).toContain("Ask Claude about this worktree");
    expect(labels(es).at(-1)).toBe("Remove from list");
    expect(labels(sub(es, "copy"))).toEqual(["Path", "Branch name"]);
  });

  // the ticket's link is only offered for an installed plugin's own site (allowedUrl): none here
  test("a ticket worktree opens the ticket, copies its key, removes the worktree last", () => {
    const es = rowMenuEntries(row("ACME-142"), actions(), "web");
    expect(labels(es).slice(0, 2)).toEqual(["Open", "Open ticket ACME-142"]);
    expect(labels(sub(es, "copy"))).toEqual(["Path", "Branch name", "Ticket key"]);
    expect(labels(es).slice(-2)).toEqual(["Remove worktree…", "Remove worktree and branch…"]);
    expect(rowSummary(row("ACME-142"), "web")).toContain("Ticket ACME-142: Projects panel in the sidebar");
  });

  test("attach a ticket: any branch of the user's; change and detach where there is one", () => {
    const own = (badge: string) => labels(rowMenuEntries(row(badge), actions(), "web")).filter((l) => /ticket/i.test(l) && !l.startsWith("Open"));
    expect(own("Worktree")).toEqual([]); // the missing one
    expect(labels(rowMenuEntries(g.rows.find((r) => r.branch === "hotfix")!, actions()))).toContain("Attach a ticket…");
    expect(own("Main checkout")).toEqual(["Attach a ticket…"]);
    expect(own("ACME-142")).toEqual(["Change ticket…", "Detach ticket"]);
    expect(own("Assistant thread")).toEqual([]);
    expect(own("Parallel step")).toEqual([]);
    const main = row("Main checkout");
    expect(labels(rowMenuEntries({ ...main, branch: undefined, detached: true }, actions()))).not.toContain("Attach a ticket…");
  });

  test("a thread copy shows its thread and can't be removed here", () => {
    const es = rowMenuEntries(row("Assistant thread"), actions(), "web");
    expect(labels(es)).toContain("Show its thread");
    expect(labels(es)).not.toContain("Remove worktree…");
  });

  test("IDE-75 a thread being discarded is grayed out in the list: nothing opens it, half deleted it isn't missing", () => {
    const gone = structuredClone(LIST);
    gone.repos[0]!.worktrees.find((w) => w.thread)!.missing = true;
    const r = panelModel(gone, ctx({ discarding: (t) => t.rootDir === "/w/web" && t.id === "t1" })).groups[0]!.rows.find((x) => x.thread)!;
    expect({ discarding: r.discarding, activity: r.activity, word: activityWord(r) }).toEqual({ discarding: true, activity: undefined, word: "Discarding…" });
    expect(r.state).not.toBe("missing");
    const es = rowMenuEntries(r, actions(), "web");
    expect(labels(es)).toEqual(["Discarding…", "Read again", "|", "Copy"]);
    expect(es[0]).toMatchObject({ disabled: true });
  });

  test("a missing worktree offers prune, no open", () => {
    const es = rowMenuEntries(g.rows.find((r) => r.state === "missing")!, actions(), "web");
    expect(labels(es)).not.toContain("Open");
    expect(labels(es)).toContain("Prune missing worktrees");
  });

  test("group header, badge, empty area", () => {
    const ge = groupMenuEntries(g, false, { open: noop, newWorktree: noop, prune: noop, refresh: noop, forget: noop });
    expect(labels(ge).slice(0, 2)).toEqual(["Open main checkout", "Collapse"]);
    expect(labels(sub(ge, "copy"))).toEqual(["Name", "Path", "Remote URL"]);
    expect(labels(ge).at(-1)).toBe("Remove from list");
    const be = badgeMenuEntries(row("ACME-142"), actions());
    expect(labels(be)).toEqual(["Open ticket", "|", "Copy key", "|", "Change ticket…", "Detach ticket"]);
    expect(badgeMenuEntries(row("Worktree"), actions())).toEqual([]);
    const ae = areaMenuEntries({ openFolder: noop, newWorktree: noop, refresh: noop, collapseAll: noop, expandAll: noop, askProgress: noop }, "needs");
    expect(labels(ae)[0]).toBe("Open folder…");
    expect(labels(sub(ae, "show"))).toEqual(["All", "Running", "Open", "Needs you", "From tickets"]);
    expect(labels(ae).at(-1)).toBe("Ask Claude what's in progress");
  });

  test("needs-you chip, no-project page, Start work dialog", () => {
    expect(labels(needsYouMenuEntries(["/w/web"], noop, noop))).toEqual(["Open web", "|", "Show in Projects", "|", "Copy names"]);
    expect(labels(noProjectMenuEntries({ openFolder: noop, reopen: { label: "web", run: noop }, showProjects: noop }))).toEqual(["Open folder…", "Reopen web", "|", "Focus the Projects panel"]);
    expect(labels(noProjectMenuEntries({ openFolder: noop, showProjects: noop }))).toEqual(["Open folder…", "|", "Focus the Projects panel"]);
    const be = branchMenuEntries({ name: "acme-142-x", where: "worktree", canCreate: true, create: noop, cancel: noop });
    expect(labels(be)).toEqual(["Create in a new worktree", "Create and switch this checkout", "|", "Copy branch name", "|", "Cancel"]);
    const off = branchMenuEntries({ name: "x", where: "here", canCreate: false, create: noop, cancel: noop });
    expect(off.filter((e) => e.type === "item" && e.disabled).length).toBe(2);
  });
});

test("LOOK-R26 a worktree's card has what its two lines leave out: its ticket, pull request with its checks, branch, commits and folder, to open or copy", () => {
  const row = { ...panelModel(LIST, ctx()).groups[0]!.rows[1]!, ahead: 2 };
  let opened = 0;
  const request = { number: 482, provider: "github", state: "open", title: "Projects panel", ci: "failed", url: "https://github.com/acme/web/pull/482" } as never;
  const tip = rowTip(row, "web", request, { ...actions(), ticket: () => void opened++ });
  expect(tip.ticket).toBe("ACME-142");
  tip.openTicket!();
  expect(opened).toBe(1);
  expect(tip.facts.find((f) => f.label === "Pull request")).toMatchObject({ value: "#482 Projects panel", tail: " open, checks failed", open: expect.any(Function) });
  expect(tip.facts.find((f) => f.label === "Branch")).toMatchObject({ copy: "ACME-142-projects-panel" });
  expect(tip.facts.find((f) => f.label === "Commits")?.value).toBe("2 ahead");
  expect(tip.facts.find((f) => f.label === "Folder")?.copy).toBe("/data/worktrees/web-1/ACME-142");
});

test("LOOK-R41 each link in a worktree's card has a menu of its own", () => {
  const run: RunningScript = { id: "r1", dir: "/w", script: "dev", url: "http://localhost:3000" };
  const row = { ...panelModel(LIST, ctx()).groups[0]!.rows[1]!, runs: [run] };
  const request = { number: 103, provider: "gitlab", state: "open", title: "Sign in", url: "https://gitlab.com/acme/web/-/merge_requests/103" } as never;
  const tip = rowTip(row, "web", request, { ...actions(), output: noop, stop: noop });
  for (const f of tip.facts) expect(!!f.menu, f.label).toBe(!!f.open);
  expect(labels(tip.facts.find((f) => f.label === "Merge request")!.menu!())).toEqual(["Open !103 in Compare", "Open !103 in the browser", "Show !103 in Merge requests", "|", "Copy", "|", "Ask Claude to review"]);
  expect(labels(tip.facts.find((f) => f.label === "Running")!.menu!())).toEqual(["Open in the browser", "Show the output", "|", "Stop", "|", "Copy address"]);
  expect(labels(tip.ticketMenu!())).toEqual(labels(badgeMenuEntries(row, actions())));
});

test("IDE-65 a worktree asked for in a chat has the assistant's colour, and its tooltip names the chat", () => {
  const list: WorktreeList = { ...LIST, repos: [{ ...LIST.repos[0]!, worktrees: [LIST.repos[0]!.worktrees[0]!, { tree: "/t/fix", dir: "/t/fix", kind: "worktree", branch: "fix", app: true, chat: "Header work" }] }] };
  const row = panelModel(list, ctx()).groups[0]!.rows[1]!;
  expect(row).toMatchObject({ kind: "worktree", origin: "claude", chat: "Header work" });
  expect(rowTip(row).facts).toContainEqual({ label: "From the chat", value: "Header work" });
  expect(filterModel(panelModel(list, ctx()), "header work", "all").groups[0]!.rows).toHaveLength(1);
});

describe("what runs", () => {
  const run = (id: string, dir: string, script: string, url: string | null = null): RunningScript => ({ id, dir, script, url });
  const byDir: Record<string, RunningScript[]> = {
    "/w/web-hotfix": [run("a", "/w/web-hotfix", "dev", "http://localhost:3000/")],
    "/data/threads/h/t1/tree": [run("b", "/data/threads/h/t1/tree", "dev", "http://localhost:3001"), run("c", "/data/threads/h/t1/tree", "watch")],
    "/w/web-gone": [run("d", "/w/web-gone", "dev")],
  };
  const m = panelModel(LIST, ctx({ runs: (d) => byDir[d] }));
  const rowAt = (dir: string) => m.groups[0]!.rows.find((r) => r.dir === dir)!;

  test("IDE-84 a closed project's script counts, an assistant's word doesn't hide one, and a row that is only open has no word", () => {
    expect(runningRows(m).map((x) => [x.group?.title, x.row.dir, runsLabel(x.row.runs!)])).toEqual([
      ["web", "/data/threads/h/t1/tree", "2 scripts"],
      ["web", "/w/web-hotfix", "dev :3000"],
    ]);
    expect(rowAt("/w/web-hotfix").state).toBe("closed");
    expect(activityWord(rowAt("/data/threads/h/t1/tree"))).toBe("Needs you");
    expect(activityWord({ activity: undefined, state: "open" })).toBe("");
    expect(chipCounts(m).running).toBe(2);
    expect(filterModel(m, "", "running").groups[0]!.rows.map((r) => r.dir)).toEqual(["/data/threads/h/t1/tree", "/w/web-hotfix"]);
    expect(rowTip(rowAt("/data/threads/h/t1/tree")).facts).toContainEqual({ label: "Running", value: "watch", tone: "running" });
    expect(rowTip(rowAt("/data/threads/h/t1/tree")).facts.find((f) => f.label === "Running")).toMatchObject({ value: "dev :3001", open: expect.any(Function) });
  });

  test("the menu: each script's output and address, stopped one by one", () => {
    const stopped: string[] = [];
    const es = rowMenuEntries(rowAt("/data/threads/h/t1/tree"), { ...actions(), output: noop, stop: (rs) => void stopped.push(...rs.map((r) => r.id)) }, "web");
    expect(labels(es).filter((l) => /output|browser|Stop/.test(l))).toEqual(["Show the output of dev", "Show the output of watch", "Open dev :3001 in the browser", "Stop dev", "Stop watch"]);
    expect(labels(sub(es, "copy"))).toContain("Address of dev");
    const stop = es.find((e) => e.type === "item" && e.label === "Stop watch");
    if (stop?.type === "item") stop.onSelect?.();
    expect(stopped).toEqual(["c"]);
  });

  test("how long a script has run", () => {
    const at = (min: number) => ranFor({ startedAt: 1 }, 1 + min * 60_000);
    expect([ranFor({}), at(0), at(12), at(60), at(125)]).toEqual(["", "just started", "12 min", "1 h", "2 h 5 min"]);
  });

  test("only the running ones, by folder, in the order they were started", () => {
    const s = (id: string, status: string) => ({ ...run(id, "/a", id), status });
    expect(byFolder([s("new", "running"), s("ended", "exited"), s("old", "running")])["/a"]!.map((r) => r.id)).toEqual(["old", "new"]);
  });

  test("IDE-84 a script is stopped where it runs, whatever project is open", async () => {
    const realFetch = globalThis.fetch;
    let left = [{ ...run("a", "/w/other", "dev"), status: "running" }];
    const posts: string[] = [];
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        posts.push(`${url} ${String(init.body)}`);
        left = [];
        return Response.json({});
      }
      return Response.json({ runs: left });
    }) as typeof fetch;
    try {
      await readRunning();
      expect(Object.keys(useRunning.getState().byDir)).toEqual(["/w/other"]);
      const going = stopRuns(useRunning.getState().byDir["/w/other"]!);
      expect(useRunning.getState().stopping).toEqual({ a: true });
      await going;
      expect(posts).toEqual(['/api/scripts/stop {"id":"a"}']);
      expect(useRunning.getState()).toMatchObject({ byDir: {}, stopping: {} });
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});

describe("the top bar's project list", () => {
  const m = panelModel(LIST, ctx());
  const keys = (x = m, folded = false) => reachable(x, () => folded).map((i) => i.key);
  test("IDE-121 it has the panel's rows: a repository's worktrees, then the folders; what can't open is passed over", () => {
    expect(keys()).toEqual([...m.groups[0]!.rows.filter((r) => r.state !== "missing").map((r) => r.dir), "/w/notes"]);
    expect(keys()).not.toContain("/w/web-gone");
    expect(keys()).not.toContain("/w/lost");
  });
  test("IDE-121 a folded repository is reached by its header", () => {
    expect(keys(m, true)).toEqual([m.groups[0]!.key, "/w/notes"]);
  });
  test("IDE-121 it starts at the project before this one, a search at the first thing found", () => {
    expect(startOf(keys(), false, ["/w/web", "/w/web-hotfix", "/w/notes"], "/w/web")).toBe("/w/web-hotfix");
    // that one closed or folded away: the next one it can reach; none: the first other project
    expect(startOf(keys(), false, ["/w/web", "/w/elsewhere", "/w/notes"], "/w/web")).toBe("/w/notes");
    expect(startOf(keys(), false, ["/w/web"], "/w/web")).toBe(keys()[1]!);
    expect(startOf(keys(filterModel(m, "hotfix", "all")), true, ["/w/web", "/w/notes"], "/w/web")).toBe("/w/web-hotfix");
  });
  test("IDE-121 its empty part's right-click menu", () => {
    const all = { cloneRepo: noop, browse: noop, manage: noop, refresh: noop, collapseAll: noop, expandAll: noop };
    expect(labels(switcherMenuEntries({ ...all, newWorktree: noop })).slice(0, 4)).toEqual(["New worktree…", "Clone repository…", "Browse for a folder…", "|"]);
    // a folder without git on screen: no worktree to make
    expect(labels(switcherMenuEntries(all))).toEqual(["Clone repository…", "Browse for a folder…", "|", "Collapse all", "Expand all", "Read again", "Manage projects…"]);
  });
});

import { afterAll, describe, expect, test } from "bun:test";
import type { MenuEntry } from "@pervidere/design-system";
import type { Snapshot, SnapshotDiff } from "@pervidere/schema";
import { activityMenu, fileBadgeMenu, filesCardMenu, folderMenu, queuedMenu } from "../src/components/agent/conversationMenu.tsx";
import { type AgentItem, drainQueue, threadHooks, useAgent } from "../src/lib/agent.ts";
import { activityLabel, activitySummary, answerBubbles, conversationEntries, entrySide, filesByFolder, requestCards, turnFiles } from "../src/lib/conversationGroups.ts";
import { parseBlocks } from "../src/lib/markdown.ts";
import { useExplorer } from "../src/store.ts";

/* The Claude panel as a chat: folded steps, changed files, request cards, bubbles, the queue, and their menus. */

// one bun process runs every file: the hooks go back to the threads' own
const realHooks = { ...threadHooks };
afterAll(() => void Object.assign(threadHooks, realHooks));

const labels = (es: MenuEntry[]) => es.map((e) => (e.type === "separator" ? "|" : String(e.label)));
const tool = (id: string, name: string, summary: string, status: "running" | "done" | "failed" = "done"): AgentItem => ({ kind: "tool", id, name, summary, status });

describe("conversationEntries", () => {
  test("a turn's tool calls fold into one activity where the first ran; files go to the turn's end", () => {
    const items: AgentItem[] = [
      { kind: "user", text: "fix it" },
      { kind: "text", text: "Looking." },
      tool("1", "Read", "src/a.ts"),
      tool("2", "Grep", "foo in src"),
      { kind: "text", text: "Found it." },
      tool("3", "Edit", "src/a.ts"),
      { kind: "file", path: "src/b.ts" },
      tool("4", "Bash", "bun test"),
      { kind: "text", text: "Done." },
      { kind: "end", ok: true, ms: 1200 },
    ];
    const es = conversationEntries(items);
    expect(es.map((e) => (e.type === "item" ? e.item.kind : e.type))).toEqual(["user", "text", "activity", "text", "text", "files"]);
    const acts = es.filter((e) => e.type === "activity");
    expect(acts.map((a) => a.type === "activity" && a.steps.length)).toEqual([4]);
    const files = es.at(-1)!;
    expect(files.type === "files" && files.paths).toEqual(["src/a.ts", "src/b.ts"]);
    expect(files.type === "files" && files.end?.index).toBe(9);
  });

  test("a question waiting breaks the row and shows; an answered one folds into its call's line", () => {
    const items: AgentItem[] = [
      { kind: "user", text: "go" },
      tool("1", "Read", "a.ts"),
      tool("2", "Bash", "rm -rf x"),
      { kind: "permission", id: "2", tool: "Bash", summary: "rm", input: "rm -rf x", state: "waiting" },
    ];
    const es = conversationEntries(items);
    expect(es.map((e) => (e.type === "item" ? e.item.kind : e.type))).toEqual(["user", "activity", "permission"]);
    const answered = conversationEntries([...items.slice(0, 3), { ...(items[3] as Extract<AgentItem, { kind: "permission" }>), state: "allowed" }]);
    expect(answered.map((e) => e.type)).toEqual(["item", "activity"]);
    expect(answered[1]!.type === "activity" && answered[1]!.steps.length).toBe(2);
  });

  test("a running call marks its activity running; files show while the turn runs", () => {
    const es = conversationEntries([{ kind: "user", text: "x" }, tool("1", "Write", "src/new.ts", "done"), tool("2", "Bash", "bun test", "running")]);
    expect(es[1]!.type === "activity" && es[1]!.running).toBe(true);
    expect((es.at(-1) as { paths: string[] }).paths).toEqual(["src/new.ts"]);
  });

  test("a failed or denied edit isn't a changed file; parallel blocks stay in place", () => {
    const es = conversationEntries([
      { kind: "user", text: "x" },
      tool("1", "Edit", "src/a.ts", "failed"),
      tool("2", "Edit", "src/b.ts"),
      { kind: "permission", id: "2", tool: "Edit", summary: "", input: "", state: "denied" },
      { kind: "parallel", id: "p", step: "reviews", lanes: [], state: "done" } as unknown as AgentItem,
      { kind: "end", ok: true },
    ]);
    expect(es.map((e) => (e.type === "item" ? e.item.kind : e.type))).toEqual(["user", "activity", "parallel", "files"]);
    expect((es.at(-1) as { paths: string[] }).paths).toEqual([]);
  });
});

test("another message, and a flow's divider, start another row of steps", () => {
  const es = conversationEntries([{ kind: "user", text: "a" }, tool("1", "Read", "a.ts"), { kind: "loop", iteration: 1, max: 2, phase: "check" } as unknown as AgentItem, tool("2", "Read", "b.ts"), { kind: "user", text: "b" }, tool("3", "Read", "c.ts")]);
  expect(es.map((e) => (e.type === "item" ? e.item.kind : e.type))).toEqual(["user", "activity", "loop", "activity", "user", "activity"]);
  expect(es.map(entrySide)).toEqual(["you", "claude", "between", "claude", "you", "claude"]);
});

test("activityLabel: the running call while it's the last thing said, else how many steps", () => {
  const steps = [{ item: tool("1", "Read", "a.ts") }, { item: tool("2", "Bash", "bun test", "running") }];
  expect(activityLabel(steps, true)).toBe("Running bun test");
  expect(activityLabel(steps, false)).toBe("Worked through 2 steps");
  expect(activityLabel(steps.slice(0, 1), false)).toBe("Read a.ts");
});

test("filesByFolder: folders and files in order, the project's own files under none", () => {
  const f = (path: string) => ({ path, status: "M" as const });
  expect(filesByFolder([f("src/b/z.ts"), f("package.json"), f("src/a/x.ts"), f("src/b/a.ts")]).map((d) => [d.dir, d.files.map((x) => x.path)])).toEqual([
    ["", ["package.json"]],
    ["src/a", ["src/a/x.ts"]],
    ["src/b", ["src/b/a.ts", "src/b/z.ts"]],
  ]);
});

describe("requestCards", () => {
  const remote = { url: "git@gitlab.example.com:acme/shop.git", provider: "gitlab" as const };
  const mr = (n: number) => `https://gitlab.example.com/acme/shop/-/merge_requests/${n}`;
  const cards = (items: AgentItem[]) => [...requestCards(items, remote)].map(([i, rs]) => [i, rs.map((r) => r.number)]);
  test("the project's own request, once a turn, where it's first named", () => {
    expect(cards([{ kind: "user", text: "open it" }, { kind: "text", text: `Opened ${mr(128)}.` }, { kind: "text", text: `See [the MR](${mr(128)}) and https://example.com/a` }])).toEqual([[1, [128]]]);
    expect(cards([{ kind: "user", text: "a" }, { kind: "text", text: mr(1) }, { kind: "user", text: "b" }, { kind: "text", text: mr(1) }])).toEqual([[1, [1]], [3, [1]]]);
  });
  test("a list of requests gets no cards, nor does a project without a remote", () => {
    expect(cards([{ kind: "user", text: "list" }, { kind: "text", text: [1, 2, 3].map(mr).join("\n") }])).toEqual([]);
    expect(requestCards([{ kind: "text", text: mr(1) }], undefined).size).toBe(0);
  });
});

test("answerBubbles: a heading starts another bubble, a rule ends one", () => {
  const kinds = (md: string) => answerBubbles(parseBlocks(md)).map((b) => b.map((x) => x.kind));
  expect(kinds("Done.\n\n- a\n- b")).toEqual([["p", "list"]]);
  expect(kinds("Done.\n\n## Left\n\n- a\n\n---\n\nBye")).toEqual([["p"], ["h", "list"], ["p"]]);
  expect(kinds("# Title\n## Sub\n\ntext")).toEqual([["h", "h", "p"]]);
});

describe("activitySummary", () => {
  test("says what was done by kind", () => {
    const steps = [tool("1", "Read", "a.ts"), tool("2", "Read", "b.ts"), tool("3", "Edit", "a.ts"), tool("4", "Bash", "x"), tool("5", "Bash", "y"), tool("6", "Grep", "z")].map((item) => ({ item }));
    expect(activitySummary(steps).text).toBe("Read 2 files, edited 1 file, ran 2 commands, searched once");
  });
  test("one step is said as itself; a running one as what it does now", () => {
    expect(activitySummary([{ item: tool("1", "Edit", "src/ui/Button.tsx") }]).text).toBe("Edited Button.tsx");
    expect(activitySummary([{ item: tool("1", "Read", "a.ts") }, { item: tool("2", "Bash", "bun test", "running") }]).text).toBe("Running bun test");
  });
  test("counts failures and denials", () => {
    const s = activitySummary([{ item: tool("1", "Bash", "x", "failed") }, { item: tool("2", "Bash", "y") }], (id) => (id === "2" ? "denied" : undefined));
    expect([s.failed, s.denied]).toEqual([1, 1]);
  });
});

describe("turnFiles", () => {
  test("letters from the snapshot's diff, renames by their new path, unknown paths modified", () => {
    const diff = { files: [{ path: "src/new.ts", status: "added" }, { path: "src/old.ts", status: "deleted" }, { path: "src/moved.ts", from: "src/was.ts", status: "renamed" }] } as unknown as SnapshotDiff;
    expect(turnFiles(["src/new.ts", "src/old.ts", "src/was.ts", "src/x.ts"], diff)).toEqual([
      { path: "src/new.ts", status: "A" },
      { path: "src/old.ts", status: "D" },
      { path: "src/moved.ts", status: "R", from: "src/was.ts" },
      { path: "src/x.ts", status: "M" },
    ]);
  });
});

describe("menus", () => {
  test("a file badge: open · show in / copy / reveal · Ask Claude; a deleted one: copy only", () => {
    useExplorer.setState({ snapshot: { rootDir: "/p", nodes: { "src/a.ts": { id: "src/a.ts", kind: "module", name: "a.ts", filePath: "src/a.ts", loc: { line: 1, col: 1 } } }, edges: [] } as unknown as Snapshot });
    const es = fileBadgeMenu({ path: "src/a.ts", status: "M" });
    expect(labels(es).slice(0, 3)).toEqual(["Open file", "Open diff", "|"]);
    expect(labels(es)).toContain("Copy");
    expect(labels(es).at(-1)).toBe("Ask Claude about this file");
    expect(labels(fileBadgeMenu({ path: "src/gone.ts", status: "D" }))[0]).toBe("Copy");
  });
  test("the changed-files card: review (while there's something to) · show / hide · copy; a folder: fold · copy", () => {
    const files = [{ path: "src/a.ts", status: "M" as const }, { path: "src/b.ts", status: "A" as const }];
    expect(labels(filesCardMenu(files, false, () => {}, () => {}))).toEqual(["Review changes", "|", "Show the files", "|", "Copy paths"]);
    expect(labels(filesCardMenu(files.slice(0, 1), true, () => {}))).toEqual(["Hide the files", "|", "Copy path"]);
    expect(labels(folderMenu("src", files, true, () => {}))).toEqual(["Hide its files", "|", "Copy", "Copy its files' paths"]);
    expect(labels(folderMenu("", files, false, () => {}))).toEqual(["Show its files", "|", "Copy its files' paths"]);
  });
  test("an activity row: show / hide the steps · copy", () => {
    const steps = [{ item: tool("1", "Bash", "bun test") }, { item: tool("2", "Read", "a.ts") }];
    expect(labels(activityMenu(steps, false, () => {}))).toEqual(["Show the steps", "|", "Copy the steps", "Copy command"]);
    expect(labels(activityMenu(steps, true, () => {}))[0]).toBe("Hide the steps");
  });
  test("a queued message: Send now · Edit · Copy · Remove (last)", () => {
    expect(labels(queuedMenu({ id: "q", text: "hi" }))).toEqual(["Send now", "Do it in a new worktree", "Edit (back to the message box)", "|", "Copy message", "|", "Remove from the queue"]);
  });
});

describe("the queue", () => {
  const key = { root: "/p", thread: "main" };
  test("enqueue adds to the thread's queue; unqueue takes it out", () => {
    threadHooks.key = () => key;
    useAgent.setState({ queue: undefined });
    useAgent.getState().enqueue("  first ");
    useAgent.getState().enqueue("second");
    const q = useAgent.getState().queue!;
    expect(q.map((m) => m.text)).toEqual(["first", "second"]);
    expect(useAgent.getState().unqueue(q[0]!.id)).toBe("first");
    expect(useAgent.getState().queue!.map((m) => m.text)).toEqual(["second"]);
  });
  test("after a stop you asked for, the queue waits", () => {
    useAgent.setState({ queue: [{ id: "a", text: "later" }] });
    drainQueue(key, true);
    expect(useAgent.getState().queue?.length).toBe(1);
  });
});

test("Send now with nothing running sends at once, even when it's the only one queued", async () => {
  const key = { root: "/p", thread: "main" };
  threadHooks.key = () => key;
  const sent: string[] = [];
  const send = useAgent.getState().send;
  useAgent.setState({ queue: [{ id: "only", text: "go now" }], send: async (t: string) => (sent.push(t), { ok: true, stopped: false }) });
  await useAgent.getState().sendQueuedNow("only");
  useAgent.setState({ send });
  expect(sent).toEqual(["go now"]);
  expect(useAgent.getState().queue).toBeUndefined();
});

test("an edit still running isn't a changed file yet", () => {
  const es = conversationEntries([{ kind: "user", text: "x" }, tool("1", "Edit", "src/a.ts", "running")]);
  expect(es.map((e) => e.type)).toEqual(["item", "activity"]);
});

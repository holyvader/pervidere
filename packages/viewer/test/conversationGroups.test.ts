import { afterAll, describe, expect, test } from "bun:test";
import type { MenuEntry } from "@pervidere/design-system";
import type { Snapshot, SnapshotDiff } from "@pervidere/schema";
import { activityMenu, fileBadgeMenu, queuedMenu } from "../src/components/agent/conversationMenu.tsx";
import { type AgentItem, drainQueue, threadHooks, useAgent } from "../src/lib/agent.ts";
import { activitySummary, conversationEntries, turnFiles } from "../src/lib/conversationGroups.ts";
import { useExplorer } from "../src/store.ts";

/* The compact Claude panel (2026-12-18): folded steps, file badges, the queue, and their menus. */

// one bun process runs every file: the hooks go back to the threads' own
const realHooks = { ...threadHooks };
afterAll(() => void Object.assign(threadHooks, realHooks));

const labels = (es: MenuEntry[]) => es.map((e) => (e.type === "separator" ? "|" : String(e.label)));
const tool = (id: string, name: string, summary: string, status: "running" | "done" | "failed" = "done"): AgentItem => ({ kind: "tool", id, name, summary, status });

describe("conversationEntries", () => {
  test("tool calls between Claude's messages fold into one activity; files go to the turn's end", () => {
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
    expect(es.map((e) => (e.type === "item" ? e.item.kind : e.type))).toEqual(["user", "text", "activity", "text", "activity", "text", "files"]);
    const acts = es.filter((e) => e.type === "activity");
    expect(acts.map((a) => a.type === "activity" && a.steps.length)).toEqual([2, 2]);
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
  test("an activity row: show / hide the steps · copy", () => {
    const steps = [{ item: tool("1", "Bash", "bun test") }, { item: tool("2", "Read", "a.ts") }];
    expect(labels(activityMenu(steps, false, () => {}))).toEqual(["Show the steps", "|", "Copy the steps", "Copy command"]);
    expect(labels(activityMenu(steps, true, () => {}))[0]).toBe("Hide the steps");
  });
  test("a queued message: Send now · Edit · Copy · Remove (last)", () => {
    expect(labels(queuedMenu({ id: "q", text: "hi" }))).toEqual(["Send now", "Edit (back to the message box)", "|", "Copy message", "|", "Remove from the queue"]);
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

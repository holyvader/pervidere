import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { MenuEntry } from "@pervidere/design-system";
import type { FlowTone, LoopEdge, LoopGraph, LoopNode } from "@pervidere/schema";
import { flowNoticeEntries, notificationEntries, notificationsAreaEntries } from "../src/components/menus/notificationsMenu.tsx";
import { type AgentItem, threadHooks, useAgent } from "../src/lib/agent.ts";
import { answerCheckpoint, runGraph, useLoop } from "../src/lib/agentLoop.ts";
import { runView, useAttention } from "../src/lib/attention.ts";
import { drawnFlow, flowChanges } from "../src/lib/flowDraft.ts";
import { publishesWork } from "../src/lib/flowFiles.ts";
import { CARD_MS, clearNotices, fillNotice, type FlowNotice, lookedAt, NOTICES_KEPT, openNotice, passAll, passNotice, removeNotice, sendNotice, showNotices, unseen, useFlowNotices } from "../src/lib/flowNotices.ts";
import { runSteps } from "../src/lib/flowRunView.ts";
import { currentGraph, useLoopEditor, whensOf } from "../src/lib/loopEditor.ts";
import { changesTo, loopVersion, newLoop, secondLine, validateLoop } from "../src/lib/loopGraph.ts";
import { useExplorer } from "../src/store.ts";

/* A flow's "Send notification" step: the step, its card and the list of past ones. */

const note = (over: Partial<Extract<LoopNode, { do: "notify" }>> = {}): LoopNode => ({ id: "tell", kind: "action", do: "notify", label: "Send notification", text: "`{step}` is done on {branch}", tone: "done", x: 0, y: 0, ...over });
const agent = (id: string): LoopNode => ({ id, kind: "agent", label: id, agent: "", instructions: "", x: 0, y: 0 });
const human: LoopNode = { id: "ask", kind: "human", label: "ask", instructions: "Fix them?", x: 0, y: 0 };
const end: LoopNode = { id: "end", kind: "end", label: "end", x: 0, y: 0 };
let n = 0;
const edge = (from: string, to: string, when: LoopEdge["when"] = "always"): LoopEdge => ({ id: `n${n++}`, from, to, when });
const flow = (nodes: LoopNode[], edges: LoopEdge[]): LoopGraph => ({ ...newLoop("night"), title: "Night review", version: 12, start: nodes[0]!.id, nodes, edges });
const labels = (es: MenuEntry[]) => es.map((e) => (e.type === "separator" ? "|" : String((e as { label: unknown }).label)));
const list = () => useFlowNotices.getState().list;
const cards = () => useFlowNotices.getState().line.map((id) => list().find((x) => x.id === id)!.text);
const send = (text: string, tone: FlowTone = "info", over: Partial<FlowNotice> = {}) => sendNotice({ root: "/p", run: "r1", step: text, flow: "Night review", text, tone, ...over });

const had = Object.getOwnPropertyDescriptor(globalThis, "document");
const behind = (away: boolean) => Object.defineProperty(globalThis, "document", { configurable: true, writable: true, value: { hidden: away, hasFocus: () => !away } });
beforeEach(() => clearNotices());
afterEach(() => {
  clearNotices();
  if (had) Object.defineProperty(globalThis, "document", had);
  else delete (globalThis as { document?: unknown }).document;
});

describe("the step", () => {
  test("added with nothing written: the flow says so, and one connection leads on from it", () => {
    const ed = () => useLoopEditor.getState();
    ed().openLoop("/p", newLoop("tells"));
    const id = ed().addStep("do:notify")!;
    expect(currentGraph(ed())!.nodes[0]).toMatchObject({ kind: "action", do: "notify", text: "", tone: "info" });
    expect(validateLoop(currentGraph(ed())!).map((p) => p.message)).toContain("Write what the notification says.");
    ed().patchStep(id, { text: "Done", tone: "warning" });
    const step = currentGraph(ed())!.nodes[0]!;
    expect([secondLine(step), whensOf(step)]).toEqual(["Done", ["always"]]);
    ed().addStep("do:notify");
    expect(currentGraph(ed())!.nodes.map((x) => x.label)).toContain("Send notification 2");
    ed().close();
  });
  test("a file version of its own; one connection, one line", () => {
    const g = flow([agent("a"), note(), end], [edge("a", "tell"), edge("tell", "end")]);
    expect(validateLoop(g)).toEqual([]);
    expect(loopVersion(g)).toBe(12);
    const bad = (x: LoopGraph) => validateLoop(x).filter((p) => p.level === "error").map((p) => p.message).join();
    expect(bad(flow(g.nodes, [g.edges[0]!, edge("tell", "end", "pass")]))).toContain("one connection, always");
    expect(bad({ ...g, nodes: [agent("a"), note({ text: "a\nb" }), end] })).toContain("one line");
  });
  test("it publishes nothing", () => {
    const g = flow([agent("a"), note(), end], [edge("a", "tell"), edge("tell", "end")]);
    expect(publishesWork(g, [g.nodes[0]] as never)).toBe(false);
  });
  test("an assistant can draw it, and what it changes is said", () => {
    const raw = JSON.stringify({ name: "tell-me", title: "Tell", start: "a", nodes: [agent("a"), note({ tone: "loud" as never }), end], edges: [{ from: "a", to: "tell", when: "always" }, { from: "tell", to: "end", when: "pass" }] });
    const drawn = drawnFlow(raw);
    if (typeof drawn === "string") throw new Error(drawn);
    expect(drawn.graph.nodes[1]).toMatchObject({ do: "notify", tone: "info" });
    expect(drawn.graph.edges[1]!.when).toBe("always");
    const g = flow([agent("a"), note(), end], [edge("a", "tell"), edge("tell", "end")]);
    expect(flowChanges(g, { ...g, nodes: [agent("a"), note({ text: "x", tone: "failed" }), end] })[0]!.text).toEqual(["Another message", "Done → Failed"]);
  });
  test("only the two names are filled in", () => expect(fillNotice("{step} on {branch}, {other}", { step: "Review", branch: "main" })).toBe("Review on main, {other}"));
});

describe("in a run", () => {
  const KEY = { root: "/fn", thread: "main" };
  const real = { fetch: globalThis.fetch, key: threadHooks.key, send: useAgent.getState().send };
  let sent: string[];
  let says: string;
  const items = () => threadHooks.get(KEY.root, KEY.thread).items;
  const last = () => items().at(-1) as Extract<AgentItem, { kind: "loop" }>;
  beforeEach(() => {
    sent = [];
    says = "done";
    threadHooks.key = () => KEY;
    threadHooks.update(KEY.root, KEY.thread, () => ({ items: [], running: false, changed: [] }));
    useLoop.setState({ running: false, stopRequested: false, checkpoint: undefined });
    globalThis.fetch = (async (url: string) => new Response(JSON.stringify(url.startsWith("/api/git/moves") ? { now: 1, branch: "feature", branches: [], head: [], remote: [] } : {}), { status: url.startsWith("/api/git/moves") ? 200 : 404 })) as unknown as typeof fetch;
    useAgent.setState({ send: async (text: string) => (sent.push(text), { ok: true, stopped: false, lastText: says }) } as never);
  });
  afterEach(() => {
    globalThis.fetch = real.fetch;
    threadHooks.key = real.key;
    useAgent.setState({ send: real.send, loopAt: undefined, loopRun: undefined });
  });

  test("it is sent with the names filled in, and the conversation keeps it", async () => {
    await runGraph(flow([agent("review"), note(), end], [edge("review", "tell"), edge("tell", "end")]), "task");
    expect(runSteps(items(), false).steps.map((s) => s.name)).toEqual(["review", "Send notification"]);
    expect(list()).toMatchObject([{ flow: "Night review", text: "`review` is done on feature", tone: "done", root: "/fn", run: "main", chat: true }]);
    expect(items().some((i) => i.kind === "loop" && i.detail === "review is done on feature")).toBe(true);
    expect(last()).toMatchObject({ phase: "passed" });
  });
  test("two in a row are two steps of the run", async () => {
    await runGraph(flow([agent("review"), note(), note({ id: "again", text: "And more" }), end], [edge("review", "tell"), edge("tell", "again"), edge("again", "end")]), "task");
    expect(runSteps(items(), false).steps.map((s) => s.detail)).toEqual([undefined, "review is done on feature", "And more"]);
  });
  test("IDE-213 the step after it is told what the step before it said", async () => {
    says = "Two findings";
    await runGraph(flow([agent("review"), note(), agent("fix"), end], [edge("review", "tell"), edge("tell", "fix"), edge("fix", "end")]), "task");
    expect(sent[1]).toContain('From the previous step, "review"');
    expect(sent[1]).toContain("Two findings");
  });
  test("IDE-213 a run that failed before it still ends as failed, whatever follows", async () => {
    says = "LOOP: FAIL";
    for (const edges of [[edge("review", "tell", "fail"), edge("tell", "end")], [edge("review", "tell", "fail")], [edge("review", "tell", "fail"), edge("tell", "again"), edge("again", "end")]]) {
      const nodes = [agent("review"), note(), ...(edges.length === 3 ? [note({ id: "again" })] : []), end];
      await runGraph(flow(nodes, [...edges, edge("review", "end", "pass")]), "task");
      expect(last().phase).toBe("stopped");
    }
    expect(list()).toHaveLength(4);
  });
  test("IDE-213 changes asked for at a checkpoint after it go where they would without it", async () => {
    const nodes = [agent("review"), note(), human, agent("fix"), end];
    const g = flow(nodes, [edge("review", "tell", "fail"), edge("review", "end", "pass"), edge("tell", "ask"), edge("ask", "fix", "pass"), edge("fix", "end")]);
    const without = flow(nodes.filter((x) => x.id !== "tell"), [edge("review", "ask", "fail"), edge("review", "end", "pass"), edge("ask", "fix", "pass"), edge("fix", "end")]);
    const at = { at: "ask", visits: {}, taken: {} };
    const plain = changesTo(without, { ...at, trail: [{ id: "review" }, { id: "ask", when: "fail" }] });
    expect(plain?.to).toBe("fix");
    expect(changesTo(g, { ...at, trail: [{ id: "review" }, { id: "tell", when: "fail" }, { id: "ask", when: "always" }] })?.to).toBe(plain!.to);
    says = "Two findings\nLOOP: FAIL";
    const done = runGraph(g, "task");
    for (let i = 0; i < 200 && !useLoop.getState().checkpoint; i++) await Bun.sleep(5);
    answerCheckpoint(useLoop.getState().checkpoint!, false, "only the first");
    await done;
    expect(sent[1]).toContain("only the first");
  });
});

describe("the card and the list", () => {
  test("IDE-212 one at a time, the oldest first; the app's own message takes none away", () => {
    send("one");
    send("two");
    useExplorer.getState().notify("Copied", "done");
    expect(cards()).toEqual(["one", "two"]);
    useExplorer.getState().notify(undefined);
    passNotice(useFlowNotices.getState().line[0]!, true);
    expect(cards()).toEqual(["two"]);
  });
  test("IDE-212 the same step again in a run takes its card's place; another run's doesn't", () => {
    send("one", "info", { step: "s" });
    send("two");
    send("three", "info", { step: "s" });
    send("four", "info", { step: "s", run: "r2" });
    expect(cards()).toEqual(["three", "two", "four"]);
    expect(list()).toHaveLength(4);
  });
  test("IDE-212 its time counts only while the window is in front; what is wrong waits to be closed", () => {
    send("news");
    send("bad", "failed");
    const [news, bad] = useFlowNotices.getState().line as [string, string];
    behind(true);
    lookedAt(news, CARD_MS * 2);
    expect(cards()).toEqual(["news", "bad"]);
    behind(false);
    lookedAt(news, CARD_MS - 1);
    expect(cards()).toHaveLength(2);
    lookedAt(news, 1);
    lookedAt(bad, CARD_MS * 9);
    expect(cards()).toEqual(["bad"]);
  });
  test("IDE-212 it opens the run it came from", () => {
    const was = runView.open;
    const opened: string[] = [];
    runView.open = async (root, run) => void opened.push(`${root} ${run}`);
    send("one");
    openNotice(list()[0]!.id);
    runView.open = was;
    expect(opened).toEqual(["/p r1"]);
    expect([cards(), unseen(list())]).toEqual([[], 0]);
  });
  test("IDE-212 behind another app it is a system notification too, unless the setting is off", () => {
    const real = (globalThis as { Notification?: unknown }).Notification;
    const told: string[] = [];
    (globalThis as { Notification?: unknown }).Notification = class {
      static permission = "granted";
      constructor(title: string, o: { body: string }) {
        told.push(`${title}: ${o.body.split("\n")[1]}`);
      }
    };
    behind(false);
    send("in front");
    behind(true);
    send("`tests` failed", "failed");
    useAttention.setState({ on: false });
    send("quiet");
    useAttention.setState({ on: true });
    (globalThis as { Notification?: unknown }).Notification = real;
    expect(told).toEqual(["Night review: Tests failed"]);
  });
  test("IDE-214 one whose time was up is still counted as new, until the list is opened", () => {
    send("one");
    send("two");
    passNotice(useFlowNotices.getState().line[0]!, false);
    expect([list().map((x) => x.text), unseen(list())]).toEqual([["two", "one"], 2]);
    showNotices(true);
    expect([unseen(list()), cards()]).toEqual([0, []]);
    showNotices(false);
    send("three");
    passAll();
    expect(unseen(list())).toBe(0);
    removeNotice(list()[0]!.id);
    expect(list().map((x) => x.text)).toEqual(["two", "one"]);
  });
  test("IDE-214 the newest hundred are kept, across a restart", () => {
    for (let i = 0; i < NOTICES_KEPT + 5; i++) send(`${i}`);
    expect([list().length, list()[0]!.text, useFlowNotices.getState().line.length]).toEqual([NOTICES_KEPT, `${NOTICES_KEPT + 4}`, NOTICES_KEPT]);
  });
  test("the right-click menus: the card's, a row's, the bell's", () => {
    send("one");
    const x = list()[0]!;
    const on = { open: () => {}, close: () => {}, closeAll: () => {} };
    expect(labels(flowNoticeEntries(x, on))).toEqual(["Open run", "|", "Copy message", "|", "Ask Claude about this notification", "|", "Close", "Close all"]);
    expect(labels(flowNoticeEntries(x, { close: on.close }))).toEqual(["Copy message", "|", "Ask Claude about this notification", "|", "Close"]);
    expect(labels(notificationEntries({ ...x, chat: true }))).toEqual(["Open chat", "|", "Copy message", "|", "Ask Claude about this notification", "|", "Remove"]);
    expect(labels(notificationsAreaEntries([x], () => {}))).toEqual(["Show notifications", "|", "Notification settings…", "|", "Copy all notifications", "|", "Clear all notifications"]);
  });
});

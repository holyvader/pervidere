import { afterAll, describe, expect, test } from "bun:test";
import type { Snapshot, ThreadRecord } from "@pervidere/schema";
import { followRefresh, useAgent } from "../src/lib/agent.ts";
import { runGraph } from "../src/lib/agentLoop.ts";
import { repeatLoop } from "../src/lib/loopGraph.ts";
import { claudeWorking } from "../src/lib/watch.ts";
import { threadMenu } from "../src/components/agent/Threads.tsx";
import { switchTo } from "../src/lib/openProjects.ts";
import { closeThread, closingStops, convOf, discardThreadsOf, finishThread, isDiscarding, selectThread, threadsOfProjects, threadsWithState, useThreads } from "../src/lib/threads.ts";
import { useExplorer } from "../src/store.ts";

/*
 * B1: a conversation is saved in every path — sent before its history arrived ("Create and send"), sent
 * to a thread in the background — and the stored history never replaces a live conversation.
 */
const store = new Map<string, string>();
(globalThis as { localStorage?: unknown }).localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k), clear: () => store.clear() };
const realFetch = globalThis.fetch;
afterAll(() => void (globalThis.fetch = realFetch));

const OLD = { id: "old", startedAt: "2026-12-01T00:00:00.000Z", title: "earlier", items: [{ kind: "user", text: "earlier" }] };
const puts: { path: string; thread?: string; history: { current?: { items: unknown[] }; past: unknown[] } }[] = [];
let historyDelay = 50;
let runningNow: { root: string; thread: string }[] = [];
const finishes: { path: string; id: string; action: string }[] = [];
let finishAnswer: () => Promise<Response> = async () => new Response(JSON.stringify({ ok: true }));
const agentBodies: { thread?: string; path: string; prompt: string }[] = [];
let turnDelay = 300;
const threads: ThreadRecord[] = [
  { id: "main", rootDir: "/p", title: "Main", createdAt: "", isolated: false },
  { id: "abcd1234", rootDir: "/p", title: "T", createdAt: "", isolated: false },
  { id: "bbbb2222", rootDir: "/p", title: "U", createdAt: "", isolated: false },
  { id: "dddd4444", rootDir: "/p", title: "Iso", createdAt: "", isolated: true, dir: "/t/dddd4444/tree", branch: "pervidere/iso-dddd44" },
  { id: "eeee5555", rootDir: "/p", title: "Done", createdAt: "", isolated: true, dir: "/t/eeee5555/tree", archived: "kept" },
];
const wait = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
globalThis.fetch = (async (url: string, init?: RequestInit) => {
  const u = String(url);
  if (u.startsWith("/api/agent/history") && init?.method === "PUT") {
    puts.push(JSON.parse(String(init.body)));
    return new Response("{}");
  }
  if (u.startsWith("/api/agent/history")) {
    await wait(historyDelay);
    // every thread has an earlier conversation kept
    return new Response(JSON.stringify({ current: OLD, past: [{ ...OLD, id: "older" }] }));
  }
  if (u === "/api/agent" && !init?.method) return new Response(JSON.stringify({ running: runningNow }));
  if (u === "/api/threads/finish") {
    finishes.push(JSON.parse(String(init?.body)));
    return finishAnswer();
  }
  if (u === "/api/agent") {
    agentBodies.push(JSON.parse(String(init?.body)));
    await wait(turnDelay);
    return new Response('{"type":"text","text":"hi VERDICT: DONE"}\n{"type":"result","ok":true}\n{"type":"done"}\n');
  }
  if (u.startsWith("/api/threads")) return new Response(JSON.stringify({ threads }));
  return new Response("{}");
}) as unknown as typeof fetch;

const snap = { schemaVersion: 3, createdAt: "x", rootDir: "/p", framework: "react", stats: { files: 0, durationMs: 1, phases: {}, cacheHits: 0, types: false }, nodes: {}, edges: [] } as unknown as Snapshot;
const lastPut = (thread: string) => puts.filter((p) => (p.thread ?? "main") === thread).at(-1);

describe("conversations are saved in every path (B1)", () => {
  test("Create and send: sent before the history arrives, the conversation is saved and the earlier one kept", async () => {
    useExplorer.setState({ snapshot: snap });
    await wait(100);
    useThreads.setState((s) => ({ byProject: { ...s.byProject, "/p": { ...(s.byProject["/p"] ?? { conv: {}, unseen: {} }), list: threads, active: "main" } } }));
    selectThread("abcd1234");
    await useAgent.getState().send("first message");
    await wait(900);
    const st = useAgent.getState();
    expect(st.historyFor).toBe("/p");
    expect(st.items.some((it) => it.kind === "user" && it.text === "first message")).toBe(true);
    const put = lastPut("abcd1234");
    expect(put?.history.current?.items.some((it) => (it as { text?: string }).text === "first message")).toBe(true);
    // the conversation kept before is not lost: it goes on (as before B1), and the past is kept
    expect(put?.history.current?.items.some((it) => (it as { text?: string }).text === "earlier")).toBe(true);
    expect((put!.history.past as { id: string }[]).map((c) => c.id)).toEqual(["older"]);
  });

  test("a turn quicker than the history read: the stored conversation never replaces the live one", async () => {
    historyDelay = 400;
    turnDelay = 10;
    selectThread("bbbb2222");
    await useAgent.getState().send("quick one");
    await wait(1200);
    const st = useAgent.getState();
    expect(st.items.some((it) => it.kind === "user" && it.text === "quick one")).toBe(true);
    expect(lastPut("bbbb2222")?.history.current?.items.length).toBeGreaterThan(0);
    expect(lastPut("bbbb2222")?.history.past.length).toBe(1);
  });

  test("the history arriving under a live conversation adds to its past and never replaces it", async () => {
    historyDelay = 300;
    useExplorer.setState({ snapshot: { ...snap, rootDir: "/q" } as Snapshot });
    await wait(20);
    // something is going on in Main of /q before its history read lands
    useAgent.setState((s) => ({ items: [...s.items, { kind: "user", text: "live" }] }));
    await wait(600);
    const st = useAgent.getState();
    expect(st.items.map((it) => (it as { text?: string }).text)).toEqual(["live"]);
    expect(st.historyFor).toBe("/q");
    expect(st.past.map((c) => c.id)).toEqual(["old", "older"]);
    useExplorer.setState({ snapshot: snap });
    await wait(50);
  });

  test("a turn sent to a thread in the background never saves an empty past over its history", async () => {
    historyDelay = 30;
    turnDelay = 30;
    puts.length = 0;
    selectThread("main");
    await wait(200);
    // a thread never shown, sent to from elsewhere (the agent loop's target)
    useThreads.setState((s) => ({ byProject: { ...s.byProject, "/p": { ...s.byProject["/p"]!, list: [...threads, { id: "cccc3333", rootDir: "/p", title: "V", createdAt: "", isolated: false }] } } }));
    await useAgent.getState().send("in the back", { target: { root: "/p", thread: "cccc3333" } });
    await wait(900);
    const put = lastPut("cccc3333");
    expect(put?.history.current?.items.some((it) => (it as { text?: string }).text === "in the back")).toBe(true);
    expect(put?.history.past.length).toBe(1);
  });

  test("a switch of thread saves the conversation going away at once, not the one coming in (S7)", async () => {
    historyDelay = 10;
    selectThread("abcd1234");
    await wait(100);
    puts.length = 0;
    useAgent.setState((s) => ({ items: [...s.items, { kind: "note", text: "last words" }] }));
    selectThread("main");
    const put = lastPut("abcd1234");
    expect(put?.history.current?.items.some((it) => (it as { text?: string }).text === "last words")).toBe(true);
    await wait(800);
    // and the panel's timer never saved Main's conversation under the thread's name
    expect(puts.filter((p) => p.thread === "abcd1234").length).toBe(1);
  });

  test("the agent loop stays with the thread it started in when another is shown (S6)", async () => {
    historyDelay = 10;
    turnDelay = 150;
    selectThread("abcd1234");
    await wait(100);
    agentBodies.length = 0;
    const loop = runGraph(repeatLoop("again", { reviewer: "" }, undefined, 1), "loop task");
    await wait(30);
    selectThread("main"); // switched away while the loop's first turn runs
    await loop;
    expect(agentBodies.length).toBe(2); // the work turn, then the review
    expect(agentBodies.map((b) => b.thread)).toEqual(["abcd1234", "abcd1234"]);
    expect(useAgent.getState().items.some((it) => it.kind === "loop")).toBe(false);
    selectThread("abcd1234");
    expect(useAgent.getState().items.filter((it) => it.kind === "loop").length).toBeGreaterThan(1);
  });

  test("the file watcher holds back while Main works in the folder, not only when it's the one shown (S5)", async () => {
    turnDelay = 300;
    selectThread("abcd1234");
    await wait(50);
    const main = useAgent.getState().send("main works", { target: { root: "/p", thread: "main" } });
    await wait(100);
    expect(useAgent.getState().running).toBe(false); // the thread on screen isn't working…
    expect(claudeWorking("/p")).toBe(true); // …Main is, in the same folder
    expect(claudeWorking("/p/app")).toBe(true);
    expect(claudeWorking("/elsewhere")).toBe(false);
    await main;
    expect(claudeWorking("/p")).toBe(false);
  });

  test("another thread's turn doesn't hold the watcher back: it has no refresh events, so nothing else would show its edits", async () => {
    turnDelay = 200;
    const turn = useAgent.getState().send("thread works", { target: { root: "/p", thread: "abcd1234" } });
    await wait(80);
    expect(claudeWorking("/p")).toBe(false);
    await turn;
  });

  test("the watcher also holds back while a turn's last refresh is still being read, after its stream ended", async () => {
    expect(claudeWorking("/p")).toBe(false);
    const landing = followRefresh({ type: "refresh", file: "late.json", files: [], typed: true, ms: 0, nodeCount: 0 });
    // no turn runs any more, but its refresh hasn't reached the screen: a plain read now would wipe Claude's changes
    expect(claudeWorking("/p")).toBe(true);
    await landing;
    expect(claudeWorking("/p")).toBe(false);
  });

  test("Manage projects → Remove: the project's live threads listed, refused while Claude works, isolated ones discarded (S9)", async () => {
    runningNow = [{ root: "/p", thread: "main" }];
    const busy = await threadsOfProjects(["/p"]);
    expect(busy.running).toEqual(["/p"]);
    expect(busy.threads.map((t) => t.id)).toEqual(["abcd1234", "bbbb2222", "dddd4444"]);
    runningNow = [];
    const calm = await threadsOfProjects(["/p"]);
    expect(calm.running).toEqual([]);
    expect(await discardThreadsOf(calm.threads)).toBe(true);
    // only the isolated live one goes through Discard (the server's safe path), nothing else
    expect(finishes).toEqual([{ path: "/p", id: "dddd4444", action: "discard" }]);
  });

  test("IDE-75 a discarded thread is disabled at once and the project shows Main; refused, it is a thread again and a notice says why", async () => {
    const iso = { ...threads.find((t) => t.id === "dddd4444")!, id: "ffff6666", dir: "/t/ffff6666/tree" };
    threads.push(iso); // the server lists it too
    useThreads.setState((s) => ({ byProject: { ...s.byProject, "/p": { ...s.byProject["/p"]!, list: [...threads] } } }));
    selectThread(iso.id);
    expect(useThreads.getState().byProject["/p"]!.active).toBe(iso.id);
    let answer!: (r: Response) => void;
    finishAnswer = () => new Promise((ok) => (answer = ok));
    finishes.length = 0;
    const done = finishThread("/p", iso.id, "discard");
    // before the server answered
    const state = () => threadsWithState("/p").find((t) => t.rec.id === iso.id)!;
    expect(state()).toMatchObject({ state: "idle", discarding: true });
    expect(useThreads.getState().byProject["/p"]!.active).toBe("main");
    expect(threadMenu("/p", iso, "idle", () => {}, true)).toMatchObject([{ label: "Discarding…", disabled: true }]);
    selectThread(iso.id);
    expect(useThreads.getState().byProject["/p"]!.active).toBe("main");
    await switchTo(iso.dir);
    expect(useExplorer.getState().snapshot?.rootDir).toBe("/p");
    // asked twice, it is sent once
    expect(await finishThread("/p", iso.id, "discard")).toBe(false);
    await wait(20);
    expect(finishes).toHaveLength(1);
    const notices: string[] = [];
    const notify = useExplorer.getState().notify;
    useExplorer.setState({ notify: ((m: string) => void notices.push(m)) as unknown as typeof notify });
    answer(new Response(JSON.stringify({ error: "An assistant is working in this thread: stop it first" }), { status: 409 }));
    expect(await done).toBe(false);
    useExplorer.setState({ notify });
    expect(notices).toEqual(["The thread wasn't discarded: An assistant is working in this thread: stop it first"]);
    expect(isDiscarding("/p", iso.id)).toBe(false);
    expect(state().discarding).toBeUndefined();
    selectThread(iso.id);
    expect(useThreads.getState().byProject["/p"]!.active).toBe(iso.id);
    selectThread("main");
  });

  test("IDE-89 a closed chat leaves the strip, what it did is stopped, and its conversations are in Main's History; Main stays", async () => {
    historyDelay = 10;
    turnDelay = 5000;
    finishes.length = 0;
    // the server: a closed chat is archived in its list, a stop ends the turn
    const rec: ThreadRecord = { id: "gggg7777", rootDir: "/p", title: "Header work", createdAt: "", isolated: false };
    threads.push(rec);
    finishAnswer = async () => (threads.splice(threads.indexOf(rec), 1, { ...rec, archived: "closed" }), new Response(JSON.stringify({ ok: true })));
    useThreads.setState((s) => ({ byProject: { ...s.byProject, "/p": { ...s.byProject["/p"]!, list: [...threads] } } }));
    selectThread(rec.id);
    await wait(50);
    // its own ids: the server of this test answers every thread the same history
    useAgent.setState({ conversationId: "mine", items: [{ kind: "user", text: "tidy the header" }], past: [{ ...OLD, id: "mine-before" }] });
    expect(closingStops("/p", rec.id)).toBe(false);
    useAgent.setState({ queue: [{ id: "q", text: "then the footer" }] });
    expect(closingStops("/p", rec.id)).toBe(true);
    puts.length = 0;
    expect(await closeThread("/p", rec.id)).toBe(true);
    expect(finishes).toEqual([{ path: "/p", id: rec.id, action: "close" }]);
    expect(threadsWithState("/p").some((t) => t.rec.id === rec.id)).toBe(false);
    expect(convOf("/p", rec.id)?.queue).toBeUndefined();
    expect(useThreads.getState().byProject["/p"]!.active).toBe("main");
    // on top, under the chat's name, with the ones before it
    expect(useAgent.getState().past[0]).toMatchObject({ id: "mine", title: "Header work", items: [{ text: "tidy the header" }] });
    expect(useAgent.getState().past.map((r) => r.id)).toContain("mine-before");
    await wait(700);
    expect((lastPut("main")!.history.past as { id: string }[])[0]!.id).toBe("mine");
    // nothing that still names it opens it, and it isn't closed twice
    selectThread(rec.id);
    expect(useThreads.getState().byProject["/p"]!.active).toBe("main");
    expect(await closeThread("/p", rec.id)).toBe(false);
    expect(await closeThread("/p", "main")).toBe(false);
  });

  test("IDE-89 closed in the background, Main's History is saved even when Main's conversation is empty; refused, the chat stays", async () => {
    const rec: ThreadRecord = { id: "hhhh8888", rootDir: "/p", title: "Footer", createdAt: "", isolated: false };
    threads.push(rec); // the server lists it too
    useThreads.setState((s) => ({ byProject: { ...s.byProject, "/p": { ...s.byProject["/p"]!, list: [...threads] } } }));
    selectThread("main");
    useAgent.setState({ items: [], past: [] });
    selectThread("abcd1234");
    await wait(50);
    const notices: string[] = [];
    const notify = useExplorer.getState().notify;
    useExplorer.setState({ notify: ((m: string) => void notices.push(m)) as unknown as typeof notify });
    finishAnswer = async () => new Response(JSON.stringify({ error: "no" }), { status: 409 });
    expect(await closeThread("/p", rec.id)).toBe(false);
    useExplorer.setState({ notify });
    expect(notices).toEqual(["The chat wasn't closed: no"]);
    puts.length = 0;
    finishAnswer = async () => new Response(JSON.stringify({ ok: true }));
    expect(await closeThread("/p", rec.id)).toBe(true);
    expect(useThreads.getState().byProject["/p"]!.active).toBe("abcd1234");
    await wait(700);
    expect((lastPut("main")!.history.past as { title: string }[]).map((r) => r.title)).toContain("Footer");
  });

  test("IDE-89 the tab's menu closes a chat; Main has New conversation instead", () => {
    let closed = 0;
    const chat = { id: "abcd1234", rootDir: "/p", title: "T", createdAt: "", isolated: false };
    const menu = threadMenu("/p", chat, "idle", () => {}, false, () => void closed++);
    expect(menu).toMatchObject([{ value: "terminal", label: "Open in the terminal" }, { type: "separator" }, { value: "close", label: "Close" }]);
    (menu[2] as { onSelect: () => void }).onSelect();
    expect(closed).toBe(1);
    expect(threadMenu("/p", chat, "working", () => {}).flatMap((e) => ("value" in e ? [e.value] : []))).toEqual(["terminal", "stop", "close"]);
    expect(threadMenu("/p", { ...chat, isolated: true }, "idle", () => {}).flatMap((e) => ("value" in e ? [e.value] : []))).toEqual(["open", "terminal", "apply", "keep", "close", "discard"]);
    expect(threadMenu("/p", { ...chat, id: "main" }, "idle", () => {}).flatMap((e) => ("value" in e ? [e.value] : []))).toEqual(["terminal", "new"]);
  });
});

import { outputEntries } from "../src/components/agent/toolOutputMenu.ts";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { MenuEntry } from "@pervidere/design-system";
import type { GitStatusFile, LoopEdge, LoopGraph, LoopNode } from "@pervidere/schema";
import { itemEntries } from "../src/components/agent/conversationMenu.tsx";
import { actionEntries, stepEntries } from "../src/components/loops/loopMenu.tsx";
import { type AgentItem, threadHooks, useAgent } from "../src/lib/agent.ts";
import { answerCheckpoint, runGraph, stopLoop, useLoop } from "../src/lib/agentLoop.ts";
import { ACTION_KINDS, ACTIONS } from "../src/lib/flowActionWords.ts";
import { commitPlan, commitQuestion } from "../src/lib/flowActions.ts";
import { currentGraph, useLoopEditor } from "../src/lib/loopEditor.ts";
import { armedChip, edgeAria, loopVersion, newLoop, validateLoop } from "../src/lib/loopGraph.ts";

/* A flow's action steps: commit, push, open a pull request. */

const file = (path: string): GitStatusFile => ({ path, status: "modified", additions: 1, deletions: 0 });
const act = (d: "commit" | "push" | "request"): LoopNode => ({ id: `do-${d}`, kind: "action", label: ACTIONS[d].label, do: d, x: 0, y: 0 });
const agent = (id: string): LoopNode => ({ id, kind: "agent", label: id, agent: "", instructions: "", x: 0, y: 0 });
const end: LoopNode = { id: "end", kind: "end", label: "end", x: 0, y: 0 };
const flow = (nodes: LoopNode[], more: LoopEdge[] = []): LoopGraph => ({ ...newLoop("ship"), version: 5, start: nodes[0]!.id, nodes: [...nodes, end], edges: [...[...nodes, end].slice(1).map((n, i) => ({ id: `c${i}`, from: nodes[i]!.id, to: n.id, when: nodes[i]!.kind === "action" ? ("pass" as const) : ("always" as const) })), ...more] });
const labels = (es: MenuEntry[]) => es.map((e) => (e.type === "separator" ? "|" : String((e as { label: unknown }).label)));

test("in the editor: fixed, may be the start, its words and version", () => {
  const ed = () => useLoopEditor.getState();
  ed().openLoop("/p", newLoop("actions-editor"));
  const id = ed().addStep("do:commit")!;
  expect(currentGraph(ed())).toMatchObject({ start: id, nodes: [{ kind: "action", do: "commit", label: "Commit changes" }] });
  expect(labels(stepEntries(id))).toEqual(["Show", "Set as start", "|", "Copy name", "|", "Ask Claude to change this…", "|", "Remove step"]);
  expect(labels(actionEntries())).toEqual(ACTION_KINDS.map((k) => ACTIONS[k].label));
  ed().close();
  const g = flow([act("commit"), act("push")]);
  expect(validateLoop(g)).toEqual([]);
  expect(loopVersion(g)).toBe(5);
  expect(edgeAria(g, g.edges[0]!)).toBe("Commit changes to Push branch, if done");
  expect(armedChip(g, "edit")).toContain("does: Commit changes");
});

test("what isn't surely the flow's own is named first in the question", () => {
  const p = commitPlan([file("a.ts"), file("b.ts"), file("c.ts")], new Set(["b.ts"]), ["a.ts", "b.ts"]);
  expect(p.others).toEqual(["b.ts", "c.ts"]);
  expect(commitQuestion(p, "Fix", "main")).toBe("Commit 3 files on main?\n- b.ts (not changed by this flow's steps)\n- c.ts (not changed by this flow's steps)\n- a.ts\n\nMessage:\nFix");
  const many = commitPlan(Array.from({ length: 15 }, (_, i) => file(`f${i}.ts`)), new Set(), ["f0.ts"]);
  expect(commitQuestion(many, "Fix")).toContain("- and 3 more (2 not changed by this flow's steps)");
});

const KEY = { root: "/fa", thread: "main" };
const real = { fetch: globalThis.fetch, key: threadHooks.key, send: useAgent.getState().send };
let files: GitStatusFile[];
let posts: { route: string; body: Record<string, unknown> }[];
let sent: string[];
let work: (() => void) | undefined;
let refuse: Record<string, string>;
let pushed: boolean;
const S = "a".repeat(40);
const items = () => threadHooks.get(KEY.root, KEY.thread).items;
const cards = () => items().filter((i): i is Extract<AgentItem, { kind: "checkpoint" }> => i.kind === "checkpoint");
const last = () => items().at(-1) as Extract<AgentItem, { kind: "loop" }>;
const did = () => posts.filter((p) => p.body.check !== true && p.route !== "commit-message").map((p) => p.route);
/** Answers the next card once it's there. */
async function answer(yes: boolean, text = "") {
  for (let i = 0; i < 200 && !useLoop.getState().checkpoint; i++) await new Promise((r) => setTimeout(r, 5));
  answerCheckpoint(useLoop.getState().checkpoint!, yes, text);
}

test("the question's right-click menu answers it too; a checkpoint's own has no way to ask for changes without a comment", () => {
  const card = (yes?: string): AgentItem => ({ kind: "checkpoint", id: "x", step: "s", text: "t", state: "waiting", ...(yes ? { yes } : {}) });
  expect(labels(itemEntries(card("Push"), false)).slice(0, 2)).toEqual(["Push", "Don't"]);
  expect(labels(itemEntries(card(), false))).toContain("Approve");
  expect(labels(itemEntries(card(), false))).not.toContain("Don't");
  expect(labels(itemEntries({ ...card("Push"), state: "approved" } as AgentItem, false))).not.toContain("Push");
});

describe("in a run", () => {
  beforeEach(() => {
    files = [];
    posts = [];
    sent = [];
    refuse = {};
    pushed = false;
    work = undefined;
    threadHooks.key = () => KEY;
    threadHooks.update(KEY.root, KEY.thread, () => ({ items: [], running: false, changed: [] }));
    useLoop.setState({ running: false, stopRequested: false, checkpoint: undefined });
    globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
      const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
      if (url.startsWith("/api/git/status")) return json({ repo: null, against: "head", files });
      if (url.startsWith("/api/git/moves")) return json({ now: 1, branch: "feature", remoteName: "origin", branches: [], head: [{ sha: S, at: 1, what: "commit: x", subject: "x" }], remote: pushed ? [{ sha: S, at: 1, what: "update by push", subject: "x" }] : [] });
      if (init.method === "POST" && url.startsWith("/api/git/")) {
        const route = url.slice("/api/git/".length);
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        posts.push({ route, body });
        if (refuse[route]) return json({ error: refuse[route] }, 400);
        if (route === "commit-message") return json({ message: "Pay at once\n\nWhy" });
        if (route === "commit-files") return ((files = []), json({ sha: S, branch: "feature", files: (body.files as unknown[]).length }));
        if (route === "push") return json({ branch: "feature", remote: "origin", upstream: "origin/feature", created: true });
        if (route === "open-request") return json(body.check ? { provider: "github", head: "feature", base: "main", title: "Pay at once", body: "Why", commits: 1 } : { number: 7, url: "https://x/7" });
      }
      return json({}, 404);
    }) as unknown as typeof fetch;
    useAgent.setState({ send: async (text: string) => (sent.push(text), work?.(), { ok: true, stopped: false, lastText: "done" }) } as never);
  });
  afterEach(() => {
    globalThis.fetch = real.fetch;
    threadHooks.key = real.key;
    useAgent.setState({ send: real.send, loopAt: undefined, loopRun: undefined });
  });
  const edits = (...paths: string[]) => {
    files = [...files, ...paths.map(file)];
    threadHooks.update(KEY.root, KEY.thread, (s) => ({ changed: [...s.changed, ...paths] }));
  };

  test("IDE-15 the flow's own changes are committed at once; push and the request each ask first", async () => {
    work = () => edits("a.ts");
    const done = runGraph(flow([agent("dev"), act("commit"), act("push"), act("request")]), "task");
    await answer(true);
    expect(did()).toEqual(["commit-files"]);
    expect(cards()[0]).toMatchObject({ yes: "Push", text: "Push feature to origin?\nIts newest commit: x" });
    await new Promise((r) => setTimeout(r, 20));
    await answer(true);
    await done;
    expect(did()).toEqual(["commit-files", "push", "open-request"]);
    expect(cards().map((c) => c.yes)).toEqual(["Push", "Open PR"]);
    expect(last()).toMatchObject({ phase: "passed" });
  });
  test("IDE-15 a file that was changed before the flow is only committed after a yes", async () => {
    files = [file("mine.ts")];
    work = () => edits("a.ts");
    const done = runGraph(flow([agent("dev"), act("commit")]), "task");
    await answer(false, "not that one");
    await done;
    expect(cards()[0]!.text).toContain("- mine.ts (not changed by this flow's steps)");
    expect(did()).toEqual([]);
    expect(last()).toMatchObject({ phase: "stopped" });
  });
  test("no, or a failure, takes the 'if not' connection, and the next step knows why", async () => {
    work = () => (sent.length === 1 ? edits("a.ts") : undefined);
    refuse["commit-files"] = "A git hook stopped the commit:\nlint";
    await runGraph(flow([agent("dev"), act("commit")], [{ id: "x", from: "do-commit", to: "dev", when: "fail", max: 1 }]), "task");
    expect(sent).toHaveLength(2);
    expect(sent[1]).toContain('From the previous step, "Commit changes" (failed):\nIt wasn\'t done: A git hook stopped the commit:\nlint');
  });
  test("IDE-125 a hook's words are shown under the line that says it, and the end says what is missing", async () => {
    work = () => edits("a.ts");
    refuse["commit-files"] = "A git hook stopped the commit:\neslint: a.ts\n  1 error";
    await runGraph(flow([agent("dev"), act("commit")]), "task");
    const at = items().findIndex((i) => i.kind === "loop" && i.detail === "A git hook stopped the commit");
    expect(items()[at + 1]).toEqual({ kind: "note", text: "eslint: a.ts\n  1 error", output: true });
    expect(last()).toMatchObject({ phase: "stopped", detail: `Flow ended at "Commit changes": it wasn't done, and no "if not" connection says what comes next` });
    refuse["commit-files"] = "Couldn't commit: checking\na.ts is broken";
    const again = runGraph(flow([act("commit")]), "task");
    await answer(true);
    await again;
    expect(items().some((i) => i.kind === "loop" && i.detail === "Couldn't commit")).toBe(true);
    expect(items().some((i) => i.kind === "note" && i.text === "checking\na.ts is broken")).toBe(true);
    expect(outputEntries("x").map((e) => e.label)).toEqual(["Copy output"]);
  });
  test("nothing to commit isn't done; a branch that is there already is pushed without asking", async () => {
    await runGraph(flow([act("commit")]), "task");
    expect(items().some((i) => i.kind === "loop" && i.detail === "nothing to commit")).toBe(true);
    pushed = true;
    await runGraph(flow([act("push")]), "task");
    expect(cards()).toEqual([]);
    expect(did()).toEqual([]);
    expect(last()).toMatchObject({ phase: "passed" });
  });
  test("Stop flow at the question does nothing", async () => {
    const done = runGraph(flow([act("push")]), "task");
    for (let i = 0; i < 100 && !useLoop.getState().checkpoint; i++) await new Promise((r) => setTimeout(r, 5));
    stopLoop();
    await done;
    expect(did()).toEqual([]);
    expect(last()).toMatchObject({ phase: "stopped", detail: "Flow stopped" });
  });
});

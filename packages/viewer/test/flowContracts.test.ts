import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { MenuEntry } from "@pervidere/design-system";
import type { LoopEdge, LoopGraph, LoopNode } from "@pervidere/schema";
import type { ContractsCheck } from "@pervidere/schema/contracts";
import { stepEntries } from "../src/components/loops/loopMenu.tsx";
import { type AgentItem, threadHooks, useAgent } from "../src/lib/agent.ts";
import { runGraph, useLoop } from "../src/lib/agentLoop.ts";
import { CONTRACTS_LABEL, currentGraph, useLoopEditor } from "../src/lib/loopEditor.ts";
import { edgeAria, loopVersion, newLoop, nodeAria, secondLine, stepPrompt, validateLoop } from "../src/lib/loopGraph.ts";
import { TEMPLATES } from "../src/lib/loopTemplates.ts";

/* The contracts step of a flow: the app's own, its result picks the next step. */

const dev: LoopNode = { id: "dev", kind: "agent", label: "dev", agent: "", instructions: "Do it", x: 0, y: 0 };
const contracts: LoopNode = { id: "contracts", kind: "contracts", label: "Contracts", x: 0, y: 0 };
const end: LoopNode = { id: "end", kind: "end", label: "end", x: 0, y: 0 };
const edge = (from: string, to: string, when: LoopEdge["when"] = "always"): LoopEdge => ({ id: `${from}-${to}`, from, to, when });
const flow = (): LoopGraph => ({ ...newLoop("keep"), start: "dev", max: 3, nodes: [dev, contracts, end], edges: [edge("dev", "contracts"), edge("contracts", "end", "pass"), edge("contracts", "dev", "fail")] });
const labels = (es: MenuEntry[]) => es.map((e) => (e.type === "separator" ? "|" : String((e as { label: unknown }).label)));

describe("IDE-13 the contracts step in the editor", () => {
  test("added with a fixed name, never the start; its menu has no Edit and no Set as start", () => {
    const ed = () => useLoopEditor.getState();
    ed().openLoop("/p", newLoop("x"));
    const id = ed().addStep("contracts")!;
    expect(currentGraph(ed())).toMatchObject({ start: "", nodes: [{ id, kind: "contracts", label: CONTRACTS_LABEL }] });
    ed().setStart(id);
    expect(currentGraph(ed())!.start).toBe("");
    expect(labels(stepEntries(id))).toEqual(["Show", "|", "Copy name", "|", "Remove step"]);
    ed().close();
  });
  test("words, the version it needs, and what keeps it from running", () => {
    const g = flow();
    expect(loopVersion(g)).toBe(4);
    expect(secondLine(contracts)).toBe("Do they still hold?");
    expect(nodeAria(g, contracts)).toBe("Contracts, do they still hold. Goes to end if held, dev if broken.");
    expect(edgeAria(g, g.edges[2]!)).toBe("Contracts to dev, if broken");
    expect(validateLoop(g, { contracts: true })).toEqual([]);
    expect(validateLoop(g, { contracts: false }).map((p) => p.message)).toEqual(["This project has no contracts yet: a folder gets one in the Contracts view."]);
    expect(validateLoop({ ...g, start: "contracts" }).map((p) => p.message)).toContain("The start can't be the contracts: nothing has changed yet.");
  });
  test("the template is ready to run", () => {
    const g = TEMPLATES.find((t) => t.id === "contracts")!.make("mine", []);
    expect(validateLoop(g, { agents: [], scripts: [], contracts: true })).toEqual([]);
    expect(g.version).toBe(loopVersion(g));
  });
  test("the next step gets the start of a long list, where it says what to do", () => {
    const p = stepPrompt(flow(), dev as Extract<LoopNode, { kind: "agent" }>, { visit: 2, task: "t", taken: {}, notes: [], written: [], changed: [], prev: { label: "Contracts", kind: "contracts", outcome: "failed", text: `Fix these.${"x".repeat(9000)}` } });
    expect(p).toContain('From the previous step, "Contracts" (failed):\nFix these.');
  });
});

const KEY = { root: "/fc", thread: "main" };
const real = { fetch: globalThis.fetch, key: threadHooks.key, send: useAgent.getState().send };
/** One import rule; `broken` says what each check of the project finds. */
const answer = (broken: boolean, n: number, folders = true): ContractsCheck => ({
  info: { root: KEY.root, scanned: 1, problems: [], changedAt: {}, folders: folders ? [{ dir: "src", files: [{ file: "src/.contracts/c.md", title: "C", lines: [{ id: "PAY-R1", section: "rules", text: "stays out", line: 3, endLine: 3, tests: [], checks: [{ kind: "outside", files: ["s.ts"] }], imports: { seen: 1, violations: broken ? [{ from: "src/ui/a.ts", line: 2, to: "src/s.ts" }] : [] } }] }], concepts: [], skills: [], exempt: [] }] : [] },
  texts: folders ? { "src/.contracts/c.md": "PAY-R1 stays out" } : {},
  stamp: String(n),
}) as unknown as ContractsCheck;
/** Runs `flow()`: what each check answers (the first is the one before the flow), and what was sent to Claude. */
async function run(checks: (ContractsCheck | "fails" | "hangs")[], g = flow()) {
  const sent: string[] = [];
  let n = 0;
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    if (url === "/api/contracts/check") {
      const c = checks[Math.min(n++, checks.length - 1)]!;
      if (c === "fails") return new Response(JSON.stringify({ error: "no scan yet" }), { status: 500 });
      if (c === "hangs") return new Promise((_, no) => init.signal?.addEventListener("abort", () => no(new DOMException("Aborted", "AbortError"))));
      return new Response(JSON.stringify(c));
    }
    if (url.startsWith("/api/tests/state")) return new Response(JSON.stringify({ runs: [], results: [], fileResults: [] }));
    return new Response("{}", { status: 404 });
  }) as unknown as typeof fetch;
  useAgent.setState({ send: async (text: string) => (sent.push(text), { ok: true, stopped: false, lastText: "done" }) } as never);
  await runGraph(g, "task");
  const items = threadHooks.get(KEY.root, KEY.thread).items;
  const last = items.at(-1) as Extract<AgentItem, { kind: "loop" }>;
  return { sent, items, last, cards: items.filter((it) => it.kind === "contracts") };
}

describe("IDE-13 a flow with a contracts step", () => {
  beforeEach(() => {
    threadHooks.key = () => KEY;
    threadHooks.update(KEY.root, KEY.thread, () => ({ items: [], running: false, changed: [] }));
    useLoop.setState({ running: false, stopRequested: false });
  });
  afterEach(() => {
    globalThis.fetch = real.fetch;
    threadHooks.key = real.key;
    useAgent.setState({ send: real.send, loopAt: undefined, loopRun: undefined });
  });
  test("a broken line takes the broken connection, with what to fix; once it holds, the other one", async () => {
    const { sent, last, cards } = await run([answer(false, 0), answer(true, 1), answer(false, 2)]);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toContain("PAY-R1 stays out");
    expect(sent[1]).toContain("Don't edit a contract");
    expect(cards).toHaveLength(2);
    expect(last).toMatchObject({ phase: "passed" });
  });
  test("broken with no connection for it: the flow ends as failed, never as passed", async () => {
    const g = flow();
    const { last } = await run([answer(false, 0), answer(true, 1)], { ...g, edges: g.edges.filter((e) => e.when !== "fail") });
    expect(last).toMatchObject({ phase: "stopped" });
    expect(last.detail).toContain("no connection says what comes next");
  });
  test("a check that can't run stops the flow and says why: it doesn't count as held", async () => {
    const { sent, last } = await run([answer(false, 0), "fails"]);
    expect(sent).toHaveLength(1);
    expect(last).toMatchObject({ phase: "stopped", detail: "Flow stopped: the contracts couldn't be checked. no scan yet" });
  });
  test("contracts that can't be read before the flow, or none at all: nothing starts", async () => {
    const unread = await run(["fails"]);
    expect(unread.sent).toEqual([]);
    expect(unread.last).toMatchObject({ kind: "note", text: `Can't run the flow "keep": the contracts couldn't be read: no scan yet` });
    const none = await run([answer(false, 0, false)]);
    expect(none.sent).toEqual([]);
    expect(none.last).toMatchObject({ kind: "note", text: `Can't run the flow "keep": this project has no contracts` });
    expect(useLoop.getState().running).toBe(false);
  });
  test("Stop flow ends a check that is still running", async () => {
    const done = run([answer(false, 0), "hangs"]);
    await new Promise((r) => setTimeout(r, 30));
    expect(useLoop.getState().running).toBe(true);
    useLoop.setState({ stopRequested: true });
    expect((await done).last).toMatchObject({ phase: "stopped", detail: "Flow stopped" });
    expect(threadHooks.get(KEY.root, KEY.thread).checking).toBeUndefined();
  });
});

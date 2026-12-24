import { afterEach, describe, expect, test } from "bun:test";
import type { MenuEntry } from "@pervidere/design-system";
import type { ProofState } from "@pervidere/schema/contracts";
import { commitContractsMenu } from "../src/components/git/commitMenus.tsx";
import { type AgentItem, type AgentState, guardHooks, useAgent } from "../src/lib/agent.ts";
import { commitContracts } from "../src/lib/commitContracts.ts";
import { useContracts } from "../src/lib/contracts.ts";
import "../src/lib/contractsGuard.ts";
import { failedCheck } from "../src/lib/contractsTurn.ts";
import { feedBubbles } from "../src/lib/liteBubbles.ts";
import type { FolderView, LineView } from "../src/lib/contractsView.ts";

/* When the app speaks up about contracts by itself: in the Commit window, and when a turn's check couldn't run. */

const line = (id: string, state: ProofState, old?: true): LineView => ({ key: `.contracts/r.md#${id}`, file: ".contracts/r.md", line: { id, text: `says ${id}`, line: 1, endLine: 1, section: "always", tests: [{ id, file: "a.test.ts", titles: [id] }] } as unknown as LineView["line"], proof: { state, tests: state === "broken" ? [{ test: { id, file: "a.test.ts", titles: [id] }, state: "failed", ...(old ? { old } : {}) }] : [], violations: [] }, state });
const views = (...lines: LineView[]): FolderView[] => [{ folder: {} as FolderView["folder"], files: [{ file: {} as FolderView["files"][0]["file"], lines }], inherited: [], counts: {} }];

describe("IDE-12 the Commit window's line about contracts", () => {
  test("nothing to say: no contracts, or they hold or were never run", () => {
    expect(commitContracts([])).toBeUndefined();
    expect(commitContracts(views(line("A-1", "tested"), line("A-2", "checked"), line("A-3", "known"), line("A-4", "notrun")))).toBeUndefined();
  });
  test("broken before anything else, named; then not tested since the code changed; then unread", () => {
    expect(commitContracts(views(line("A-1", "broken"), line("A-2", "outdated")))).toMatchObject({ kind: "broken", text: "1 contract line is broken: A-1" });
    expect(commitContracts(views(...["1", "2", "3", "4"].map((x) => line(`A-${x}`, "broken"))))!.text).toBe("4 contract lines are broken: A-1, A-2, A-3 and 1 more");
    expect(commitContracts(views(line("A-1", "tested"), line("A-2", "outdated")))).toMatchObject({ kind: "stale", text: "1 contract line not tested since the code changed" });
    expect(commitContracts(views(line("A-1", "tested")), "boom")).toMatchObject({ kind: "unread", text: "The contracts couldn't be checked: boom" });
  });
  test("a failure from before the last change is a line to test again, not a broken one", () => {
    expect(commitContracts(views(line("A-1", "broken", true)))).toMatchObject({ kind: "stale", lines: [{ state: "broken" }] });
  });
  test("its menu; asking for a fix only for broken lines", () => {
    const labels = (es: MenuEntry[]) => es.map((e) => (e.type === "separator" ? "|" : String((e as { label?: unknown }).label)));
    const act = { show() {}, run() {}, again() {}, running: false };
    expect(labels(commitContractsMenu(commitContracts(views(line("A-1", "broken")))!, act))).toEqual(["Show in Contracts", "|", "Run their tests", "Check again", "|", "Copy", "|", "Ask Claude to fix"]);
    expect(labels(commitContractsMenu(commitContracts([], "boom")!, act))).toEqual(["Show in Contracts", "|", "Check again", "|", "Copy"]);
  });
});

describe("IDE-11 a check that can't start", () => {
  const real = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = real;
    useContracts.setState({ root: undefined, info: undefined });
  });
  const begin = async (signal = new AbortController().signal) => {
    let items: AgentItem[] = [];
    const guard = await guardHooks.start!({ key: { root: "/p", thread: "main" }, text: "hi", refs: [], onScreen: false, signal, cur: () => ({ ...useAgent.getState(), items }), apply: (fn) => (items = fn({ ...useAgent.getState(), items } as AgentState).items ?? items) });
    return { guard, items };
  };
  test("the message still goes, and the conversation says nobody watches the contracts", async () => {
    globalThis.fetch = (async () => new Response(JSON.stringify({ error: "disk on fire" }), { status: 500 })) as unknown as typeof fetch;
    const { guard, items } = await begin();
    expect(guard).toBeUndefined();
    expect(items).toMatchObject([{ kind: "contracts", failed: { when: "before", why: expect.stringContaining("disk on fire") } }]);
  });
  test("in lite mode the warning stays through the reply, until you write again", () => {
    const say = (text: string): AgentItem => ({ kind: "text", text });
    const items: AgentItem[] = [{ kind: "user", text: "hi" }, failedCheck("before", "disk on fire"), say("Working on it"), say("All done"), { kind: "end", ok: true }];
    const kept = (list: AgentItem[]) => feedBubbles({ conv: "c", seen: 0, bubbles: [] }, "c", list).bubbles.filter((b) => b.sticky && !b.leaving).map((b) => b.index);
    expect(kept(items)).toEqual([1, 3]);
    expect(kept([...items, { kind: "user", text: "ok" }])).toEqual([]);
  });
  test("silent in a project known to have none, and when you stopped it", async () => {
    globalThis.fetch = (async () => new Response("{}", { status: 500 })) as unknown as typeof fetch;
    const stop = new AbortController();
    stop.abort();
    expect((await begin(stop.signal)).items).toEqual([]);
    useContracts.setState({ root: "/p", info: { root: "/p", folders: [], problems: [], changedAt: {}, scanned: 0 } });
    expect((await begin()).items).toEqual([]);
  });
});

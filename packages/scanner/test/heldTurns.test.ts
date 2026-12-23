import type { AgentEvent } from "@pervidere/schema";
import { describe, expect, test } from "bun:test";
import { attachTurn, heldTurns, streamTurn, turnIdOf } from "../src/heldTurns.ts";

/** A page's stream, and a turn whose events the test sends. */
const page = () => {
  const got: string[] = [];
  const s = { got, ended: false, lines: 0, write: (l: string) => void (s.lines++, l.trim() && got.push((JSON.parse(l) as { text: string }).text)), end: () => void (s.ended = true) };
  return s;
};
function turn(id: string | undefined, graceMs?: number) {
  let emit!: (e: AgentEvent) => void;
  let finish!: () => void;
  let signal!: AbortSignal;
  const first = page();
  const gone = streamTurn({ id, root: "/p", sink: first, graceMs, run: (e, s) => ((emit = e), (signal = s), new Promise<void>((ok) => (finish = ok))) });
  return { first, gone, say: (text: string) => emit({ type: "text", text }), finish: async () => (finish(), await Bun.sleep(0)), stopped: () => signal.aborted };
}
const mine = (id: string) => heldTurns().find((t) => t.id === id);

describe("turns that outlive their page", () => {
  test("a reloaded page gets what it missed, then the rest live", async () => {
    const t = turn("turn-0001");
    t.say("a");
    t.say("b");
    expect(mine("turn-0001")).toEqual({ id: "turn-0001", root: "/p", thread: "main", attached: true });
    expect(attachTurn("turn-0001", 0, page())).toBeUndefined(); // the page still has it
    t.gone();
    expect(mine("turn-0001")?.attached).toBeUndefined();
    t.say("c");
    const back = page();
    expect(attachTurn("turn-0001", 1, back)).toBeDefined();
    expect(back.lines).toBe(3); // the empty one opens the response
    t.gone(); // the old page's close, late: not the new one's
    t.say("d");
    expect(back.got).toEqual(["b", "c", "d"]);
    expect(t.first.got).toEqual(["a", "b"]);
    expect(t.stopped()).toBe(false);
    await t.finish();
    expect(back.ended).toBe(true);
    expect(mine("turn-0001")).toBeUndefined();
  });

  test("one that ended meanwhile is still told", async () => {
    const t = turn("turn-0002");
    t.gone();
    t.say("end");
    await t.finish();
    const back = page();
    attachTurn("turn-0002", 0, back);
    expect([back.got, back.ended]).toEqual([["end"], true]);
    expect(attachTurn("turn-0002", 0, page())).toBeUndefined();
  });

  test("nobody back in time: stopped", async () => {
    const t = turn("turn-0003", 10);
    t.gone();
    expect(t.stopped()).toBe(false);
    await Bun.sleep(40);
    expect(t.stopped()).toBe(true);
    expect(mine("turn-0003")).toBeUndefined();
  });

  test("without an id it ends with its page", () => {
    const t = turn(undefined);
    t.say("a");
    t.gone();
    t.say("b");
    expect(t.stopped()).toBe(true);
    expect(t.first.got).toEqual(["a"]);
  });

  test("ids: a plain one that isn't running", async () => {
    expect(turnIdOf({ turn: "0b1c-4d5e-aaaa" })).toBe("0b1c-4d5e-aaaa");
    for (const bad of [undefined, null, {}, { turn: 3 }, { turn: "a b c d e f" }, { turn: "short" }]) expect(turnIdOf(bad)).toBeUndefined();
    const t = turn("turn-0004");
    expect(turnIdOf({ turn: "turn-0004" })).toBeUndefined();
    await t.finish();
  });
});

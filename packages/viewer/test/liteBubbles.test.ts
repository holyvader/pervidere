import { describe, expect, test } from "bun:test";
import type { MenuEntry } from "@pervidere/design-system";
import { liteBubbleMenu, liteMenu } from "../src/components/agent/liteMenu.tsx";
import { type AgentItem, type Lane, useAgent } from "../src/lib/agent.ts";
import { bubbleLife, feedBubbles, type LiteFeed, openQuestion, shortAnswer, trimBubbles } from "../src/lib/liteBubbles.ts";

/* Claude's lite mode: which bubbles float over the editor, what they say, and their menus. */

const you = (text: string): AgentItem => ({ kind: "user", text });
const says = (text: string): AgentItem => ({ kind: "text", text });
const end: AgentItem = { kind: "end", ok: true };
const start = (items: AgentItem[] = []): LiteFeed => ({ conv: "c", seen: items.length, bubbles: [] });
const shown = (f: LiteFeed) => f.bubbles.filter((b) => !b.leaving).map((b) => `${b.index}${b.sticky ? "!" : ""}`);

describe("feedBubbles", () => {
  test("what's added shows; what was there before, or in another conversation, doesn't", () => {
    const old = [you("a"), says("b")];
    const f = feedBubbles(start(old), "c", [...old, you("new")]);
    expect(f.bubbles).toEqual([{ key: "c:2", index: 2, side: "you", sticky: false }]);
    expect(feedBubbles(f, "d", old)).toEqual({ conv: "d", seen: 2, bubbles: [] });
    expect(feedBubbles(f, "c", [...old, you("new")])).toBe(f); // nothing new: the same object
  });
  test("a fourth pushes out the oldest, keys stay the items' own", () => {
    const f = feedBubbles(start(), "c", [you("1"), says("2"), says("3"), says("4")]);
    expect(shown(f)).toEqual(["1", "2", "3"]);
    expect(f.bubbles[0]).toMatchObject({ key: "c:0", leaving: true });
  });
  test("tool steps get none; Claude's last message stays, until the conversation goes on", () => {
    const tool: AgentItem = { kind: "tool", id: "t", name: "Bash", summary: "x", status: "done" };
    const one = [you("go"), says("first"), tool, says("last"), end];
    let f = feedBubbles(start(), "c", one);
    expect(shown(f)).toEqual(["0", "1", "3!"]);
    f = feedBubbles(f, "c", [...one, you("more")]);
    expect(shown(f)).toEqual(["1", "3", "5"]);
    f = feedBubbles(f, "c", [...one, you("more"), says("ok")]);
    expect(shown(f)).toEqual(["3", "5", "6"]);
  });
  test("an error or a plan left open goes too once you write", () => {
    const plan = { kind: "plan", id: "p", text: "1. a" } as unknown as AgentItem;
    for (const it of [plan, { kind: "error", text: "no" } as AgentItem]) {
      const f = feedBubbles(start(), "c", [it]);
      expect(shown(f)).toEqual(["0!"]);
      expect(shown(feedBubbles(f, "c", [it, you("next")]))).toEqual(["0", "1"]);
    }
  });
  test("the last message comes back when it had faded before the turn ended", () => {
    const f = feedBubbles({ conv: "c", seen: 2, bubbles: [] }, "c", [you("go"), says("done"), end]);
    expect(shown(f)).toEqual(["1!"]);
  });
  test("a turn that failed or said nothing says so; a stopped one only for a moment", () => {
    expect(shown(feedBubbles(start(), "c", [you("a"), { kind: "end", ok: false, text: "limit" }]))).toEqual(["0", "1!"]);
    expect(shown(feedBubbles(start(), "c", [you("a"), end]))).toEqual(["0", "1!"]);
    expect(shown(feedBubbles(start(), "c", [you("a"), { kind: "end", ok: false, stopped: true }]))).toEqual(["0", "1"]);
  });
});

test("trimBubbles: one that stays goes only when nothing older can", () => {
  const b = (index: number, sticky = false) => ({ key: String(index), index, side: "claude" as const, sticky });
  const left = (xs: ReturnType<typeof trimBubbles>) => xs.filter((x) => !x.leaving).map((x) => x.index);
  expect(left(trimBubbles([b(0, true), b(1), b(2), b(3)]))).toEqual([0, 2, 3]);
  expect(left(trimBubbles([b(0, true), b(1)], 1))).toEqual([1]);
});

test("openQuestion: the conversation's own, then a parallel step's with its name", () => {
  const q: AgentItem = { kind: "permission", id: "p", tool: "Bash", summary: "", input: "ls", state: "waiting" };
  expect(openQuestion([you("a"), { ...q, state: "allowed" }])).toBeUndefined();
  expect(openQuestion([q])).toEqual({ item: q });
  expect(openQuestion([], { "x/r1": { label: "r1", items: [q] } as unknown as Lane })).toEqual({ item: q, who: "r1" });
});

test("shortAnswer: the first section, and whether there's more", () => {
  expect(shortAnswer("Done.")).toMatchObject({ cut: false, blocks: [{ kind: "p" }] });
  expect(shortAnswer("Done.\n\n## Next\n\n- a")).toMatchObject({ cut: true, blocks: [{ text: "Done." }] });
  expect(shortAnswer("Left:\n\n- a\n- b\n- c\n- d\n- e").blocks[1]).toMatchObject({ items: ["a", "b", "c", "d"] });
  expect(shortAnswer("See:\n\n```\ncode\n```")).toMatchObject({ cut: true, blocks: [{ kind: "p" }] });
});

test("bubbleLife grows with the text, up to 12 s", () => {
  expect([bubbleLife(0), bubbleLife(100), bubbleLife(5000)]).toEqual([4000, 7500, 12_000]);
});

describe("menus", () => {
  const labels = (es: MenuEntry[]) => es.map((e) => (e.type === "separator" ? "|" : String(e.label)));
  test("the box: the full conversation · mode, new conversation · Stop while Claude works", () => {
    useAgent.setState({ items: [you("a")] });
    expect(labels(liteMenu({ busy: false, looping: false }))).toEqual(["Open the full conversation", "|", "Mode", "New conversation"]);
    expect(labels(liteMenu({ busy: true, looping: true })).at(-1)).toBe("Stop flow");
  });
  test("a bubble: the full conversation · the message's own · Close last", () => {
    const es = labels(liteBubbleMenu(says("hi"), () => {}));
    expect(es[0]).toBe("Open the full conversation");
    expect(es).toContain("Copy message");
    expect(es.at(-1)).toBe("Close");
  });
});

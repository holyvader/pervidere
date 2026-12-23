import { describe, expect, test } from "bun:test";
import { type AgentItem, EMPTY_CONVERSATION, fromRecord, fromRunningRecord, toRecord } from "../src/lib/agent.ts";
import { waitingOn } from "../src/lib/attention.ts";

const user: AgentItem = { kind: "user", text: "go" };
const asks = (over: object = {}): AgentItem => ({ kind: "permission", id: "p1", tool: "Bash", summary: "rm secret", input: "rm secret", state: "waiting", ...over }) as AgentItem;
const conv = (...items: AgentItem[]) => ({ items, lanes: undefined });

describe("what a conversation waits for", () => {
  test("a question's words; never a command", () => {
    expect(waitingOn(conv(user, asks({ tool: "AskUserQuestion", questions: [{ question: "which layout?", options: [] }] })), true, true)).toEqual({ id: "p1", text: "Which layout?" });
    expect(waitingOn(conv(user, asks()), true, true)).toEqual({ id: "p1", text: "Wants to use Bash" });
    expect(waitingOn(conv(user, asks({ state: "allowed" })), true, true)).toBeUndefined();
  });
  test("a parallel step's question", () => {
    expect(waitingOn({ items: [user], lanes: { "a/b": { items: [asks()], draft: "", state: "working", label: "b" } } }, true, true)?.id).toBe("p1");
  });
  test("a plan: when its turn just ended, not one from before", () => {
    const c = conv(user, { kind: "plan", id: "pl", text: "1." }, { kind: "end", ok: true, plan: true });
    expect(waitingOn(c, false, true)?.id).toBe("pl");
    expect(waitingOn(c, false, false)).toBeUndefined();
    expect(waitingOn(c, true, true)).toBeUndefined();
    expect(waitingOn(conv(...c.items, user), false, true)).toBeUndefined();
  });
});

describe("a conversation kept while its turn ran", () => {
  const kept = toRecord({ ...EMPTY_CONVERSATION, conversationId: "c", items: [user, asks()], draft: "I am wri", turn: { id: "turn-0001", seen: 7 } });
  test("taken back: the question waits, the text goes on", () => {
    expect(kept.turn).toEqual({ id: "turn-0001", seen: 7, draft: true });
    expect(fromRunningRecord({ ...kept, turn: kept.turn! })).toMatchObject({ items: [user, { state: "waiting" }], draft: "I am wri", turn: { id: "turn-0001", seen: 7 } });
  });
  test("its turn is gone: settled, as text", () => {
    const back = fromRecord(kept);
    expect(back.items.map((i) => (i.kind === "permission" ? i.state : i.kind))).toEqual(["user", "denied", "text"]);
    expect("turn" in back).toBe(false);
  });
});

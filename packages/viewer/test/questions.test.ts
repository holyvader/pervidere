import { expect, test } from "bun:test";
import type { AgentQuestion } from "@pervidere/schema";
import { itemEntries } from "../src/components/agent/conversationMenu.tsx";
import { reduceAgent } from "../src/lib/agent.ts";
import { conversationEntries } from "../src/lib/conversationGroups.ts";
import { answered, answerMessage, asksText, emptyDraft, type PermissionItem, pick, replyable, typeIn } from "../src/lib/questions.ts";

const q = (over: Partial<AgentQuestion> = {}): AgentQuestion => ({ id: "0", header: "", question: "Which?", isSecret: false, isOther: true, options: ["A", "B", "C"].map((label) => ({ label, description: "" })), ...over });
const item = (over: Partial<PermissionItem> = {}): PermissionItem => ({ kind: "permission", id: "q", tool: "AskUserQuestion", summary: "Which?", input: "Which?", state: "waiting", questions: [q()], freeReply: true, ...over });
const values = (it: PermissionItem) => itemEntries(it, false).flatMap((e) => (e.type === "item" ? [e.value] : []));

test("one choice: another replaces it, typing replaces it, picking clears what was typed", () => {
  const one = q();
  let d = pick(one, pick(one, emptyDraft(one), "A"), "B");
  expect(d.picked).toEqual(["B"]);
  d = typeIn(one, d, "mine");
  expect(answerMessage([one], [d])).toBe('["mine"]');
  expect(pick(one, d, "C")).toEqual({ picked: ["C"], typed: "" });
});

test("several choices: in the options' order, with an own answer beside them", () => {
  const many = q({ multiSelect: true });
  let d = pick(many, pick(many, emptyDraft(many), "C"), "A");
  expect(answerMessage([many], [typeIn(many, d, " own ")])).toBe('[["A","C","own"]]');
  d = pick(many, pick(many, d, "A"), "C");
  expect(answered(many, d)).toBe(false);
});

test("optional questions may stay empty; a start value is picked", () => {
  const o = q({ optional: true, initial: "B" });
  const d = emptyDraft(o);
  expect(d.picked).toEqual(["B"]);
  expect(pick(o, d, "B").picked).toEqual([]);
  expect(answered(o, { picked: [], typed: "" })).toBe(true);
  expect(answerMessage([o], [{ picked: [], typed: "" }])).toBe('[""]');
});

test("a typed message answers only a question of Claude's that waits", () => {
  expect(replyable([item()])?.id).toBe("q");
  expect(replyable([item({ state: "allowed" }), item({ freeReply: undefined }), item({ questions: undefined })])).toBeUndefined();
  expect([asksText(item()), asksText(item({ questions: undefined, tool: "Bash" }))]).toEqual(["asks: Which?", "wants to use Bash"]);
});

test("the answers stay in the conversation, as an entry of their own", () => {
  const c = { items: [item()], changed: [], draft: "" } as never;
  const it = reduceAgent(c, { type: "permission_done", id: "q", allowed: true, answers: ["A"] }).items[0] as PermissionItem;
  expect(it).toMatchObject({ state: "allowed", answers: ["A"] });
  expect(conversationEntries([it]).map((e) => e.type)).toEqual(["item"]);
  expect(values(it)).toEqual(["copy-item", "copy-answers"]);
});

test("the menus of a form, a page and a call with an always rule", () => {
  expect(values(item({ form: { server: "s", message: "Sign in", url: "https://a.b" }, questions: [] }))).toEqual(["send-answers", "skip", "copy-item", "copy-link"]);
  expect(values(item({ questions: undefined, tool: "Bash", always: { scope: "project", rules: ["Bash(ls)"] } }))).toEqual(["allow", "always", "deny", "copy-item"]);
});

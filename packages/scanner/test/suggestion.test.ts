import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentEvent } from "@pervidere/schema";
import { parseAgentRequest, runAgent, stopAgent, suggestionFor } from "../src/agent.ts";
import { cleanSuggestion } from "../src/suggestion.ts";

/* IDE-90 what you may write next, against the fake agent. */

const dir = realpathSync(mkdtempSync(join(tmpdir(), "pv-suggest-")));
const saved = process.env.PERVIDERE_FAKE_AGENT;
beforeAll(() => void (process.env.PERVIDERE_FAKE_AGENT = "1"));
afterAll(() => {
  if (saved === undefined) delete process.env.PERVIDERE_FAKE_AGENT;
  else process.env.PERVIDERE_FAKE_AGENT = saved;
  rmSync(dir, { recursive: true, force: true });
});
const run = async (prompt: string, more: Record<string, unknown> = { suggest: true }) => {
  const req = parseAgentRequest({ path: dir, prompt, ...more });
  if ("error" in req) throw new Error(req.error);
  const events: AgentEvent["type"][] = [];
  await runAgent(req, (e) => events.push(e.type), { watch: false });
  return events;
};

test("IDE-90 the turn ends with its answer; the suggestion comes after it, once", async () => {
  const t0 = Date.now();
  const events = await run("[[suggest run the tests]]");
  expect(Date.now() - t0).toBeLessThan(290);
  expect(events.at(-1)).toBe("done");
  expect(await suggestionFor({ path: dir })).toBe("run the tests");
  expect(await suggestionFor({ path: dir })).toBeNull();
});
test("IDE-90 none when it wasn't asked for, after a failure, or for another chat", async () => {
  await run("[[suggest run the tests]]", {});
  expect(await suggestionFor({ path: dir })).toBeNull();
  await run("[[fail]] [[suggest run the tests]]");
  expect(await suggestionFor({ path: dir })).toBeNull();
  await run("[[suggest run the tests]]");
  expect(await suggestionFor({ path: dir, thread: "other" })).toBeNull();
});
test("IDE-90 the next message, and quitting, let go of the one on its way", async () => {
  await run("[[suggest one]]");
  const late = suggestionFor({ path: dir });
  await run("hello");
  expect(await late).toBeNull();
  await run("[[suggest two]]");
  stopAgent();
  expect(await suggestionFor({ path: dir })).toBeNull();
});
test("a turn with background work stays open until that ends", async () => {
  const events = await run("[[background 50 dev server]] [[suggest x]]");
  expect(events.filter((e) => e === "result").length).toBe(2);
});
test("IDE-90 only one short line is a suggestion", () => {
  expect(cleanSuggestion(' "run the tests" ')).toBe("run the tests");
  expect(cleanSuggestion("commit this")).toBe("commit this");
  for (const no of [undefined, "", "NONE", "none.", "one\ntwo", "x".repeat(300)]) expect(cleanSuggestion(no)).toBeUndefined();
});
test("suggest must be a yes or no", () => {
  expect(parseAgentRequest({ path: dir, prompt: "x", suggest: "yes" })).toHaveProperty("error");
});

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeFlow, FLOW_FENCE } from "../src/fakeFlow.ts";
import { flowDraftRequest, flowPrompt, flowRule } from "../src/flowDraft.ts";

const empty = { version: 1 as const, name: "nightly", max: 5, layout: "LR" as const, start: "", nodes: [], edges: [] };
const full = { ...empty, version: 7 as const, start: "a", nodes: [{ id: "a", kind: "agent" as const, label: "A", agent: "", instructions: "x", x: 12345, y: 0 }] };

describe("flowDraftRequest", () => {
  let dir = "";
  const old = process.env.PERVIDERE_FAKE_AGENT;
  beforeAll(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), "pv-draw-")));
    process.env.PERVIDERE_FAKE_AGENT = "1";
  });
  afterAll(() => {
    if (old === undefined) delete process.env.PERVIDERE_FAKE_AGENT;
    else process.env.PERVIDERE_FAKE_AGENT = old;
    rmSync(dir, { recursive: true, force: true });
  });
  const ask = (body: unknown, known = true) => flowDraftRequest("POST", "application/json", body, { knownRoot: () => known });

  test("answers with the flow's text and writes nothing", async () => {
    const r = await ask({ path: dir, ask: "draw it", graph: empty });
    expect(r.status).toBe(200);
    expect(JSON.parse((r.body as { text: string }).text)).toEqual(fakeFlow("nightly"));
    expect(readdirSync(dir)).toEqual([]);
  });

  test("refuses what isn't a request for an open project", async () => {
    expect((await flowDraftRequest("GET", "", undefined)).status).toBe(405);
    expect((await flowDraftRequest("POST", "text/plain", {})).status).toBe(415);
    expect((await ask({ path: dir, ask: "x", graph: empty }, false)).status).toBe(400);
    for (const bad of [{ ask: "" }, { ask: "x".repeat(8001) }, { engine: "other" }, { model: "--x" }, { graph: { nodes: "no" } }]) expect((await ask({ path: dir, ask: "x", graph: empty, ...bad })).status).toBe(400);
  });
});

test("the prompt has what the project has, never the steps' places", () => {
  const p = flowPrompt({ ask: "on Mondays", graph: full, roles: ["reviewer: reads diffs"], scripts: ["test"], contracts: false, again: { text: "{}", problems: ["The flow has no steps."] } });
  for (const has of ["on Mondays", "reviewer: reads diffs", "scripts: test", "no contracts step", "The flow has no steps.", "the whole flow"]) expect(p).toContain(has);
  expect(p).not.toContain("12345");
  expect(flowPrompt({ ask: "x", graph: empty, roles: [], scripts: [], contracts: true })).toContain('new flow named "nightly"');
});

test("in a conversation it's told to hand the flow over, not to write or start it", () => {
  expect(flowRule()).toContain(FLOW_FENCE);
  expect(flowRule()).toContain("never write into .claude/loops");
  expect(flowRule()).toContain("never say that the flow is saved, on or running");
  expect(flowRule("codex")).toContain("~/.codex/agents for the roles");
});

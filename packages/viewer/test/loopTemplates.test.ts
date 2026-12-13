import { describe, expect, test } from "bun:test";
import type { LoopGraph } from "@rae/schema";
import { BUILTIN_AGENTS, parseSave } from "../../scanner/src/agentLibrary.ts";
import { parseLoop } from "../../scanner/src/agentLoops.ts";
import { advance, graphNext, graphStart, type RunAction, type RunState, type StepResult, stepPrompt, stepsOf, validateLoop } from "../src/lib/loopGraph.ts";
import { createRoles, missingRoles, TEMPLATE_ROLES, TEMPLATES } from "../src/lib/loopTemplates.ts";

const make = (id: string) => TEMPLATES.find((t) => t.id === id)!.make(id, ["test", "lint"]);
const builtins = BUILTIN_AGENTS.map((a) => a.name);
const everyone = [...builtins, ...TEMPLATE_ROLES.map((r) => r.name)];
const ctx = { agents: everyone, scripts: ["test", "lint"] };

/** Drives a template: `answer(step, visit)` gives each step's result. */
function drive(g: LoopGraph, answer: (id: string, visit: number) => StepResult) {
  const order: string[] = [];
  let s: RunState = { at: "", visits: {}, taken: {} };
  let a: RunAction = graphStart(g);
  const prompts: Record<string, string[]> = {};
  while (a.kind === "run") {
    const run = a;
    s = advance(s, run);
    order.push(run.node);
    const node = g.nodes.find((n) => n.id === run.node)!;
    if (node.kind === "agent") (prompts[node.id] ??= []).push(stepPrompt(g, node, { visit: run.visit, task: "t", taken: s.taken, notes: [], written: [], changed: [] }));
    a = graphNext(g, s, answer(run.node, run.visit));
  }
  return { order, end: a, prompts };
}
const ok = (verdict?: "pass" | "fail"): StepResult => ({ kind: "agent", ok: true, ...(verdict ? { verdict } : {}) });

describe("templates", () => {
  test("F7.1: Developer → reviewer → tester validates with the built-ins and a test script", () => {
    const g = make("dev-review-test");
    expect(validateLoop(g, { agents: builtins, scripts: ["test"] })).toEqual([]);
    expect(stepsOf(g)).toBe(3);
    expect(g.nodes.filter((n) => n.kind === "end")).toHaveLength(1);
    expect(g.edges.filter((e) => e.to === "developer" && e.when === "fail")).toHaveLength(2);
  });
  test("F11.1: the scenario templates validate with every role; one missing-role error per template-role step without them", () => {
    for (const id of ["idea-pipeline", "review-loop"]) {
      const g = make(id);
      expect(validateLoop(g, ctx)).toEqual([]);
      expect(typeof parseLoop(g)).toBe("object");
      const roleSteps = g.nodes.filter((n) => n.kind === "agent" && TEMPLATE_ROLES.some((r) => r.name === n.agent));
      const errs = validateLoop(g, { agents: builtins, scripts: ["test"] });
      expect(errs.filter((p) => p.message.startsWith("Missing role")).map((p) => p.node)).toEqual(roleSteps.map((n) => n.id));
    }
    expect(missingRoles(make("idea-pipeline"), builtins)).toEqual(["inventor", "idea-reviewer", "designer", "developer", "code-reviewer", "tester", "implementation-reviewer"]);
    expect(missingRoles(make("review-loop"), builtins)).toEqual(["pm", "business-reviewer", "performance-reviewer", "developer", "tester"]);
    expect(missingRoles(make("review-loop"), [...builtins, "developer"])).toEqual(["pm", "business-reviewer", "performance-reviewer", "tester"]);
  });
  test("F11.2 / A25: the idea pipeline and the review loop as data", () => {
    const ip = make("idea-pipeline");
    expect(stepsOf(ip)).toBe(13);
    expect(ip.nodes).toHaveLength(14);
    expect(ip.edges).toHaveLength(20);
    expect(ip.edges.flatMap((e) => (e.max ? [`${e.from}>${e.to}:${e.max}`] : []))).toEqual(["idea-review>inventor:2", "code-review>developer:2", "recheck>fix:1", "impl-review>fix:1"]);
    const roles = Object.fromEntries(ip.nodes.map((n) => [n.id, n.kind === "agent" ? `${n.agent}${n.fresh ? "*" : ""}${n.writes ? ` ${n.writes}` : ""}` : n.kind]));
    expect(roles).toEqual({
      setup: "",
      inventor: "inventor* spec-v{round}.md",
      "idea-review": "idea-reviewer* review-v{round}.md",
      "checkpoint-1": "human",
      designer: "designer* design.md",
      "checkpoint-2": "human",
      developer: "developer dev-report.md",
      "code-review": "code-reviewer* code-review.md",
      tester: "tester* test-report.md",
      fix: "developer dev-report.md",
      recheck: "tester* test-report.md",
      "impl-review": "implementation-reviewer* impl-review.md",
      "open-pr": "",
      done: "end",
    });
    const ir = ip.nodes.find((n) => n.id === "idea-review")!;
    expect(ir.kind === "agent" && ir.verdict).toEqual({ pass: "APPROVED", fail: "NEEDS CHANGES" });
    expect(ip).toMatchObject({ max: 5, handoff: ".handoff/idea-pipeline", start: "setup" });
    const rl = make("review-loop");
    expect(stepsOf(rl)).toBe(8);
    expect(rl.nodes).toHaveLength(9);
    expect(rl.edges).toHaveLength(9);
    expect(rl.edges.filter((e) => e.max)).toEqual([{ id: "c7", from: "pm-verdict", to: "pm-review", when: "fail", max: 3 }]);
    const pv = rl.nodes.find((n) => n.id === "pm-verdict")!;
    expect(pv.kind === "agent" && pv.verdict).toEqual({ pass: "DONE", fail: "NOT DONE" });
    for (const g of [ip, rl]) expect((g.nodes.find((n) => n.id === "setup") as { instructions: string }).instructions).toContain("git rev-parse --git-path info/exclude");
    for (const r of TEMPLATE_ROLES) expect("status" in parseSave({ path: "/p", kind: "agent", create: true, name: r.name, description: r.description, prompt: r.prompt, ...(r.model ? { model: r.model } : {}) })).toBe(false);
    expect(TEMPLATE_ROLES.find((r) => r.name === "inventor")!.model).toBe("fable");
    expect(TEMPLATE_ROLES).toHaveLength(10);
  });
  test("F11.3: the idea pipeline with rounds (24 steps)", () => {
    const g = make("idea-pipeline");
    const verdicted = new Set(["idea-review", "code-review", "tester", "recheck", "impl-review"]);
    const r = drive(g, (id, visit) => {
      if (id === "checkpoint-1") return { kind: "human", approved: true };
      if (id === "checkpoint-2") return { kind: "human", approved: visit > 1 };
      if (id === "recheck" && visit === 3) return ok();
      return verdicted.has(id) ? ok(visit === 1 ? "fail" : "pass") : ok();
    });
    expect(r.order).toEqual(["setup", "inventor", "idea-review", "inventor", "idea-review", "checkpoint-1", "designer", "checkpoint-2", "designer", "checkpoint-2", "developer", "code-review", "developer", "code-review", "tester", "fix", "recheck", "fix", "recheck", "impl-review", "fix", "recheck", "impl-review", "open-pr"]);
    expect(r.end).toMatchObject({ phase: "passed", at: "done" });
  });
  test("F11.4: idea-review always fails → inventor 3 times, then the limit", () => {
    const r = drive(make("idea-pipeline"), (id) => (id === "idea-review" ? ok("fail") : ok()));
    expect(r.order.filter((x) => x === "inventor")).toHaveLength(3);
    expect(r.end).toMatchObject({ phase: "max", reason: "limit", at: "inventor" });
  });
  test("F11.5: the review loop at its cap: 4 iterations, then finish (26 steps); the last-round line in round 4 only", () => {
    const r = drive(make("review-loop"), (id) => (id === "pm-verdict" ? ok("fail") : ok()));
    expect(r.order).toHaveLength(26);
    expect(r.order.filter((x) => x === "pm-verdict")).toHaveLength(4);
    expect(r.order.at(-1)).toBe("finish");
    expect(r.end).toMatchObject({ phase: "passed" });
    expect(r.prompts["pm-verdict"]![3]).toContain("This is the last allowed round for this step.");
    expect(r.prompts["pm-verdict"]![2]).not.toContain("This is the last allowed round");
  });
  test("A27: a 409 counts as done only when the role is there after the reload", async () => {
    const saved: string[] = [];
    const failed = await createRoles(["pm", "tester", "designer"], {
      save: async (f) => {
        if (f.name === "pm") throw new Error("already exists");
        if (f.name === "tester") throw new Error("Claude is working: try again when it's done");
        saved.push(f.name);
      },
      reload: async () => ["pm", ...saved],
    });
    expect(saved).toEqual(["designer"]);
    expect(failed).toEqual([{ name: "tester", message: "Claude is working: try again when it's done" }]);
  });
});

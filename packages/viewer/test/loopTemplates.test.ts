import { describe, expect, test } from "bun:test";
import type { LoopGraph } from "@pervidere/schema";
import { BUILTIN_AGENTS, parseSave } from "../../scanner/src/agentLibrary.ts";
import { parseLoop } from "../../scanner/src/agentLoops.ts";
import { advance, branchesOf, graphNext, graphStart, type RunAction, type RunState, type StepResult, stepPrompt, stepsOf, validateLoop } from "../src/lib/loopGraph.ts";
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
    s = advance(s, run, g);
    const node = g.nodes.find((n) => n.id === run.node)!;
    // a group: its branches run (each in the order), its result is theirs
    const steps = node.kind === "parallel" ? branchesOf(g, node.id) : [node];
    for (const st of steps) {
      order.push(st.id);
      if (st.kind === "agent") (prompts[st.id] ??= []).push(stepPrompt(g, st, { visit: run.visit, task: "t", taken: s.taken, notes: [], written: [], changed: [] }));
    }
    const result: StepResult =
      node.kind === "parallel" ? { kind: "parallel", branches: steps.map((b) => ({ id: b.id, ...(answer(b.id, run.visit) as { ok: boolean; verdict?: "pass" | "fail" }) })) } : answer(run.node, run.visit);
    a = graphNext(g, s, result);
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
  test("F6.1: one group of 3 in the review loop, one of 2 (all approve) in the idea pipeline; no 'one after another'", () => {
    const groups = (g: LoopGraph) => g.nodes.filter((n) => n.kind === "parallel").map((n) => [n.id, n.kind === "parallel" && n.join, branchesOf(g, n.id).map((b) => b.id)]);
    expect(groups(make("review-loop"))).toEqual([["reviews", "all", ["pm-review", "business-review", "performance-review"]]]);
    expect(groups(make("idea-pipeline"))).toEqual([["checks", "all", ["tester", "impl-review"]]]);
    for (const t of TEMPLATES) expect(JSON.stringify(t)).not.toContain("one after another");
    expect(TEMPLATES.find((t) => t.id === "review-loop")!.summary).toBe("8 steps: setup, then PM, business and performance reviews in parallel, developer, tester, PM verdict; up to 4 iterations, then a PR.");
    expect(TEMPLATES.find((t) => t.id === "idea-pipeline")!.summary).toBe("12 steps, 2 checkpoints: inventor ↔ idea reviewer, designer, developer ↔ code reviewer, then tester and implementation reviewer in parallel, fix rounds, PR.");
    for (const id of ["idea-pipeline", "review-loop"]) expect(make(id).version).toBe(2);
    const ir = make("idea-pipeline").nodes.find((n) => n.id === "impl-review");
    expect(ir?.kind === "agent" && ir.instructions).toContain("The tester runs beside you: write the Summary and the PR body without test numbers; open-pr adds them from test-report.md.");
  });
  test("F11.2 / A25: the idea pipeline and the review loop as data", () => {
    const ip = make("idea-pipeline");
    expect(stepsOf(ip)).toBe(12);
    expect(ip.nodes).toHaveLength(14);
    expect(ip.edges).toHaveLength(16);
    expect(ip.edges.flatMap((e) => (e.max ? [`${e.from}>${e.to}:${e.max}`] : []))).toEqual(["idea-review>inventor:2", "code-review>developer:2", "checks>fix:2"]);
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
      checks: "parallel",
      tester: "tester* test-report.md",
      "impl-review": "implementation-reviewer* impl-review.md",
      fix: "developer dev-report.md",
      "open-pr": "",
      done: "end",
    });
    const ir = ip.nodes.find((n) => n.id === "idea-review")!;
    expect(ir.kind === "agent" && ir.verdict).toEqual({ pass: "APPROVED", fail: "NEEDS CHANGES" });
    expect(ip).toMatchObject({ max: 5, handoff: ".handoff/idea-pipeline", start: "setup" });
    const rl = make("review-loop");
    expect(stepsOf(rl)).toBe(8);
    expect(rl.nodes).toHaveLength(10);
    expect(rl.edges).toHaveLength(7);
    expect(rl.edges.filter((e) => e.max)).toEqual([{ id: "c5", from: "pm-verdict", to: "reviews", when: "fail", max: 3 }]);
    const pv = rl.nodes.find((n) => n.id === "pm-verdict")!;
    expect(pv.kind === "agent" && pv.verdict).toEqual({ pass: "DONE", fail: "NOT DONE" });
    for (const g of [ip, rl]) expect((g.nodes.find((n) => n.id === "setup") as { instructions: string }).instructions).toContain("git rev-parse --git-path info/exclude");
    for (const r of TEMPLATE_ROLES) expect("status" in parseSave({ path: "/p", kind: "agent", create: true, name: r.name, description: r.description, prompt: r.prompt, ...(r.model ? { model: r.model } : {}) })).toBe(false);
    expect(TEMPLATE_ROLES.find((r) => r.name === "inventor")!.model).toBe("fable");
    expect(TEMPLATE_ROLES).toHaveLength(11);
  });
  test("F11.3 / F6.5: the idea pipeline with rounds: the first test fails, a fix, the checks pass", () => {
    const g = make("idea-pipeline");
    const verdicted = new Set(["idea-review", "code-review"]);
    const r = drive(g, (id, visit) => {
      if (id === "checkpoint-1") return { kind: "human", approved: true };
      if (id === "checkpoint-2") return { kind: "human", approved: visit > 1 };
      if (id === "tester") return ok(visit === 1 ? "fail" : "pass");
      if (id === "impl-review") return ok("pass");
      return verdicted.has(id) ? ok(visit === 1 ? "fail" : "pass") : ok();
    });
    expect(r.order).toEqual(["setup", "inventor", "idea-review", "inventor", "idea-review", "checkpoint-1", "designer", "checkpoint-2", "designer", "checkpoint-2", "developer", "code-review", "developer", "code-review", "tester", "impl-review", "fix", "tester", "impl-review", "open-pr"]);
    expect(r.end).toMatchObject({ phase: "passed", at: "done" });
    // fix is told both files of the group, in branch order
    expect(stepPrompt(g, g.nodes.find((n) => n.id === "fix") as never, { visit: 1, task: "t", taken: {}, notes: [], written: [], changed: [], prev: { label: "checks", kind: "parallel", outcome: "failed", branches: [{ label: "tester", outcome: "failed", file: "test-report.md" }, { label: "impl-review", outcome: "passed", file: "impl-review.md" }] } })).toContain("test-report.md.\n- \"impl-review\" (passed): Its result is in .handoff/idea-pipeline/impl-review.md.");
    const happy = drive(g, (id) => (id.startsWith("checkpoint") ? { kind: "human", approved: true } : ok("pass")));
    expect(happy.order).toHaveLength(11);
  });
  test("F11.4: idea-review always fails → inventor 3 times, then the limit", () => {
    const r = drive(make("idea-pipeline"), (id) => (id === "idea-review" ? ok("fail") : ok()));
    expect(r.order.filter((x) => x === "inventor")).toHaveLength(3);
    expect(r.end).toMatchObject({ phase: "max", reason: "limit", at: "inventor" });
  });
  test("F11.5 / F6.3: the review loop at its cap: 4 iterations, then finish (26 steps); the last-round line in round 4 only", () => {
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

describe("Parallel developers (F6, D13)", () => {
  test("F6.1 validates with its roles, version 3, two writers, step count = the summary's; F6.3 resolver listed when missing", () => {
    const g = make("parallel-devs");
    expect(validateLoop(g, { ...ctx, agents: [...(ctx.agents ?? []), "resolver"] })).toEqual([]);
    expect(typeof parseLoop(g)).toBe("object");
    expect(g.version).toBe(3);
    expect(branchesOf(g, "build").map((b) => [b.id, b.tree, b.writes])).toEqual([
      ["developer-a", true, "dev-a.md"],
      ["developer-b", true, "dev-b.md"],
    ]);
    expect(TEMPLATES.find((t) => t.id === "parallel-devs")!.summary).toStartWith(`${stepsOf(g)} steps: `);
    expect(TEMPLATES.map((t) => t.id).indexOf("parallel-devs")).toBe(TEMPLATES.map((t) => t.id).indexOf("idea-pipeline") + 1);
    expect(missingRoles(g, builtins)).toContain("resolver");
    expect(missingRoles(g, [...builtins, "resolver"])).not.toContain("resolver");
    const resolver = TEMPLATE_ROLES.find((r) => r.name === "resolver")!;
    expect(resolver.prompt).toContain("never `<base>...<branch>`");
    // the group's only "fails" connection is the merge's: its writers aren't asked for a verdict
    const dev = g.nodes.find((n) => n.id === "developer-a") as Extract<LoopGraph["nodes"][number], { kind: "agent" }>;
    expect(stepPrompt(g, dev, { visit: 1, task: "t", taken: {}, notes: [], written: [], changed: [] })).not.toContain("VERDICT");
  });
  test("arrangeLoop places every node without overlap", () => {
    const g = make("parallel-devs");
    const top = g.nodes.filter((n) => !(n.kind === "agent" && n.group));
    const key = (n: { x: number; y: number }) => `${n.x},${n.y}`;
    expect(new Set(top.map(key)).size).toBe(top.length);
  });
});

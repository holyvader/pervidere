import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HookCallback, Options } from "@anthropic-ai/claude-agent-sdk";
import { fakeAgentOn, fakeQuery, parseDirectives, promptStep } from "../src/fakeAgent.ts";

/** F0 (parallel agents): step=, [[barrier]], [[stamp]], PreToolUse hooks before [[write]]. */
let tmp: string;
beforeAll(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-f0l-")));
});
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

async function texts(prompt: string, o: Options = {}): Promise<string[]> {
  const out: string[] = [];
  for await (const m of fakeQuery({ prompt, options: { cwd: tmp, permissionMode: "acceptEdits", ...o } })) {
    const msg = m as { type: string; message?: { content: { type: string; text?: string }[] } };
    if (msg.type === "assistant") for (const b of msg.message!.content) if (b.type === "text") out.push(b.text!);
  }
  return out;
}
const marker = (label: string) => `Round 1 of 5 · step "${label}" of the flow "t".\n\n`;

describe("F0 parallel directives", () => {
  test("F0.1 only PERVIDERE_FAKE_AGENT=1 turns the fake on", () => {
    expect(fakeAgentOn({ PERVIDERE_FAKE_AGENT: "1" })).toBe(true);
    for (const v of [undefined, "", "0", "true", " 1"]) expect(fakeAgentOn({ PERVIDERE_FAKE_AGENT: v })).toBe(false);
  });

  test("F0.2 step= is parsed beside turn=", () => {
    expect(parseDirectives("[[say A step=pm-review turn=2]]")).toEqual([{ name: "say", args: ["A"], step: "pm-review", turn: 2 }]);
    expect(promptStep(marker("recheck"))).toBe("recheck");
    expect(promptStep("no marker")).toBeUndefined();
  });

  test("F0.3 a step= directive acts only in that step's prompt", async () => {
    const t = await texts(`${marker("recheck")}[[say X step=recheck]] [[say Y step=other]]`);
    expect(t).toContain("X");
    expect(t).not.toContain("Y");
    // no marker: a step= directive never acts
    expect(await texts("[[say Z step=recheck]]")).not.toContain("Z");
  });

  test("F0.4 two overlapping turns meet a barrier; one after another they time out", async () => {
    const [a, b] = await Promise.all([texts("[[barrier 2]]"), texts("[[barrier 2]]")]);
    expect(a.at(-1)).toBe("fake-barrier met 2");
    expect(b.at(-1)).toBe("fake-barrier met 2");
    const c = await texts("[[barrier 2 300]]");
    const d = await texts("[[barrier 2 300]]");
    expect(c.at(-1)).toBe("fake-barrier timeout 1/2");
    expect(d.at(-1)).toBe("fake-barrier timeout 1/2");
  });

  test("F0.5 a stop ends a barrier wait within a second", async () => {
    const abort = new AbortController();
    const t0 = Date.now();
    setTimeout(() => abort.abort(), 100);
    await expect(texts("[[barrier 2 60000]]", { abortController: abort })).rejects.toThrow("Aborted");
    expect(Date.now() - t0).toBeLessThan(1100);
  });

  test("F0.6 [[stamp]] of two overlapping turns reports active: 2", async () => {
    const [a, b] = await Promise.all([texts("[[sleep 50]] [[stamp]]"), texts("[[sleep 50]] [[stamp]]")]);
    const stamps = [a, b].map((t) => JSON.parse(t.find((x) => x.startsWith("fake-stamp "))!.slice(11)) as { start: number; now: number; active: number });
    expect(stamps.some((s) => s.active === 2)).toBe(true);
    expect(stamps.every((s) => s.now >= s.start)).toBe(true);
  });

  test("F0.7 a PreToolUse deny keeps [[write]] from writing; without one it writes", async () => {
    const deny: HookCallback = async () => ({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "No, not there" } });
    const t = await texts("[[write a.ts]]", { hooks: { PreToolUse: [{ matcher: "Edit|Write", hooks: [deny] }] } });
    expect(t.at(-1)).toBe("fake-edit denied: No, not there");
    expect(existsSync(join(tmp, "a.ts"))).toBe(false);
    // a hook that throws: denied only when it fails closed
    const boom: HookCallback = async () => {
      throw new Error("boom");
    };
    expect((await texts("[[write b.ts]]", { hooks: { PreToolUse: [{ matcher: "Edit", hooks: [boom], onFailure: "block" } as never] } })).at(-1)).toBe("fake-edit denied: hook failed: boom");
    expect(existsSync(join(tmp, "b.ts"))).toBe(false);
    await texts("[[write a.ts]]");
    expect(readFileSync(join(tmp, "a.ts"), "utf8")).toContain("// fake edit");
  });
});

import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type AgentEvent, agentStatus, answerPermission, runAgent, stopAgent } from "../src/agent.ts";
import { findClaude } from "../src/assistantRun.ts";
import { echoOptions, echoPrompt, fakeAgentOn, parseDirectives, promptTurn, safeFakePath } from "../src/fakeAgent.ts";

let dir: string;
beforeAll(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "pv-fake-")));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));
afterEach(() => {
  delete process.env.PERVIDERE_FAKE_AGENT;
  findClaude(true);
});

async function turn(prompt: string, extra: Record<string, unknown> = {}, onEvent?: (e: AgentEvent) => void) {
  process.env.PERVIDERE_FAKE_AGENT = "1";
  const events: AgentEvent[] = [];
  await runAgent({ path: dir, prompt, ...extra }, (e) => (events.push(e), onEvent?.(e)), { watch: false });
  return events;
}
const texts = (events: AgentEvent[]) => events.flatMap((e) => (e.type === "text" ? [e.text] : []));
const options = (events: AgentEvent[]) => JSON.parse(texts(events)[0]!.replace(/^fake-options /, "")) as Record<string, unknown>;

describe("the switch", () => {
  test("only PERVIDERE_FAKE_AGENT=1 turns it on", () => {
    expect(fakeAgentOn({ PERVIDERE_FAKE_AGENT: "1" })).toBe(true);
    for (const v of [undefined, "", "0", "true", "yes", "1 "]) expect(fakeAgentOn({ PERVIDERE_FAKE_AGENT: v })).toBe(false);
  });
  test("status says fake; without it, nothing changes", () => {
    process.env.PERVIDERE_FAKE_AGENT = "1";
    expect(agentStatus()).toMatchObject({ claude: "fake", fake: true });
    process.env.PERVIDERE_FAKE_AGENT = "true";
    expect(agentStatus().fake).toBeUndefined();
    expect(agentStatus().claude).not.toBe("fake");
  });
});

describe("the fake agent needs the switch", () => {
  test("PERVIDERE_CLAUDE_PATH=fake (an executable called fake in the cwd) runs that executable, not the fake", async () => {
    const { chmodSync, writeFileSync } = await import("node:fs");
    const cwd = process.cwd();
    writeFileSync(join(dir, "fake"), "#!/bin/sh\nexit 3\n");
    chmodSync(join(dir, "fake"), 0o755);
    process.chdir(dir);
    process.env.PERVIDERE_CLAUDE_PATH = "fake";
    try {
      findClaude(true);
      const events: AgentEvent[] = [];
      await runAgent({ path: dir, prompt: "hello" }, (e) => events.push(e), { watch: false });
      expect(texts(events).some((t) => t.startsWith("fake-options"))).toBe(false);
      expect(events.at(-1)).toEqual({ type: "done" });
    } finally {
      process.chdir(cwd);
      delete process.env.PERVIDERE_CLAUDE_PATH;
      rmSync(join(dir, "fake"), { force: true });
    }
  }, 30000);
});

describe("directives", () => {
  test("parsing, loop markers, safe paths", () => {
    expect(parseDirectives("[[write a.tsx turn=2]] then [[sleep 10]] [[verdict done]]")).toEqual([
      { name: "write", args: ["a.tsx"], turn: 2 },
      { name: "sleep", args: ["10"] },
      { name: "verdict", args: ["done"] },
    ]);
    expect(promptTurn("go")).toBe(1);
    expect(promptTurn("Iteration 3 of 5. The check failed")).toBe(3);
    expect(promptTurn("Review round 2\nTask: x")).toBe(2);
    expect(safeFakePath("src/a.tsx")).toBe(true);
    expect(safeFakePath("/etc/x")).toBe(false);
    expect(safeFakePath("/etc/x", true)).toBe(true);
    expect(safeFakePath("/etc/../x", true)).toBe(false);
    expect(safeFakePath("a/../../x")).toBe(false);
  });

  test("hello: init, the options echoed, a result costing $0.01", async () => {
    const events = await turn("hello");
    // the plan's rate-limit notice, then its meters once the turn has its answer (2026-12-18)
    expect(events.map((e) => e.type)).toEqual(["session", "text", "limits", "limits", "result", "done"]);
    expect(texts(events)[0]).toBe('fake-options {"disallowedTools":["EnterWorktree","ExitWorktree"],"permissionMode":"acceptEdits"}');
    expect(events.find((e) => e.type === "result")).toMatchObject({ ok: true, costUsd: 0.01 });
  });

  test("echo: sorted, absent keys left out", () => {
    expect(echoOptions({ resume: "r", model: "opus", permissionMode: "plan", settings: { skillOverrides: { a: "off" } } })).toBe('fake-options {"model":"opus","permissionMode":"plan","resume":"r","skillOverrides":{"a":"off"}}');
  });

  test("write: an Edit between tool and result, the file appended, the hook run; bad paths refused", async () => {
    const outside = join(dirname(dir), `pv-fake-abs-${Date.now()}.txt`);
    const events = await turn(`[[write src/x.tsx]] [[write ../out.txt]] [[write /tmp/../etc/x]] [[write ${outside}]]`);
    expect(events.map((e) => e.type)).toEqual(["session", "text", "tool", "file", "tool_result", "text", "text", "tool", "tool_result", "text", "limits", "limits", "result", "done"]);
    expect(events.find((e) => e.type === "tool")).toMatchObject({ name: "Edit", summary: "src/x.tsx" });
    expect(events.find((e) => e.type === "file")).toMatchObject({ path: "src/x.tsx", tool: "Edit" });
    expect(readFileSync(join(dir, "src/x.tsx"), "utf8")).toMatch(/^\/\/ fake edit \d+\n$/);
    // an absolute path is read (PERVIDERE_FAKE_AGENT=1), goes through the hooks, but the fake never writes outside its folder
    expect(texts(events).slice(1)).toEqual(["fake-error bad path", "fake-error bad path", "fake-edit denied: outside the folder"]);
    expect(existsSync(join(dir, "../out.txt"))).toBe(false);
    expect(existsSync(outside)).toBe(false);
  });

  test("turn=N acts only on that iteration", async () => {
    const first = await turn("[[write t.txt turn=2]]");
    expect(first.some((e) => e.type === "file")).toBe(false);
    const second = await turn("Iteration 2 of 5. Original task: [[write t.txt turn=2]]");
    expect(second.some((e) => e.type === "file")).toBe(true);
  });

  test("bash asks canUseTool", async () => {
    const events = await turn("[[bash ls -la]]", {}, (e) => {
      if (e.type === "permission") queueMicrotask(() => answerPermission(e.id, true));
    });
    expect(events.find((e) => e.type === "permission")).toMatchObject({ tool: "Bash", input: "ls -la" });
    expect(texts(events).at(-1)).toBe("fake-bash allowed");
  });

  test("Ask before edits: an edit asks first, and a denied one isn't written", async () => {
    const denied = await turn("[[write asked.txt]]", { mode: "default" }, (e) => {
      if (e.type === "permission") queueMicrotask(() => answerPermission(e.id, false));
    });
    expect(denied.find((e) => e.type === "permission")).toMatchObject({ tool: "Edit" });
    expect(existsSync(join(dir, "asked.txt"))).toBe(false);
    expect(texts(denied).at(-1)).toBe("fake-edit denied");
    const allowed = await turn("[[write asked.txt]]", { mode: "default" }, (e) => {
      if (e.type === "permission") queueMicrotask(() => answerPermission(e.id, true));
    });
    expect(allowed.some((e) => e.type === "permission")).toBe(true);
    expect(existsSync(join(dir, "asked.txt"))).toBe(true);
  });

  test("Accept edits doesn't ask for edits; Bypass and Auto don't ask for commands", async () => {
    expect((await turn("[[write quiet.txt]]", { mode: "edit" })).some((e) => e.type === "permission")).toBe(false);
    for (const mode of ["bypass", "auto"]) {
      const events = await turn("[[bash ls]]", { mode });
      expect(events.some((e) => e.type === "permission")).toBe(false);
      expect(texts(events).at(-1)).toBe("fake-bash allowed");
    }
    expect(options(await turn("hi", { mode: "bypass" }))).toMatchObject({ permissionMode: "bypassPermissions", allowDangerouslySkipPermissions: true });
  });

  test("[[ranas]]: the session reports another mode than asked", async () => {
    const events = await turn("[[ranas default]]", { mode: "auto" });
    expect(events.find((e) => e.type === "session")).toMatchObject({ permissionMode: "default" });
  });

  test("plan: a plan card, no permission question, the turn ends ok", async () => {
    const events = await turn("[[plan]] [[write never.txt]]", { mode: "plan" });
    expect(events.some((e) => e.type === "permission")).toBe(false);
    expect(events.find((e) => e.type === "plan")).toMatchObject({ text: expect.stringContaining("Fake plan") });
    expect(events.find((e) => e.type === "result")).toMatchObject({ ok: true });
    expect(existsSync(join(dir, "never.txt"))).toBe(false);
    expect(options(events).permissionMode).toBe("plan");
  });

  test("todos: two lists, the first item completed in the second; no tool lines", async () => {
    const events = await turn("[[todos]]");
    const lists = events.filter((e) => e.type === "todos");
    expect(lists).toHaveLength(2);
    expect(lists[1]).toEqual({ type: "todos", items: [{ text: "Read the code", status: "completed" }, { text: "Change it", status: "pending" }] });
    expect(events.some((e) => e.type === "tool")).toBe(false);
  });

  test("verdict, with turn=N", async () => {
    expect(texts(await turn("[[verdict changes turn=1]] [[verdict done turn=2]]")).at(-1)).toBe("VERDICT: CHANGES\n- fix it");
    expect(texts(await turn("Review round 2 [[verdict changes turn=1]] [[verdict done turn=2]]")).at(-1)).toBe("VERDICT: DONE");
  });

  test("loop graph steps: Round N of, say, echo, fail", async () => {
    expect(promptTurn('Round 3 of 5 · step "x" of the flow "y".')).toBe(3);
    expect(promptTurn("Iteration 2 of 5")).toBe(2);
    expect(texts(await turn("[[say a b]]")).at(-1)).toBe("a b");
    expect(texts(await turn("Round 1 of 5 [[say VERDICT: NOT DONE turn=2]]")).at(-1)).toMatch(/^fake-options/);
    expect(texts(await turn("Round 2 of 5 [[say VERDICT: NOT DONE turn=2]]")).at(-1)).toBe("VERDICT: NOT DONE");
    const echoed = texts(await turn("Hi [[echo]] End with `VERDICT: DONE`.")).at(-1)!;
    expect(echoed.startsWith("fake-prompt ")).toBe(true);
    expect(echoed).not.toContain("[[");
    expect(echoed).not.toContain("VERDICT:");
    expect(JSON.parse(echoed.slice("fake-prompt ".length))).toBe("Hi [ [echo]] End with `VERDICT - DONE`.");
    expect(echoPrompt("[[x]]")).toBe('fake-prompt "[ [x]]"');
    const failed = await turn("[[fail]] [[say never]]");
    const result = failed.find((e) => e.type === "result");
    expect(result && result.type === "result" && result.ok).toBe(false);
    expect(texts(failed)).not.toContain("never");
  });

  test("sleep ends on stop", async () => {
    const t0 = Date.now();
    const events = await turn("[[sleep 5000]]", {}, (e) => {
      if (e.type === "session") setTimeout(() => stopAgent(), 50);
    });
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(events.map((e) => e.type)).toEqual(["session", "text", "cancelled", "done"]);
  });

  test("mode, agent, skills and resume are echoed", async () => {
    const events = await turn("hi", { mode: "ask", agent: "reviewer", skillsOff: ["greet"], resume: "0123abcd-0000-0000-0000-000000000000", model: "opus" });
    expect(options(events)).toEqual({
      agent: "reviewer",
      disallowedTools: ["Edit", "Write", "MultiEdit", "NotebookEdit", "Bash", "EnterWorktree", "ExitWorktree"],
      model: "opus",
      permissionMode: "default",
      resume: "0123abcd-0000-0000-0000-000000000000",
      skillOverrides: { greet: "off" },
    });
    expect(events.find((e) => e.type === "session")).toMatchObject({ agent: "reviewer", sessionId: "0123abcd-0000-0000-0000-000000000000" });
  });
});

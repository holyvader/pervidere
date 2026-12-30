import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { AgentEvent } from "@pervidere/schema";
import { agentStatusFor, answerPermission, engineModels, parseAgentRequest, runAgent, suggestionFor } from "../src/agent.ts";
import { RpcProcess } from "../src/jsonRpc.ts";
import { codexMode, plainCommand } from "../src/codexQuery.ts";
import { findEngine } from "../src/engines.ts";
import { filesOf, toolOf } from "../src/geminiQuery.ts";

/*
 * Codex and Gemini as the app runs them, against small stand-ins that speak their protocols
 * (`codex app-server`, `gemini --acp`): the shapes are those the real tools sent (0.179, 0.74).
 * What a message asks for: "patch in", "patch out", "command", else a plain answer.
 */

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-engines-")));
const log = join(tmp, "sent.jsonl");
const saved = { codex: process.env.PERVIDERE_CODEX_PATH, gemini: process.env.PERVIDERE_GEMINI_PATH, fake: process.env.PERVIDERE_FAKE_AGENT };

const COMMON = `#!/usr/bin/env bun
import { appendFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\\n");
const waiting = new Map(); let n = 900;
const ask = (method, params) => new Promise((ok) => { waiting.set(++n, ok); send({ id: n, method, params }); });
const say = (method, params) => send({ method, params });
const rules = process.argv.indexOf("--admin-policy");
appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args: process.argv.slice(2), ...(rules > 0 ? { policy: await Bun.file(process.argv[rules + 1]).text() } : {}) }) + "\\n");
createInterface({ input: process.stdin }).on("line", async (l) => {
  const m = JSON.parse(l);
  if (m.method) appendFileSync(${JSON.stringify(log)}, l + "\\n");
  if (!m.method) return waiting.get(m.id)?.(m.result);
  const reply = (result) => m.id !== undefined && send({ id: m.id, result });
  await handle(m, reply);
});
`;
const CODEX = `${COMMON}
async function handle(m, reply) {
  const p = m.params ?? {};
  if (m.method === "account/read") return reply(process.env.PV_SIGNED_OUT ? { account: null, requiresOpenaiAuth: true } : { account: { type: "chatgpt" }, requiresOpenaiAuth: true });
  if (m.method === "model/list") return reply(p.cursor === "more" ? { data: [{ id: "gpt-b" }], nextCursor: null } : { data: [{ id: "gpt-a", displayName: "GPT A" }, { id: "gpt-old", hidden: true }], nextCursor: "more" });
  if (m.method === "thread/start" || m.method === "thread/resume") {
    reply({ thread: { id: p.threadId ?? "th1" }, model: "gpt-a" });
    // a resumed thread says again what its last turn used
    if (p.threadId) say("thread/tokenUsage/updated", { threadId: p.threadId, turnId: "old", tokenUsage: { last: { inputTokens: 5000, cachedInputTokens: 0, outputTokens: 50 } } });
    return;
  }
  if (m.method === "thread/fork") return reply({ thread: { id: "copy" }, model: "gpt-a" });
  if (p.threadId === "copy" && m.method === "turn/start") {
    reply({ turn: { id: "s1" } });
    // (nobody may be asked for it)
    await ask("item/commandExecution/requestApproval", { threadId: "copy", turnId: "s1", itemId: "z", command: "rm" });
    say("item/completed", { threadId: "copy", turnId: "s1", item: { type: "agentMessage", id: "s", text: '"run the tests"' } });
    return say("turn/completed", { threadId: "copy", turn: { id: "s1", status: "completed" } });
  }
  if (m.method !== "turn/start") return reply({});
  const threadId = p.threadId, turnId = "t1", text = p.input.at(-1).text;
  reply({ turn: { id: turnId } });
  say("turn/started", { threadId, turn: { id: turnId } });
  const done = (item) => say("item/completed", { threadId, turnId, item });
  if (text === "interrupted") return say("turn/completed", { threadId, turn: { id: turnId, status: "interrupted" } });
  if (text === "questions") {
    const result = await ask("item/tool/requestUserInput", { threadId, turnId, itemId: "q", isBlocking: true, questions: [
      { id: "one", question: "Which?", header: "Language", options: [{ label: "TS", description: "Typed" }] },
      { id: "two", question: "Name?", options: null, isSecret: true },
    ] });
    if (result.answers.one?.answers[0] !== "TS" || result.answers.two?.answers[0] !== "private") throw new Error("Missing user input");
  }
  if (text === "form") {
    const result = await ask("mcpServer/elicitation/request", { threadId, turnId, serverName: "tracker", mode: "form", message: "Details?", requestedSchema: { type: "object", properties: { points: { type: "integer" } }, required: ["points"] } });
    writeFileSync("form.json", JSON.stringify(result));
  }
  if (text === "revision") {
    const changes = [{ path: "old.txt", kind: { type: "delete" }, diff: "hello" }];
    const item = { type: "fileChange", id: "rev", changes, status: "inProgress" };
    say("item/started", { threadId, turnId, item });
    const result = ask("item/fileChange/requestApproval", { threadId, turnId, itemId: "rev" });
    for (let i = 0; i < 500 && !(await Bun.file("reviewing").exists()); i++) await Bun.sleep(5);
    const updated = [{ path: "new.txt", kind: { type: "update", move_path: "moved.txt" }, diff: "changed" }];
    say("item/fileChange/patchUpdated", { threadId, turnId, itemId: "rev", changes: updated });
    const r = await result;
    done({ ...item, changes: updated, status: r.decision === "accept" ? "completed" : "declined" });
  }
  if (text.includes("patch")) {
    const path = text.includes("patch in") ? process.cwd() + "/made.txt" : ${JSON.stringify(join(tmp, "outside.txt"))};
    const item = { type: "fileChange", id: "p1", changes: [{ path, kind: { type: "add" }, diff: "hello" }], status: "inProgress" };
    say("item/started", { threadId, turnId, item });
    const r = await ask("item/fileChange/requestApproval", { threadId, turnId, itemId: "p1" });
    if (r.decision === "accept") writeFileSync(path, "hello");
    done({ ...item, status: r.decision === "accept" ? "completed" : "declined" });
  }
  if (text.includes("command")) {
    const item = { type: "commandExecution", id: "c1", command: "/bin/bash -lc 'bun test'", commandActions: [{ type: "unknown", command: "bun test" }], status: "inProgress" };
    say("item/started", { threadId, turnId, item });
    const r = await ask("item/commandExecution/requestApproval", { threadId, turnId, itemId: "c1", cwd: process.cwd() + "/nested", command: item.command });
    done({ ...item, status: r.decision === "accept" ? "completed" : "declined" });
  }
  say("item/agentMessage/delta", { threadId, turnId, itemId: "m1", delta: "Hello" });
  done({ type: "agentMessage", id: "m1", text: "Hello" });
  // a helper agent's own thread isn't this conversation's
  say("item/completed", { threadId: "other", turnId: "x", item: { type: "agentMessage", id: "m2", text: "not mine" } });
  say("thread/tokenUsage/updated", { threadId, turnId, tokenUsage: { last: { inputTokens: 100, cachedInputTokens: 40, outputTokens: 7 } } });
  say("turn/completed", { threadId, turn: { id: turnId, status: "completed" } });
}
`;
const GEMINI = `${COMMON}
async function handle(m, reply) {
  const p = m.params ?? {}, sessionId = "g1";
  const up = (update) => say("session/update", { sessionId, update });
  const models = { currentModelId: "auto", availableModels: [{ modelId: "auto", name: "Auto" }] };
  if (m.method === "session/new" && p.cwd.endsWith("aside")) return reply({ sessionId: "s2", models: { availableModels: [...models.availableModels, { modelId: "gemini-9-flash-lite" }] } });
  if (m.method === "session/prompt" && p.sessionId === "s2") { say("session/update", { sessionId: "s2", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "run the " } } }); say("session/update", { sessionId: "s2", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "tests" } } }); return reply({ stopReason: "end_turn" }); }
  if (m.method === "session/new") return process.env.PV_SIGNED_OUT ? send({ id: m.id, error: { code: -32000, message: "Authentication required" } }) : reply({ sessionId, models });
  if (m.method === "session/load") { up({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "an old message" } }); return reply({ models }); }
  if (m.method !== "session/prompt") return reply({});
  const text = p.prompt.at(-1).text.split("</pervidere>").at(-1);
  const options = [{ kind: "allow_always", optionId: "always" }, { kind: "allow_once", optionId: "once" }, { kind: "reject_once", optionId: "no" }];
  const run = async (toolCall, act) => {
    const r = await ask("session/request_permission", { sessionId, toolCall, options });
    const yes = r.outcome.outcome === "selected";
    if (yes) { if (r.outcome.optionId !== "once") throw new Error("asked for always"); act(); }
    up({ ...toolCall, sessionUpdate: "tool_call_update", status: yes ? "completed" : "failed" });
  };
  up({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Look" } });
  up({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ing" } });
  if (text.includes("patch")) {
    const path = text.includes("patch in") ? process.cwd() + "/made.txt" : ${JSON.stringify(join(tmp, "outside.txt"))};
    await run({ toolCallId: "e1", kind: "edit", title: "WriteFile", content: [{ type: "diff", path, oldText: null, newText: "hello" }] }, () => writeFileSync(path, "hello"));
  }
  if (text.includes("command")) await run({ toolCallId: "x1", kind: "execute", title: "bun test" }, () => {});
  up({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Hello" } });
  reply({ stopReason: "end_turn", usage: { inputTokens: 100, cachedReadTokens: 40, outputTokens: 7 } });
}
`;

beforeAll(() => {
  delete process.env.PERVIDERE_FAKE_AGENT;
  for (const [name, code] of [["codex", CODEX], ["gemini", GEMINI]] as const) {
    const p = join(tmp, name);
    writeFileSync(p, code);
    chmodSync(p, 0o755);
    process.env[`PERVIDERE_${name.toUpperCase()}_PATH`] = p;
  }
});
afterAll(() => {
  const back = (k: string, v: string | undefined) => (v === undefined ? delete process.env[k] : (process.env[k] = v));
  back("PERVIDERE_CODEX_PATH", saved.codex);
  back("PERVIDERE_GEMINI_PATH", saved.gemini);
  back("PERVIDERE_FAKE_AGENT", saved.fake);
  rmSync(tmp, { recursive: true, force: true });
});

let n = 0;
/** One turn in a fresh folder; `answer`: what the user says to its questions (none expected: they'd never be answered). */
async function turn(engine: "codex" | "gemini", prompt: string, o: { mode?: string; resume?: string; answer?: boolean; files?: Record<string, string>; more?: Record<string, unknown> } = {}) {
  const dir = join(tmp, `proj${n++}`);
  mkdirSync(dir);
  for (const [f, text] of Object.entries(o.files ?? {})) {
    mkdirSync(dirname(join(dir, f)), { recursive: true });
    writeFileSync(join(dir, f), text);
  }
  rmSync(log, { force: true });
  rmSync(join(tmp, "outside.txt"), { force: true });
  const req = parseAgentRequest({ path: dir, prompt, engine, mode: o.mode ?? "edit", ...(o.resume ? { resume: o.resume } : {}), ...o.more });
  if ("error" in req) throw new Error(req.error);
  const events: AgentEvent[] = [];
  await runAgent(req, (e) => {
    events.push(e);
    if (e.type === "permission" && prompt === "questions") queueMicrotask(() => answerPermission(e.id, true, JSON.stringify(["TS", "private"])));
    if (e.type === "permission" && prompt === "form") queueMicrotask(() => answerPermission(e.id, true, JSON.stringify(["5"])));
    if (e.type === "permission" && prompt === "revision") {
      if (events.filter((it) => it.type === "permission").length === 1) writeFileSync(join(dir, "reviewing"), "yes");
      else queueMicrotask(() => {
        expect(answerPermission(events.find((it) => it.type === "permission")!.id, true)).toBe(false);
        answerPermission(e.id, false);
      });
    }
    if (e.type === "permission" && o.answer !== undefined) setTimeout(() => answerPermission(e.id, o.answer!), 5);
  }, { watch: false });
  const of = <T extends AgentEvent["type"]>(t: T) => events.filter((e): e is Extract<AgentEvent, { type: T }> => e.type === t);
  const sent = readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l) as { method?: string; params?: Record<string, unknown>; args?: string[]; policy?: string });
  return { dir, events, of, form: existsSync(join(dir, "form.json")) ? JSON.parse(readFileSync(join(dir, "form.json"), "utf8")) : undefined, made: existsSync(join(dir, "made.txt")), outside: existsSync(join(tmp, "outside.txt")), sent };
}

for (const engine of ["codex", "gemini"] as const)
  describe(`a turn of ${engine}`, () => {
    test("answers, with its session and what it used", async () => {
      const t = await turn(engine, "hi");
      expect(t.of("session")[0]!.sessionId).toBe(engine === "codex" ? "th1" : "g1");
      expect(t.of("text").map((e) => e.text).join("|")).toContain("Hello");
      const r = t.of("result")[0]!;
      expect([r.ok, r.tokens]).toEqual([true, { input: 60, output: 7, cacheRead: 40, cacheWrite: 0 }]);
      expect(t.events.at(-1)!.type).toBe("done");
    });
    test("goes on in the conversation's session: its past isn't said or counted again", async () => {
      const t = await turn(engine, "hi", { resume: "abcdef01-9" });
      const open = t.sent.find((m) => m.method === (engine === "codex" ? "thread/resume" : "session/load"))!;
      expect(open.params![engine === "codex" ? "threadId" : "sessionId"]).toBe("abcdef01-9");
      expect(t.of("text").some((e) => /old|not mine/.test(e.text))).toBe(false);
      expect(t.of("result")[0]!.tokens!.input).toBe(60);
    });
    test("Accept edits: an edit in the project goes ahead, one outside it asks", async () => {
      const t = await turn(engine, "patch in");
      expect([t.made, t.of("permission").length, t.of("file").map((f) => f.path)]).toEqual([true, 0, ["made.txt"]]);
      const out = await turn(engine, "patch out", { answer: false });
      expect([out.outside, out.of("permission").length, out.of("file").length]).toEqual([false, 1, 0]);
      expect(out.of("tool_result")[0]!.error).toBe(true);
    });
    test("Ask before edits: asked, and done only when allowed", async () => {
      const yes = await turn(engine, "patch in", { mode: "default", answer: true });
      expect([yes.made, yes.of("permission")[0]!.summary]).toEqual([true, engine === "codex" ? "add made.txt" : "made.txt"]);
      expect((await turn(engine, "patch in", { mode: "default", answer: false })).made).toBe(false);
    });
    test("a command asks, showing what will run", async () => {
      const t = await turn(engine, "command", { answer: true });
      // the question comes after its row and the words before it
      expect(t.events.findIndex((e) => e.type === "tool")).toBeLessThan(t.events.findIndex((e) => e.type === "permission"));
      expect(t.of("tool")[0]).toMatchObject({ name: "Bash", summary: "bun test" });
      expect(t.of("permission")[0]!.input).toContain("bun test");
      expect(t.of("tool_result")[0]!.error).toBe(false);
    });
    test("Read only refuses without asking; Bypass doesn't ask", async () => {
      const ro = await turn(engine, "patch in, command", { mode: "ask" });
      expect([ro.made, ro.of("permission").length]).toEqual([false, 0]);
      const by = await turn(engine, "patch out", { mode: "bypass" });
      expect([by.outside, by.of("permission").length]).toEqual([true, 0]);
    });
    test("Plan ends with the plan card", async () => {
      const t = await turn(engine, "hi", { mode: "plan" });
      expect(t.of("plan")[0]!.text).toBe(engine === "codex" ? "Hello" : "LookingHello");
    });
    test("not signed in: says how to", async () => {
      process.env.PV_SIGNED_OUT = "1";
      try {
        const t = await turn(engine, "hi");
        expect(JSON.stringify(t.events)).toContain(engine === "codex" ? "codex login" : "GEMINI_API_KEY");
        expect(t.of("result").some((r) => r.ok)).toBe(false);
      } finally {
        delete process.env.PV_SIGNED_OUT;
      }
    });
  });

test("the sandbox and approvals Codex starts with, and Gemini's refusal of writes, follow the mode", async () => {
  const start = async (mode: string) => (await turn("codex", "hi", { mode })).sent.find((m) => m.method === "thread/start")!.params;
  expect(await start("ask")).toMatchObject({ sandbox: "read-only", approvalPolicy: "never" });
  expect(await start("default")).toMatchObject({ sandbox: "workspace-write", approvalPolicy: "untrusted" });
  const rules = async (mode?: string) => (await turn("gemini", "hi", { mode })).sent[0]!.policy;
  expect(await rules("ask")).toContain("read-only mode");
  expect(await rules()).not.toContain("deny");
});

test("a stop while a question waits ends the turn as stopped", async () => {
  for (const engine of ["codex", "gemini"] as const) {
    const dir = join(tmp, `proj${n++}`);
    mkdirSync(dir);
    const stop = new AbortController();
    const seen: string[] = [];
    await runAgent({ path: dir, prompt: "patch in", engine, mode: "default" }, (e) => (seen.push(e.type), e.type === "permission" && stop.abort()), { watch: false, signal: stop.signal });
    expect(seen).toContain("cancelled");
    expect(existsSync(join(dir, "made.txt"))).toBe(false);
  }
});

const CODEX_ROLE = 'name = "planner"\ndescription = "Plans"\nmodel = "gpt-b"\nmodel_reasoning_effort = "high"\ndeveloper_instructions = """\nPlan it first."""\n';
const GEMINI_ROLE = "---\nname: planner\ndescription: Plans\nmodel: gemini-x\ntools: [read_file, write_file]\n---\n\nPlan it first.\n";
const SKILL = "---\nname: notes\ndescription: Notes\n---\n\nWrite the notes in verse.\n";

test("ENG-1 Codex and Gemini take on a role of their own: its instructions, model and limits", async () => {
  const c = await turn("codex", "hi", { files: { ".codex/agents/planner.toml": CODEX_ROLE }, more: { agent: "planner" } });
  const start = c.sent.find((m) => m.method === "thread/start")!.params!;
  expect(start.model).toBe("gpt-b");
  expect(start.developerInstructions).toContain("Plan it first.");
  expect(c.sent.find((m) => m.method === "turn/start")!.params!.effort).toBe("high");
  expect(c.of("session")[0]!.agent).toBe("planner");
  // the effort set in the app, in Codex's words
  expect((await turn("codex", "hi", { more: { effort: "max" } })).sent.find((m) => m.method === "turn/start")!.params!.effort).toBe("xhigh");
  // the model picked for the conversation wins
  expect((await turn("codex", "hi", { files: { ".codex/agents/planner.toml": CODEX_ROLE }, more: { agent: "planner", model: "gpt-a" } })).sent.find((m) => m.method === "thread/start")!.params!.model).toBe("gpt-a");

  const g = await turn("gemini", "hi", { files: { ".gemini/agents/planner.md": GEMINI_ROLE }, more: { agent: "planner" } });
  expect(g.sent[0]!.args).toContain("gemini-x");
  expect(JSON.stringify(g.sent.find((m) => m.method === "session/prompt")!.params!.prompt)).toContain("Plan it first.");
  const refused = g.sent[0]!.policy!;
  expect(refused).toContain('"run_shell_command"');
  expect(refused).toContain('"mcp_*"');
  expect(refused).not.toContain('"write_file"');
});

test("ENG-1 a role that only reads can't write in any mode, and one that isn't there is said", async () => {
  for (const mode of ["edit", "auto", "bypass"]) {
    const c = await turn("codex", "patch in", { mode, more: { agent: "reviewer" } });
    expect(c.sent.find((m) => m.method === "thread/start")!.params).toMatchObject({ sandbox: "read-only", approvalPolicy: "never" });
    expect(c.made).toBe(false);
    expect((await turn("gemini", "patch in", { mode, more: { agent: "reviewer" } })).made).toBe(false);
  }
  const none = await turn("codex", "hi", { files: { ".claude/agents/mine.md": "---\nname: mine\n---\nx" }, more: { agent: "mine" } }).catch((e: Error) => e);
  // nothing was started at all: the stand-in wrote no log
  expect(none).toBeInstanceOf(Error);
});

test("ENG-2 a skill named with / is handed over, and one switched off isn't", async () => {
  const files = { ".agents/skills/notes/SKILL.md": SKILL };
  const c = await turn("codex", "use /notes on src/notes", { files });
  expect(c.sent.find((m) => m.method === "turn/start")!.params!.input).toEqual([
    { type: "skill", name: "notes", path: join(c.dir, ".agents/skills/notes/SKILL.md") },
    { type: "text", text: "use $notes on src/notes", text_elements: [] },
  ]);
  const off = await turn("codex", "/notes", { files, more: { skillsOff: ["notes"] } });
  expect(off.sent[0]!.args).toEqual(["-c", 'skills.config=[{name="notes",enabled=false}]', "app-server"]);
  expect(off.sent.find((m) => m.method === "turn/start")!.params!.input).toHaveLength(1);

  const g = await turn("gemini", "/notes please", { files: { ".gemini/skills/notes/SKILL.md": SKILL } });
  expect(JSON.stringify(g.sent.find((m) => m.method === "session/prompt")!.params!.prompt)).toContain("Write the notes in verse.");
  expect(g.sent[0]!.args).toContain(join(g.dir, ".gemini/skills/notes"));
  const gOff = await turn("gemini", "/notes please", { files: { ".gemini/skills/notes/SKILL.md": SKILL }, more: { skillsOff: ["notes"] } });
  expect(gOff.sent[0]!.policy).toContain('\\"name\\":\\"(?:notes)\\"');
  expect(JSON.stringify(gOff.sent.find((m) => m.method === "session/prompt")!.params!.prompt)).not.toContain("in verse");
});

test("ENG-4 a role's skills go with it: whole when the session starts, by name after that, and not when switched off", async () => {
  const line = "Skills of this role: notes, write-contracts, gone. Use them whenever the work calls for them.";
  const cx = { ".codex/agents/planner.toml": `name = "planner"\ndescription = "P"\ndeveloper_instructions = """\nPlan.\n\n${line}"""\n`, ".agents/skills/notes/SKILL.md": SKILL };
  const input = (t: Awaited<ReturnType<typeof turn>>) => t.sent.find((m) => m.method === "turn/start")!.params!.input as { type: string; name?: string }[];
  const dev = (t: Awaited<ReturnType<typeof turn>>) => String(t.sent.find((m) => /^thread\/(start|resume)$/.test(m.method ?? ""))!.params!.developerInstructions);
  const c = await turn("codex", "hi", { files: cx, more: { agent: "planner" } });
  expect(input(c).filter((i) => i.type === "skill").map((i) => i.name)).toEqual(["notes"]);
  expect(dev(c)).toContain("Your role works with these skills: $write-contracts, $notes.");
  // the app's own has no file: its text goes along
  expect(dev(c)).toContain("## Find what matters");
  const again = await turn("codex", "hi", { files: cx, resume: "0123abcd-0000", more: { agent: "planner" } });
  expect(input(again)).toHaveLength(1);
  expect(dev(again)).toContain("$notes");
  expect(dev(again)).not.toContain("## Find what matters");
  const off = await turn("codex", "hi", { files: cx, more: { agent: "planner", skillsOff: ["notes"] } });
  expect(input(off)).toHaveLength(1);
  const g = await turn("gemini", "hi", { files: { ".gemini/agents/planner.md": `---\nname: planner\ndescription: P\n---\n\nPlan.\n\n${line}\n`, ".gemini/skills/notes/SKILL.md": SKILL }, more: { agent: "planner" } });
  const said = JSON.stringify(g.sent.find((m) => m.method === "session/prompt")!.params!.prompt);
  expect(said).toContain("Write the notes in verse.");
  expect(said).toContain("Your role works with the skill");
});

test("ENG-3 a parallel step writes its one file and nothing else, in every mode", async () => {
  for (const engine of ["codex", "gemini"] as const)
    for (const mode of ["edit", "auto", "bypass"]) {
      expect((await turn(engine, "patch in", { mode, more: { lane: "a", scope: "made.txt" } })).made).toBe(true);
      const other = await turn(engine, "patch in", { mode, more: { lane: "a", scope: "other.txt" } });
      expect([other.made, other.of("permission").length]).toEqual([false, 0]);
    }
  // Codex: no edit goes ahead by the sandbox alone, and a copy's sandbox is the copy
  expect(codexMode("auto", "scope")).toEqual({ approvalPolicy: "untrusted", sandbox: "read-only" });
  expect(codexMode("bypass", "copy")).toMatchObject({ sandbox: "workspace-write", config: { "sandbox_workspace_write.writable_roots": [] } });
  expect(codexMode("ask", "scope").sandbox).toBe("read-only");
  // Gemini: asked even where the user always allows edits
  expect((await turn("gemini", "hi", { more: { lane: "a", scope: "made.txt" } })).sent[0]!.policy).toContain('decision = "ask_user"');
});

const resume = "0199aaaa-0000-7000-8000-000000000001";
for (const engine of ["codex", "gemini"] as const)
  test(`IDE-90 ${engine} is asked aside what may come next, and the conversation doesn't see it`, async () => {
    const t = await turn(engine, "hi", { resume, more: { suggest: true } });
    expect(await suggestionFor({ path: t.dir })).toBe("run the tests");
    // the turn itself is as ever: one answer, one result, nothing asked
    expect(t.events.filter((e) => e.type === "result" || e.type === "permission").length).toBe(1);
    expect(t.of("text").some((e) => /run the/.test(e.text))).toBe(false);
    expect(t.events.at(-1)?.type).toBe("done");
    const sent = readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l) as { method?: string; params?: Record<string, unknown> });
    if (engine === "codex") expect(sent.find((m) => m.method === "thread/fork")!.params).toMatchObject({ threadId: resume, ephemeral: true, sandbox: "read-only", approvalPolicy: "never" });
    else expect(sent.filter((m) => m.params?.sessionId === "s2").map((m) => m.params!.modelId ?? "asked")).toEqual(["gemini-9-flash-lite", "asked"]);
    // given once
    expect(await suggestionFor({ path: t.dir })).toBeNull();
  });

test("IDE-90 nothing extra is asked of them after a first answer, for a plan, or when it wasn't wanted", async () => {
  for (const engine of ["codex", "gemini"] as const)
    for (const o of [{ more: { suggest: true } }, { resume, mode: "plan", more: { suggest: true } }, { resume }]) {
      const t = await turn(engine, "hi", o);
      expect(await suggestionFor({ path: t.dir })).toBeNull();
      expect(readFileSync(log, "utf8")).not.toMatch(/thread\/fork|"s2"|aside/);
    }
});

test("an unknown assistant is refused", () => {
  expect(parseAgentRequest({ path: tmp, prompt: "hi", engine: "other" })).toHaveProperty("error");
  expect(parseAgentRequest({ path: tmp, prompt: "hi", engine: "codex", model: "gpt-6.2-sol" })).not.toHaveProperty("error");
});

test("the status looks only for the tools asked about; models come from the tool", async () => {
  const s = await agentStatusFor(new URLSearchParams("engines=codex,nope"));
  expect(s.engines).toEqual({ codex: { path: join(tmp, "codex") } });
  expect((await agentStatusFor(new URLSearchParams())).engines).toBeUndefined();
  expect(await engineModels("codex")).toEqual({ status: 200, body: { models: [{ id: "gpt-a", label: "GPT A" }, { id: "gpt-b", label: "gpt-b" }] } });
  expect(await engineModels("gemini")).toEqual({ status: 200, body: { models: [{ id: "auto", label: "Auto" }] } });
  expect((await engineModels("claude")).status).toBe(400);
  process.env.PERVIDERE_CODEX_PATH = join(tmp, "nowhere");
  expect(await findEngine("codex", true)).toEqual({ path: null, error: `PERVIDERE_CODEX_PATH is not an executable file: ${join(tmp, "nowhere")}` });
  process.env.PERVIDERE_CODEX_PATH = join(tmp, "codex");
  await findEngine("codex", true);
});

test("words for what they run", () => {
  expect(plainCommand({ command: "/bin/bash -lc 'touch a'" })).toBe("touch a");
  expect(plainCommand({ command: "git status" })).toBe("git status");
  expect(toolOf({ kind: "edit", title: "" })).toEqual({ name: "Edit", input: {} });
  expect(filesOf({ locations: [{ path: "/a" }, { path: "/a" }] })).toEqual(["/a"]);
});

test("Codex updates the model's instructions before implementing a plan, only when changed", async () => {
  const resume = "fedcba01-9";
  await turn("codex", "think", { resume, mode: "plan" });
  const changed = await turn("codex", "implement", { resume, mode: "edit" });
  const methods = changed.sent.map((m) => m.method);
  expect(methods.indexOf("thread/inject_items")).toBeGreaterThan(methods.indexOf("thread/resume"));
  expect(methods.indexOf("thread/inject_items")).toBeLessThan(methods.indexOf("turn/start"));
  expect(JSON.stringify(changed.sent.find((m) => m.method === "thread/inject_items"))).toContain("Mode: Accept edits");
  expect((await turn("codex", "continue", { resume, mode: "edit" })).sent.some((m) => m.method === "thread/inject_items")).toBe(false);
});

test("Codex invalidates a pending approval when the patch changes and describes the new operation", async () => {
  const t = await turn("codex", "revision", { mode: "default" });
  const [first, next] = t.of("permission");
  expect(JSON.parse(first!.input).changes[0]).toMatchObject({ file: "old.txt", operation: "delete" });
  expect(JSON.parse(next!.input).changes[0]).toEqual({ file: "new.txt", operation: "move", destination: "moved.txt", diff: "changed" });
  expect(next!.id).not.toBe(first!.id);
  expect(t.of("permission_done").map((e) => e.allowed)).toEqual([false, false]);
  expect(t.of("tool_result")[0]?.error).toBe(true);
  expect(t.of("file")).toHaveLength(0);
});

test("Codex distinguishes creation from deletion and shows the command directory", async () => {
  const t = await turn("codex", "patch in command", { mode: "default", answer: false });
  expect(JSON.parse(t.of("permission")[0]!.input).changes[0].operation).toBe("add");
  expect(t.of("permission")[1]?.summary).toContain("/nested");
});

test("Codex gets answers by question id and the chat retains no answers", async () => {
  const t = await turn("codex", "questions", { mode: "plan" });
  expect(t.of("permission")[0]?.questions?.[1]?.isSecret).toBe(true);
  expect(t.of("result")[0]?.ok).toBe(true);
  expect(JSON.stringify(t.events)).not.toContain("private");
});

test("Codex passes an MCP server's form on, except in a mode that only reads", async () => {
  const t = await turn("codex", "form");
  expect(t.of("permission")[0]).toMatchObject({ form: { server: "tracker", message: "Details?" }, questions: [{ id: "points", input: "integer" }] });
  expect(t.form).toEqual({ action: "accept", content: { points: 5 }, _meta: null });
  const read = await turn("codex", "form", { mode: "ask" });
  expect(read.of("permission")).toHaveLength(0);
  expect(read.form).toMatchObject({ action: "decline" });
});

test("Codex can interrupt a turn without a local stop", async () => {
  const t = await turn("codex", "interrupted");
  expect(t.events.slice(-2).map((e) => e.type)).toEqual(["cancelled", "done"]);
  expect(t.of("result")).toHaveLength(0);
});

test("an unresponsive RPC expires without waiting for the worker to exit", async () => {
  const rpc = new RpcProcess({
    command: process.execPath, args: ["-e", "setInterval(() => {}, 1000)"], cwd: tmp, env: process.env,
    requestTimeoutMs: 50, onNotification: () => {}, onExit: () => {}, onRequest: async () => ({}),
  });
  try {
    await expect(rpc.request("model/list", {})).rejects.toThrow("model/list timed out");
  } finally {
    rpc.close();
  }
});

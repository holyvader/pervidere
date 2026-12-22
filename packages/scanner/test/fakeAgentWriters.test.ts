import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HookCallback, Options } from "@anthropic-ai/claude-agent-sdk";
import { fakeQuery, settingsOf } from "../src/fakeAgent.ts";

/** F0.1–F0.3: [[put]], [[setline]], [[rm]] through the same hook and folder rules as [[write]]. */
let tmp: string;
let dir: string;
beforeAll(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-f0w-")));
  dir = join(tmp, "p");
  mkdirSync(dir);
  process.env.PERVIDERE_FAKE_AGENT = "1";
});
afterAll(() => {
  delete process.env.PERVIDERE_FAKE_AGENT;
  rmSync(tmp, { recursive: true, force: true });
});

async function run(prompt: string, o: Options = {}) {
  const texts: string[] = [];
  const files: string[] = [];
  const post: HookCallback = async (input) => {
    files.push(String((input as { tool_input: { file_path: string } }).tool_input.file_path));
    return { continue: true };
  };
  const hooks = { ...(o.hooks ?? {}), PostToolUse: [{ matcher: "Edit|Write", hooks: [post] }] };
  for await (const m of fakeQuery({ prompt, options: { cwd: dir, permissionMode: "acceptEdits", ...o, hooks } })) {
    const msg = m as { type: string; message?: { content: { type: string; text?: string }[] } };
    if (msg.type === "assistant") for (const b of msg.message!.content) if (b.type === "text") texts.push(b.text!);
  }
  return { texts, files, last: texts.at(-1) };
}
const deny = (reason: string): Options => ({
  hooks: { PreToolUse: [{ matcher: "Edit|Write", hooks: [async () => ({ hookSpecificOutput: { hookEventName: "PreToolUse" as const, permissionDecision: "deny" as const, permissionDecisionReason: reason } })] }] },
});

describe("fake agent: whole-file edits (F0)", () => {
  test("F0.1 [[put]] writes the text + newline and runs PostToolUse; a deny writes nothing", async () => {
    const r = await run("[[put a.txt hello world]]");
    expect(readFileSync(join(dir, "a.txt"), "utf8")).toBe("hello world\n");
    expect(r.files).toEqual([join(dir, "a.txt")]);
    const d = await run("[[put b.txt nope]]", deny("no way"));
    expect(d.last).toBe("fake-edit denied: no way");
    expect(existsSync(join(dir, "b.txt"))).toBe(false);
  });
  test("F0.2 [[setline]] changes one line; a missing line or file writes nothing", async () => {
    writeFileSync(join(dir, "l.txt"), "one\ntwo\nthree\n");
    await run("[[setline l.txt 2 X Y]]");
    expect(readFileSync(join(dir, "l.txt"), "utf8")).toBe("one\nX Y\nthree\n");
    expect((await run("[[setline l.txt 9 Z]]")).last).toBe("fake-error no such line");
    expect((await run("[[setline missing.txt 1 Z]]")).last).toBe("fake-error no such line");
    expect(readFileSync(join(dir, "l.txt"), "utf8")).toBe("one\nX Y\nthree\n");
  });
  test("F0.3 [[rm]] removes a regular file inside cwd; `..` and outside paths are refused", async () => {
    writeFileSync(join(dir, "r.txt"), "x");
    await run("[[rm r.txt]]");
    expect(existsSync(join(dir, "r.txt"))).toBe(false);
    writeFileSync(join(tmp, "outside.txt"), "x");
    expect((await run("[[rm ../outside.txt]]")).last).toBe("fake-error bad path");
    expect((await run(`[[rm ${join(tmp, "outside.txt")}]]`)).last).toBe("fake-edit denied: outside the folder");
    expect(existsSync(join(tmp, "outside.txt"))).toBe(true);
  });
  test("step= targets them like the other directives", async () => {
    await run('step "dev-a"\n[[put s.txt A step=dev-a]] [[put s2.txt B step=dev-b]]');
    expect(existsSync(join(dir, "s.txt"))).toBe(true);
    expect(existsSync(join(dir, "s2.txt"))).toBe(false);
  });
  test("[[settings]] reports blockWritesOutsideWorkingDirectories only when set (A3)", () => {
    expect(settingsOf({ settings: { blockWritesOutsideWorkingDirectories: true } } as Options).blockWritesOutsideWorkingDirectories).toBe(true);
    expect("blockWritesOutsideWorkingDirectories" in settingsOf({})).toBe(false);
  });
});

import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TerminalEvent, TerminalInfo } from "@pervidere/schema";
import { closeTerminal, followTerminals, resizeTerminal, shellEnv, shellOf, stopAllTerminals, tail } from "../src/terminal.ts";
import { terminalRequest } from "../src/terminalApi.ts";

const dir = realpathSync(mkdtempSync(join(tmpdir(), "pv-term-")));
const post = (op: string, body: unknown, method = "POST", type = "application/json") => terminalRequest(op, method, type, async () => body);
afterAll(stopAllTerminals);

/** Follows the terminals; `until` waits for output to match. */
function follow() {
  const events: TerminalEvent[] = [];
  const stop = followTerminals((e) => events.push(e));
  const text = (id: string) => events.map((e) => (e.type === "out" && e.id === id ? e.text : "")).join("");
  const until = async (ok: () => boolean) => {
    for (let i = 0; i < 200 && !ok(); i++) await Bun.sleep(25);
    expect(ok()).toBe(true);
  };
  return { events, stop, text, until };
}

describe("terminal", () => {
  test("a shell in the folder: what's typed runs, its size follows, its end is told", async () => {
    const f = follow();
    const r = await post("open", { project: dir, cols: 91, rows: 21 });
    expect(r.status).toBe(200);
    const { id } = r.body as TerminalInfo;
    await post("input", { id, data: "pwd; stty size; echo $((40+2))ok\r" });
    await f.until(() => f.text(id).includes("42ok"));
    expect(f.text(id)).toContain(dir);
    expect(f.text(id)).toContain("21 91");
    resizeTerminal(id, 60, 12);
    await post("input", { id, data: "stty size\r" });
    await f.until(() => f.text(id).includes("12 60"));
    // a page that connects now gets what was printed
    const late = follow();
    const hello = late.events[0]!;
    expect(hello.type === "hello" && hello.terminals.find((t) => t.id === id)?.output).toContain("42ok");
    late.stop();
    await post("input", { id, data: "exit 3\r" });
    await f.until(() => f.events.some((e) => e.type === "exit" && e.terminal.id === id && e.terminal.exitCode === 3));
    expect((await post("input", { id, data: "x" })).status).toBe(400);
    expect(await closeTerminal(id)).toEqual({ ok: true });
    f.stop();
  }, 20_000);

  test("closing one with a program running asks first", async () => {
    const f = follow();
    const { id } = (await post("open", { project: dir })).body as TerminalInfo;
    await post("input", { id, data: "echo re''ady; sleep 60\r" });
    await f.until(() => f.text(id).includes("ready"));
    await Bun.sleep(200);
    expect((await post("close", { id })).body).toEqual({ busy: "sleep" });
    expect((await post("close", { id, force: true })).body).toEqual({ ok: true });
    expect(f.events.some((e) => e.type === "gone" && e.id === id)).toBe(true);
    f.stop();
  }, 20_000);

  test("only a JSON POST with a full path to a folder opens one", async () => {
    expect((await post("open", { project: dir }, "GET")).status).toBe(405);
    expect((await post("open", { project: dir }, "POST", "text/plain")).status).toBe(415);
    expect((await post("open", { project: "relative" })).status).toBe(400);
    expect((await post("open", { project: dir, cwd: "../x" })).status).toBe(400);
    expect((await post("open", { project: join(dir, "missing") })).status).toBe(400);
    expect((await post("run", {})).status).toBe(404);
  });

  test("the shell and its environment", () => {
    expect(shellOf({ SHELL: "/bin/fish" }, "darwin")).toEqual(["/bin/fish", "-l"]);
    expect(shellOf({}, "darwin")).toEqual(["/bin/zsh", "-l"]);
    expect(shellOf({ SHELL: "/bin/bash" }, "linux")).toEqual(["/bin/bash"]);
    const env = shellEnv({ HOME: "/h", NO_COLOR: "1", PERVIDERE_FAKE_AGENT: "1", ELECTRON_RUN_AS_NODE: "1" }, "/bin");
    expect(env).toMatchObject({ HOME: "/h", PATH: "/bin", TERM: "xterm-256color", LANG: "en_US.UTF-8" });
    expect(Object.keys(env)).not.toContain("NO_COLOR");
    expect(Object.keys(env)).not.toContain("PERVIDERE_FAKE_AGENT");
    expect(Object.keys(env)).not.toContain("ELECTRON_RUN_AS_NODE");
  });

  test("kept output starts at a line", () => {
    expect(tail("aaa\nbbb\nccc", 6)).toBe("ccc");
    expect(tail("short", 10)).toBe("short");
  });
});

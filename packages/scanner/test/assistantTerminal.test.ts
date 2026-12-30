import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProposedEdit, TerminalEvent, TerminalInfo } from "@pervidere/schema";
import { sessionArgs } from "../src/assistantTerminal.ts";
import { frameReader, openEditorLink } from "../src/editorLink.ts";
import { followTerminals, stopAllTerminals } from "../src/terminal.ts";
import { terminalRequest } from "../src/terminalApi.ts";

const home = realpathSync(mkdtempSync(join(tmpdir(), "pv-chatterm-")));
const dir = join(home, "project");
const saved = { ...process.env };
beforeAll(() => {
  mkdirSync(dir);
  writeFileSync(join(dir, "a.ts"), "one\ntwo\nthree\n");
  Object.assign(process.env, { PERVIDERE_FAKE_AGENT: "1", PERVIDERE_FAKE_CLI: join(import.meta.dir, "fakeCli.ts"), CLAUDE_CONFIG_DIR: join(home, "claude"), TMPDIR: home });
});
afterAll(() => {
  stopAllTerminals();
  for (const k of ["PERVIDERE_FAKE_AGENT", "PERVIDERE_FAKE_CLI", "CLAUDE_CONFIG_DIR", "TMPDIR"]) if (saved[k] === undefined) delete process.env[k];
  else process.env[k] = saved[k];
  rmSync(home, { recursive: true, force: true });
});

const post = async (op: string, body: unknown) => (await terminalRequest(op, "POST", "application/json", async () => body)) as { status: number; body: any };
function follow() {
  const events: TerminalEvent[] = [];
  const stop = followTerminals((e) => events.push(e));
  const text = (id: string) => events.map((e) => (e.type === "out" && e.id === id ? e.text : "")).join("");
  const until = async (ok: () => unknown) => {
    for (let i = 0; i < 300 && !ok(); i++) await Bun.sleep(25);
    if (!ok()) throw new Error(`not seen in ${JSON.stringify(events).slice(-1500)}`);
  };
  const edits = (id: string) => events.flatMap((e) => (e.type === "edit" && e.id === id ? [e.edit] : []));
  return { events, stop, text, until, edits };
}
const chat = (engine: string, more: object = {}) => ({ project: dir, assistant: { engine, root: dir, thread: "main", ...more }, cols: 200, rows: 30 });
const SESSION = "0b8f3a52-5a0f-4a53-9c55-0f7d1c1d2e3f";

describe("an assistant's chat in its own program", () => {
  test("each goes on with the chat's conversation, or begins one that can be gone on with", () => {
    expect(sessionArgs("claude", SESSION, "x")).toEqual({ args: ["--resume", SESSION], session: SESSION });
    expect(sessionArgs("gemini", undefined, SESSION)).toEqual({ args: ["--session-id", SESSION], session: SESSION });
    expect(sessionArgs("codex", SESSION, "x")).toEqual({ args: ["resume", SESSION], session: SESSION });
    expect(sessionArgs("codex", undefined, "x")).toEqual({ args: [] });
  });

  for (const engine of ["claude", "gemini"] as const)
    test(`${engine}: its edit waits for your answer, takes your changes, and knows what is included`, async () => {
      const f = follow();
      const { status, body } = await post("open", chat(engine));
      expect(status).toBe(200);
      const { id, assistant } = body as TerminalInfo;
      expect(assistant).toMatchObject({ engine, root: dir, thread: "main", linked: true });
      await f.until(() => f.text(id).includes("connected"));
      // one program for a chat
      expect((await post("open", chat(engine))).body.id).toBe(id);

      await post("point", { id, at: { file: "a.ts", from: 2, to: 3 } });
      await Bun.sleep(150);
      await post("input", { id, data: "where\r" });
      await f.until(() => f.text(id).includes("a.ts|two\\nthree"));
      await post("point", { id, at: null });
      await Bun.sleep(150);
      await post("input", { id, data: "where\r" });
      await f.until(() => f.text(id).includes("included: nothing"));
      expect((await post("point", { id, at: { file: "../out.ts" } })).status).toBe(400);

      await post("input", { id, data: "edit a.ts\r" });
      await f.until(() => f.edits(id).length === 1);
      const [first] = f.edits(id) as [ProposedEdit];
      expect(first).toMatchObject({ file: "a.ts", before: "one\ntwo\nthree\n", after: "one\ntwo\nthree\n// added by the fake cli\n" });
      // a page that connects now is told of it
      const late = follow();
      const hello = late.events[0]!;
      expect(hello.type === "hello" && hello.terminals.find((t) => t.id === id)?.edits?.[0]?.id).toBe(first.id);
      late.stop();
      expect((await post("answer", { id, edit: first.id, text: "mine\n" })).status).toBe(200);
      await f.until(() => f.text(id).includes("wrote a.ts"));
      expect(readFileSync(join(dir, "a.ts"), "utf8")).toBe("mine\n");
      expect(f.events.some((e) => e.type === "edit-gone" && e.edit === first.id)).toBe(true);
      expect((await post("answer", { id, edit: first.id, text: "again" })).status).toBe(400);

      await post("input", { id, data: "edit new.ts\r" });
      await f.until(() => f.edits(id).length === 2);
      expect(f.edits(id)[1]).toMatchObject({ file: "new.ts", before: "", isNew: true });
      await post("answer", { id, edit: f.edits(id)[1]!.id, text: null });
      await f.until(() => f.text(id).includes("refused new.ts"));
      expect(existsSync(join(dir, "new.ts"))).toBe(false);

      const closed = await post("close", { id });
      expect(closed.body.ok).toBe(true);
      if (engine === "claude") expect(closed.body.kept).toBe(true);
      await f.until(() => f.events.some((e) => e.type === "gone" && e.id === id));
      writeFileSync(join(dir, "a.ts"), "one\ntwo\nthree\n");
      f.stop();
    }, 30_000);

  test("codex runs without the link, and going on with a conversation is asked by its id only", async () => {
    const f = follow();
    const { id, assistant } = (await post("open", chat("codex", { resume: SESSION }))).body as TerminalInfo;
    expect(assistant!.linked).toBeUndefined();
    await f.until(() => f.text(id).includes(`fake cli [resume ${SESSION}] alone`));
    await post("close", { id });
    for (const bad of [{ resume: "--yolo" }, { thread: "../x" }, { engine: "sh" }]) expect((await post("open", chat("claude", bad))).status).toBe(400);
    f.stop();
  }, 20_000);
});

describe("the editor's link", () => {
  const none = { proposed: () => {}, settled: () => {}, problems: async () => [] };
  test("SEC-11 only a program with the token gets in, from this computer and no web page; its file is the user's own and goes with it", async () => {
    const c = await openEditorLink("claude", dir, none);
    const port = c.env.CLAUDE_CODE_SSE_PORT!;
    const file = join(home, "claude", "ide", `${port}.lock`);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const { authToken } = JSON.parse(readFileSync(file, "utf8"));
    const tries = (headers: Record<string, string>) =>
      new Promise<boolean>((done) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}`, { headers } as never);
        ws.onopen = () => (done(true), ws.close());
        ws.onerror = () => done(false);
      });
    const key = "x-claude-code-ide-authorization";
    expect(await tries({ [key]: authToken })).toBe(true);
    expect(await tries({})).toBe(false);
    expect(await tries({ [key]: "0".repeat(48) })).toBe(false);
    expect(await tries({ [key]: authToken, Origin: "https://evil.example" })).toBe(false);
    expect(await tries({ [key]: authToken, Host: `evil.example:${port}` })).toBe(false);
    c.close();
    expect(existsSync(file)).toBe(false);

    const g = await openEditorLink("gemini", dir, none);
    const url = `http://127.0.0.1:${g.env.GEMINI_CLI_IDE_SERVER_PORT}/mcp`;
    const init = (headers: Record<string, string>) => fetch(url, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }) }).then((r) => r.status);
    const Authorization = `Bearer ${g.env.GEMINI_CLI_IDE_AUTH_TOKEN}`;
    expect(await init({ Authorization })).toBe(200);
    expect(await init({})).toBe(401);
    expect(await init({ Authorization, Origin: "https://evil.example" })).toBe(403);
    const found = readdirSync(home, { recursive: true }).map(String).filter((f) => f.includes("gemini-ide-server-"));
    expect(found.length).toBe(1);
    expect(statSync(join(home, found[0]!)).mode & 0o777).toBe(0o600);
    g.close();
    expect(existsSync(join(home, found[0]!))).toBe(false);
  });

  test("messages are read whole however they arrive", () => {
    const got: string[] = [];
    let closed = 0;
    const read = frameReader({ message: (t) => got.push(t), ping: () => {}, close: () => closed++ });
    const masked = (op: number, text: string, fin = true) => {
      const data = Buffer.from(text);
      const mask = Buffer.from([1, 2, 3, 4]);
      const head = data.length < 126 ? Buffer.from([(fin ? 0x80 : 0) | op, 0x80 | data.length]) : Buffer.from([(fin ? 0x80 : 0) | op, 0x80 | 126, data.length >> 8, data.length & 255]);
      return Buffer.concat([head, mask, data.map((b, i) => b ^ mask[i & 3]!)]);
    };
    const all = Buffer.concat([masked(1, "hello"), masked(1, "zażółć ".repeat(60)), masked(1, "in ", false), masked(0, "two")]);
    for (const b of all) read(Buffer.from([b]));
    expect(got).toEqual(["hello", "zażółć ".repeat(60), "in two"]);
    // (a client's frames are masked: another isn't one)
    read(Buffer.from([0x81, 1, 65]));
    expect(closed).toBe(1);
  });
});

#!/usr/bin/env bun
/**
 * A stand-in for the assistants' own programs (Claude Code, Gemini CLI, Codex) in the app's terminal: it
 * prints what it was started with, connects to the editor as they do and does what a line typed asks:
 *   edit <file>   proposes an edit (a line added), and writes the file when it's accepted
 *   where         what is included in the editor
 *   problems <f>  the file's problems
 *   work          prints for a while · fail · exit
 * Run by the server with PERVIDERE_FAKE_CLI (assistantTerminal.ts), only beside the fake agent.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";

const args = process.argv.slice(2);
const say = (s: string) => process.stdout.write(`${s}\r\n`);
const env = process.env;
let place = "nothing";
let seq = 0;
const waiting = new Map<number, (r: { content?: { text: string }[]; isError?: boolean }) => void>();
let send: ((m: object) => void) | undefined;
let settleGemini: ((text: string | undefined) => void) | undefined;
type Message = { id?: number; method?: string; params?: Record<string, any>; result?: any };

function heard(m: Message) {
  if (m.id !== undefined && waiting.has(m.id)) {
    waiting.get(m.id)!(m.result);
    waiting.delete(m.id);
  } else if (m.method === "selection_changed") place = m.params!.filePath ? `${m.params!.filePath}|${m.params!.text}` : "nothing";
  else if (m.method === "ide/contextUpdate") {
    const f = m.params!.workspaceState.openFiles[0];
    place = f ? `${f.path}|${f.selectedText ?? ""}` : "nothing";
  } else if (m.method === "ide/diffAccepted") settleGemini?.(m.params!.content);
  else if (m.method === "ide/diffRejected") settleGemini?.(undefined);
}
const ask = (method: string, params: object) =>
  new Promise<any>((done) => {
    const id = ++seq;
    waiting.set(id, done);
    send!({ jsonrpc: "2.0", id, method, params });
  });
const tool = (name: string, a: object) => ask("tools/call", { name, arguments: a });

if (env.CLAUDE_CODE_SSE_PORT) {
  const port = env.CLAUDE_CODE_SSE_PORT;
  const lock = JSON.parse(readFileSync(join(env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), "ide", `${port}.lock`), "utf8"));
  const ws = new WebSocket(`ws://127.0.0.1:${port}`, { headers: { "x-claude-code-ide-authorization": lock.authToken } } as never);
  ws.onmessage = (e) => heard(JSON.parse(String(e.data)));
  await new Promise((ok) => (ws.onopen = ok));
  send = (m) => ws.send(JSON.stringify(m));
} else if (env.GEMINI_CLI_IDE_SERVER_PORT) {
  const url = `http://127.0.0.1:${env.GEMINI_CLI_IDE_SERVER_PORT}/mcp`;
  const headers: Record<string, string> = { Authorization: `Bearer ${env.GEMINI_CLI_IDE_AUTH_TOKEN}`, "Content-Type": "application/json" };
  const init = await fetch(url, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: 0, method: "initialize", params: {} }) });
  headers["Mcp-Session-Id"] = init.headers.get("mcp-session-id")!;
  send = (m) => void fetch(url, { method: "POST", headers, body: JSON.stringify(m) }).then(async (r) => r.status === 200 && heard((await r.json()) as Message));
  void (async () => {
    const stream = await fetch(url, { headers });
    let held = "";
    for await (const part of stream.body!.pipeThrough(new TextDecoderStream() as never) as unknown as AsyncIterable<string>) {
      held += part;
      for (let at = held.indexOf("\n\n"); at >= 0; at = held.indexOf("\n\n")) {
        const data = /^data: (.*)$/m.exec(held.slice(0, at));
        held = held.slice(at + 2);
        if (data) heard(JSON.parse(data[1]!));
      }
    }
  })();
}
if (send) {
  if (env.CLAUDE_CODE_SSE_PORT) await ask("initialize", { protocolVersion: "2025-06-18" });
  await ask("tools/list", {});
}

const at = args.indexOf("--session-id") + 1 || args.indexOf("--resume") + 1;
/** The conversation's file, as Claude Code keeps one once something is said. */
const keep = () => {
  if (!at || !args[at] || !env.CLAUDE_CONFIG_DIR) return;
  const dir = join(env.CLAUDE_CONFIG_DIR, "projects", "fake");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${args[at]}.jsonl`), "{}\n");
};

say(`fake cli [${args.join(" ")}] ${send ? "connected" : "alone"}`);
const lines = createInterface({ input: process.stdin, output: process.stdout, prompt: "> " });
lines.prompt();
for await (const line of lines) {
  const [what, name = ""] = line.trim().split(/\s+/);
  if (what === "exit") process.exit(0);
  if (what === "fail") process.exit(3);
  if (what) keep();
  const file = resolve(name);
  if (what === "edit") {
    const text = `${existsSync(file) ? readFileSync(file, "utf8") : ""}// added by the fake cli\n`;
    say(`Do you want to make this edit to ${name}?`);
    let answer: string | undefined;
    if (env.GEMINI_CLI_IDE_SERVER_PORT) {
      const settled = new Promise<string | undefined>((ok) => (settleGemini = ok));
      await tool("openDiff", { filePath: file, newContent: text });
      answer = await settled;
    } else if (send) {
      const r = await tool("openDiff", { old_file_path: file, new_file_path: file, new_file_contents: text, tab_name: `✻ ${name}` });
      answer = r.content?.[0]?.text === "FILE_SAVED" ? r.content[1].text : undefined;
    }
    if (answer !== undefined) writeFileSync(file, answer);
    say(answer === undefined ? `refused ${name}` : `wrote ${name}`);
  } else if (what === "where") say(`included: ${place.replaceAll("\n", "\\n")}`);
  else if (what === "problems") say(`problems: ${(await tool("getDiagnostics", { uri: `file://${file}` })).content[0].text}`);
  else if (what === "work") for (let i = 0; i < 40; i++) (process.stdout.write("."), await Bun.sleep(150));
  else if (what) say(`said: ${line.trim()}`);
  lines.prompt();
}

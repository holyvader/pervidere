import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { homedir, tmpdir } from "node:os";
import { delimiter, isAbsolute, join, relative, sep } from "node:path";
import type { Duplex } from "node:stream";
import { fileURLToPath } from "node:url";
import type { AgentEngine, ProposedEdit } from "@pervidere/schema";

/*
 * What an assistant's own program, run in a terminal here (terminal.ts), finds in an editor: its edits
 * shown as a diff to accept or reject, the file or lines you include, a file's problems. A small MCP server
 * for that one terminal, on this computer only (127.0.0.1, a port and a token of its own):
 *   - Claude Code: MCP over a WebSocket, found through `<claude's folder>/ide/<port>.lock` and
 *     CLAUDE_CODE_SSE_PORT. Its docs describe the connection (code.claude.com/docs/en/jetbrains) but not the
 *     messages; those are what Claude Code 2.1.358 was seen to send (and coder/claudecode.nvim's PROTOCOL.md).
 *   - Gemini CLI: MCP over HTTP, as its ide-companion-spec.md says.
 * Codex has no such door for other editors: it runs without one. A program that can't connect (another
 * version, say) works on as in any terminal.
 */

export interface EditorPlace {
  /** A full path. */
  file: string;
  /** The lines pointed at (1-based, both included) and their text. */
  lines?: { from: number; to: number; text: string };
}
export interface LinkHooks {
  proposed: (p: ProposedEdit) => void;
  /** Answered, taken back, or the program is gone. */
  settled: (id: string) => void;
  /** A file's problems, as the editor lists them. */
  problems: (file: string) => Promise<{ line: number; col: number; endLine?: number; endCol?: number; message: string; code?: number; warning?: boolean }[]>;
}
export interface EditorLink {
  env: Record<string, string>;
  /** The file or lines included now (none: nothing is). */
  place: (at: EditorPlace | undefined) => void;
  /** Your answer to an edit: its text as you left it, or no. False: it isn't waiting any more. */
  answer: (id: string, text: string | undefined) => boolean;
  close: () => void;
}
type LinkedEngine = Exclude<AgentEngine, "codex">;
export const linksTo = (engine: AgentEngine): engine is LinkedEngine => engine !== "codex";

/** The longest file shown as a diff here; a longer one the program shows itself. */
const MAX_TEXT = 2_000_000;
const MAX_MESSAGE = 16_000_000;

interface Rpc {
  id?: string | number;
  method?: string;
  params?: Record<string, unknown>;
}
type Send = (message: object) => void;
type Handle = (m: Rpc, from: Send, respond?: Send) => Promise<void>;
interface Waiting {
  edit: ProposedEdit;
  /** The program's name for it (Claude Code's tab, Gemini's file). */
  tab: string;
  from: Send;
  done: (text: string | undefined) => void;
}

const text = (...parts: string[]) => ({ content: parts.map((t) => ({ type: "text", text: t })) });
const failed = (why: string) => ({ ...text(why), isError: true });
const str = (v: unknown) => (typeof v === "string" ? v : undefined);

/** A file as it is now; "" for one that isn't there yet, undefined when it can't be shown. */
function current(file: string): { text: string; isNew?: true } | undefined {
  try {
    if (!statSync(file).isFile() || statSync(file).size > MAX_TEXT) return undefined;
    const t = readFileSync(file, "utf8");
    return t.includes("\0") ? undefined : { text: t };
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ENOENT" ? { text: "", isNew: true } : undefined;
  }
}

const same = (a: string | undefined, b: string) => {
  const [x, y] = [a ?? "", b].map((s) => createHash("sha256").update(s).digest());
  return timingSafeEqual(x!, y!);
};

export async function openEditorLink(engine: LinkedEngine, cwd: string, hooks: LinkHooks): Promise<EditorLink> {
  const token = randomBytes(24).toString("hex");
  const waiting = new Map<string, Waiting>();
  const clients = new Set<Send>();
  let place: EditorPlace | undefined;

  const settle = (id: string, answer?: string) => {
    const w = waiting.get(id);
    if (!w) return false;
    waiting.delete(id);
    hooks.settled(id);
    w.done(answer);
    return true;
  };
  const drop = (fits: (w: Waiting) => boolean) => {
    for (const [id, w] of waiting) if (fits(w)) settle(id);
  };
  /** An edit put up for your answer; a string: why it can't be shown here. */
  const propose = (file: string, after: string, tab: string, from: Send, done: Waiting["done"]): string | undefined => {
    if (!isAbsolute(file)) return "A full path is needed";
    const before = current(file);
    if (!before || after.length > MAX_TEXT) return "This file can't be shown as a diff here";
    drop((w) => w.from === from && w.tab === tab);
    const rel = relative(cwd, file);
    const edit: ProposedEdit = { id: `edit-${randomBytes(6).toString("hex")}`, file: rel.startsWith("..") || isAbsolute(rel) ? file : rel.split(sep).join("/"), before: before.text, after, ...(before.isNew ? { isNew: true } : {}) };
    waiting.set(edit.id, { edit, tab, from, done });
    hooks.proposed(edit);
    return undefined;
  };

  const placeMessage = (): object => {
    const { file, lines } = place ?? {};
    if (engine === "gemini")
      return { method: "ide/contextUpdate", params: { workspaceState: { openFiles: file ? [{ path: file, timestamp: Date.now(), isActive: true, ...(lines ? { selectedText: lines.text, cursor: { line: lines.from, character: 1 } } : {}) }] : [], isTrusted: true } } };
    const end = lines ? { line: lines.to - 1, character: lines.text.split("\n").at(-1)!.length } : { line: 0, character: 0 };
    return { method: "selection_changed", params: { text: lines?.text ?? "", filePath: file ?? null, ...(file ? { fileUrl: `file://${file}` } : {}), selection: lines ? { start: { line: lines.from - 1, character: 0 }, end, isEmpty: false } : null } };
  };

  const problems = async (file: string | undefined) => {
    if (!file) return [];
    const found = await hooks.problems(file).catch(() => []);
    return [
      {
        uri: `file://${file}`,
        diagnostics: found.map((p) => ({
          message: p.message,
          severity: p.warning ? "Warning" : "Error",
          range: { start: { line: p.line - 1, character: p.col }, end: { line: (p.endLine ?? p.line) - 1, character: p.endCol ?? p.col } },
          source: "ts",
          ...(p.code ? { code: String(p.code) } : {}),
        })),
      },
    ];
  };

  const call = async (name: string | undefined, a: Record<string, unknown>, from: Send): Promise<object> => {
    if (engine === "gemini") {
      const file = str(a.filePath);
      if (!file) return failed("filePath is required");
      if (name === "openDiff") {
        const why = propose(file, str(a.newContent) ?? "", file, from, (t) => from({ jsonrpc: "2.0", ...(t === undefined ? { method: "ide/diffRejected", params: { filePath: file } } : { method: "ide/diffAccepted", params: { filePath: file, content: t } }) }));
        return why ? failed(why) : { content: [] };
      }
      if (name !== "closeDiff") return failed(`No tool ${name}`);
      const open = [...waiting.values()].find((w) => w.tab === file);
      // (closed by the program, not refused by you: it isn't told a "no")
      if (open) open.done = () => {};
      drop((w) => w.tab === file);
      return text(JSON.stringify({ content: open?.edit.after ?? current(file)?.text ?? "" }));
    }
    if (name === "openDiff") {
      const file = str(a.old_file_path) ?? str(a.new_file_path);
      if (!file) return failed("old_file_path is required");
      return new Promise((done) => {
        const why = propose(str(a.new_file_path) ?? file, str(a.new_file_contents) ?? "", str(a.tab_name) ?? file, from, (t) => done(t === undefined ? text("DIFF_REJECTED", str(a.tab_name) ?? "") : text("FILE_SAVED", t)));
        if (why) done(failed(why));
      });
    }
    if (name === "close_tab") return drop((w) => w.from === from && w.tab === a.tab_name), text("TAB_CLOSED");
    if (name === "closeAllDiffTabs") {
      const n = [...waiting.values()].filter((w) => w.from === from).length;
      drop((w) => w.from === from);
      return text(`CLOSED_${n}_DIFF_TABS`);
    }
    if (name === "getDiagnostics") {
      const uri = str(a.uri);
      let file = place?.file;
      if (uri) file = uri.startsWith("file:") ? fileURLToPath(uri) : uri;
      return text(JSON.stringify(await problems(file)));
    }
    return failed(`No tool ${name}`);
  };

  const s = (names: string[], required = names) => ({ type: "object", properties: Object.fromEntries(names.map((n) => [n, { type: "string" }])), required });
  const tools =
    engine === "gemini"
      ? [
          { name: "openDiff", description: "Shows an edit as a diff to accept or reject", inputSchema: s(["filePath", "newContent"]) },
          { name: "closeDiff", description: "Closes a file's diff", inputSchema: s(["filePath"]) },
        ]
      : [
          { name: "openDiff", description: "Shows an edit as a diff to accept or reject", inputSchema: s(["old_file_path", "new_file_path", "new_file_contents", "tab_name"]) },
          { name: "close_tab", description: "Closes a diff", inputSchema: s(["tab_name"]) },
          { name: "closeAllDiffTabs", description: "Closes every diff", inputSchema: s([]) },
          { name: "getDiagnostics", description: "Problems the editor shows in a file", inputSchema: s(["uri"], []) },
        ];

  /** One message of the program's (`from`), answered when it is a request (`respond`: over HTTP, in its own response). */
  const handle: Handle = async (m, from, respond = from) => {
    if (m.id === undefined) return;
    const reply = (result: object) => respond({ jsonrpc: "2.0", id: m.id, result });
    if (m.method === "initialize") return reply({ protocolVersion: str(m.params?.protocolVersion) ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "pervidere", version: "1" } });
    if (m.method === "ping") return reply({});
    if (m.method === "tools/list") {
      reply({ tools });
      // (Claude Code listens to what is pointed at only once it has the tools)
      if (place) setTimeout(() => clients.has(from) && from({ jsonrpc: "2.0", ...placeMessage() }), 100);
      return;
    }
    if (m.method === "tools/call") return reply(await call(str(m.params?.name), (m.params?.arguments ?? {}) as Record<string, unknown>, from).catch((e: Error) => failed(e.message)));
    if (m.method) respond({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "Method not found" } });
  };

  const server = createServer();
  const sockets = new Set<Duplex>();
  if (engine === "gemini") serveHttp(server, token, clients, handle, (from) => drop((w) => w.from === from));
  else serveSocket(server, token, clients, sockets, handle, (from) => drop((w) => w.from === from));
  await new Promise<void>((ok, no) => server.once("error", no).listen(0, "127.0.0.1", ok));
  server.unref?.();
  const { port } = server.address() as { port: number };
  let found: string | undefined;
  try {
    found = engine === "gemini" ? geminiFile(port, token, cwd) : claudeFile(port, token, cwd);
  } catch (e) {
    server.close();
    throw e;
  }
  const forget = () => rmSync(found!, { force: true });
  process.once("exit", forget);

  return {
    env:
      engine === "gemini"
        ? { GEMINI_CLI_IDE_SERVER_PORT: String(port), GEMINI_CLI_IDE_WORKSPACE_PATH: cwd, GEMINI_CLI_IDE_AUTH_TOKEN: token, GEMINI_CLI_IDE_PID: String(process.pid) }
        : { CLAUDE_CODE_SSE_PORT: String(port), ENABLE_IDE_INTEGRATION: "true" },
    place: (at) => {
      if (JSON.stringify(at) === JSON.stringify(place)) return;
      place = at;
      for (const send of clients) send({ jsonrpc: "2.0", ...placeMessage() });
    },
    answer: (id, answer) => settle(id, answer),
    close: () => {
      process.off("exit", forget);
      forget();
      drop(() => true);
      for (const c of sockets) c.destroy();
      server.close();
      server.closeAllConnections?.();
    },
  };
}

/** MCP over HTTP: a session per client; what isn't an answer goes over the stream it keeps open (GET). */
function serveHttp(http: Server, secret: string, open: Set<Send>, handle: Handle, gone: (from: Send) => void) {
  const sessions = new Map<string, { send: Send; stream?: ServerResponse; early: object[] }>();
  http.on("request", (req: IncomingMessage, res: ServerResponse) => {
    const end = (status: number, body?: object, headers: Record<string, string> = {}) => void res.writeHead(status, { ...(body ? { "Content-Type": "application/json" } : {}), ...headers }).end(body ? JSON.stringify(body) : undefined);
    if (req.headers.origin || !ownHost(req)) return end(403);
    if (!same(req.headers.authorization, `Bearer ${secret}`)) return end(401);
    if (req.url?.split("?")[0] !== "/mcp") return end(404);
    const id = String(req.headers["mcp-session-id"] ?? "");
    const known = sessions.get(id);
    if (req.method === "GET") {
      if (!known) return end(400);
      known.stream?.end();
      known.stream = res;
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store" });
      res.write(": open\n\n");
      for (const m of known.early.splice(0)) known.send(m);
      const ping = setInterval(() => res.write(": ping\n\n"), 25_000);
      ping.unref?.();
      res.on("close", () => {
        clearInterval(ping);
        if (known.stream !== res) return;
        known.stream = undefined;
        gone(known.send);
      });
      return;
    }
    if (req.method === "DELETE") {
      if (known) {
        sessions.delete(id);
        open.delete(known.send);
        known.stream?.end();
        gone(known.send);
      }
      return end(200);
    }
    if (req.method !== "POST") return end(405);
    readAll(req)
      .then((body) => {
        const m = JSON.parse(body) as Rpc;
        let session = known;
        const headers: Record<string, string> = {};
        if (m.method === "initialize") {
          const made: NonNullable<typeof known> = { early: [], send: (msg) => void (made.stream ? made.stream.write(`event: message\ndata: ${JSON.stringify(msg)}\n\n`) : made.early.length < 20 && made.early.push(msg)) };
          const own = randomBytes(12).toString("hex");
          sessions.set(own, made);
          open.add(made.send);
          session = made;
          headers["Mcp-Session-Id"] = own;
        }
        if (!session) return end(404);
        if (m.id === undefined || !m.method) return end(202);
        return handle(m, session.send, (answer) => end(200, answer, headers));
      })
      .catch(() => !res.headersSent && end(400));
  });
}

/** Only a client that came to this computer's own address (a page with a name of its own pointed here doesn't). */
const ownHost = (req: IncomingMessage) => /^(127\.0\.0\.1|localhost|host\.docker\.internal)(:\d+)?$/.test(req.headers.host ?? "");

const readAll = (req: IncomingMessage) =>
  new Promise<string>((ok, no) => {
    const parts: Buffer[] = [];
    let size = 0;
    req.on("data", (d: Buffer) => ((size += d.length) > MAX_MESSAGE ? (no(new Error("too long")), req.destroy()) : parts.push(d)));
    req.on("end", () => ok(Buffer.concat(parts).toString("utf8")));
    req.on("error", no);
  });

// ---- a WebSocket, as much of it as this needs (RFC 6455: whole text messages, ping, close) -----------

function frame(op: number, data: Buffer): Buffer {
  const n = data.length;
  const head = n < 126 ? Buffer.from([0x80 | op, n]) : n < 65536 ? Buffer.from([0x80 | op, 126, n >> 8, n & 255]) : Buffer.alloc(10);
  if (n >= 65536) {
    head[0] = 0x80 | op;
    head[1] = 127;
    head.writeBigUInt64BE(BigInt(n), 2);
  }
  return Buffer.concat([head, data]);
}

/** Frames read out of what arrives, in whatever pieces. */
export function frameReader(on: { message: (text: string) => void; ping: (data: Buffer) => void; close: () => void }) {
  let held: Buffer = Buffer.alloc(0);
  let parts: Buffer[] = [];
  let size = 0;
  return (chunk: Buffer) => {
    held = Buffer.concat([held, chunk]);
    for (;;) {
      if (held.length < 2) return;
      const [a, b] = [held[0]!, held[1]!];
      let n = b & 127;
      let at = 2;
      if (n === 126) {
        if (held.length < 4) return;
        n = held.readUInt16BE(2);
        at = 4;
      } else if (n === 127) {
        if (held.length < 10) return;
        const long = held.readBigUInt64BE(2);
        if (long > BigInt(MAX_MESSAGE)) return on.close();
        n = Number(long);
        at = 10;
      }
      // (a client's frames are always masked)
      if (!(b & 128) || size + n > MAX_MESSAGE) return on.close();
      if (held.length < at + 4 + n) return;
      const mask = held.subarray(at, at + 4);
      const data = Buffer.from(held.subarray(at + 4, at + 4 + n));
      for (let i = 0; i < n; i++) data[i]! ^= mask[i & 3]!;
      held = held.subarray(at + 4 + n);
      const op = a & 15;
      if (op === 8) return on.close();
      if (op === 9) on.ping(data);
      if (op > 2) continue;
      parts.push(data);
      size += n;
      if (!(a & 128)) continue;
      const whole = Buffer.concat(parts).toString("utf8");
      parts = [];
      size = 0;
      on.message(whole);
    }
  };
}

function serveSocket(http: Server, secret: string, open: Set<Send>, sockets: Set<Duplex>, handle: Handle, gone: (from: Send) => void) {
  http.on("request", (_req, res: ServerResponse) => res.writeHead(426).end());
  http.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const key = req.headers["sec-websocket-key"];
    const token = req.headers["x-claude-code-ide-authorization"];
    if (req.headers.origin || !ownHost(req) || typeof key !== "string" || !same(typeof token === "string" ? token : undefined, secret)) return void socket.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
    const accept = createHash("sha1").update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
    const mcp = /\bmcp\b/.test(String(req.headers["sec-websocket-protocol"] ?? "")) ? "Sec-WebSocket-Protocol: mcp\r\n" : "";
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n${mcp}\r\n`);
    sockets.add(socket);
    const send: Send = (m) => void (socket.writable && socket.write(frame(1, Buffer.from(JSON.stringify(m)))));
    open.add(send);
    const end = () => {
      if (!sockets.delete(socket)) return;
      open.delete(send);
      gone(send);
      socket.destroy();
    };
    const read = frameReader({
      message: (t) => {
        try {
          void handle(JSON.parse(t) as Rpc, send);
        } catch {
          end();
        }
      },
      ping: (d) => void socket.write(frame(10, d)),
      close: end,
    });
    socket.on("data", read);
    socket.on("close", end);
    socket.on("end", end);
    socket.on("error", end);
    if (head.length) read(head);
  });
}

// ---- how the program finds it: a file only this user reads, with the token ----------------------------

/** Written whole or not at all, and never through somebody else's link. */
function writeOwn(dir: string, name: string, data: object): string {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const at = lstatSync(dir);
  if (!at.isDirectory() || (process.getuid && at.uid !== process.getuid())) throw new Error(`${dir} isn't your own folder`);
  const file = join(dir, name);
  const tmp = `${file}.${randomBytes(4).toString("hex")}.tmp`;
  writeFileSync(tmp, JSON.stringify(data), { mode: 0o600, flag: "wx" });
  renameSync(tmp, file);
  return file;
}
const claudeFile = (port: number, authToken: string, cwd: string) =>
  writeOwn(join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), "ide"), `${port}.lock`, { pid: process.pid, workspaceFolders: [cwd], ideName: "Pervidere", transport: "ws", authToken });
function geminiFile(port: number, authToken: string, cwd: string) {
  const dir = process.platform === "win32" ? join(tmpdir(), "gemini", "ide") : join(tmpdir(), `gemini-ide-${process.getuid!()}`);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32" && !lstatSync(dir).isSymbolicLink() && lstatSync(dir).uid === process.getuid!()) chmodSync(dir, 0o700);
  return writeOwn(dir, `gemini-ide-server-${process.pid}-${port}.json`, { port, workspacePath: [cwd].join(delimiter), authToken, ideInfo: { name: "pervidere", displayName: "Pervidere" } });
}

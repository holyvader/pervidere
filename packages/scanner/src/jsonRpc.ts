import { type ChildProcess, spawn } from "node:child_process";
import { createInterface } from "node:readline";

/*
 * JSON-RPC 2.0 over a child process's stdin / stdout, one message a line: how the Codex app server and
 * Gemini CLI's ACP mode both talk (codexQuery.ts, geminiQuery.ts). No shell; the tool's stderr goes to
 * the log. Closing ends the process: its stdin first, then SIGTERM, then SIGKILL.
 */

export class RpcError extends Error {
  constructor(
    message: string,
    readonly code?: number,
  ) {
    super(message);
  }
}

type Params = Record<string, unknown>;

export interface RpcOptions {
  command: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  onNotification: (method: string, params: Params) => void;
  /** Only short RPC acknowledgements should set this. Gemini's session/prompt spans a whole turn. */
  requestTimeoutMs?: number;
  /** A request from the tool: its result (a throw answers with an error). */
  onRequest: (method: string, params: Params, id: number | string) => Promise<unknown>;
  onStderr?: (line: string) => void;
  /** The process ended by itself (never after `close`). */
  onExit: (reason: string) => void;
}

const record = (v: unknown): Params => (v && typeof v === "object" && !Array.isArray(v) ? (v as Params) : {});

export class RpcProcess {
  private child: ChildProcess;
  private next = 1;
  private waiting = new Map<number, { ok: (v: unknown) => void; fail: (e: Error) => void }>();
  private closed = false;
  /** The last lines of stderr: what a tool that dies at once says about it. */
  private tail: string[] = [];

  constructor(private readonly o: RpcOptions) {
    this.child = spawn(o.command, o.args, { cwd: o.cwd, env: o.env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    // a write after the tool died: its exit says why
    this.child.stdin!.on("error", () => {});
    createInterface({ input: this.child.stdout! }).on("line", (line) => this.read(line));
    createInterface({ input: this.child.stderr! }).on("line", (line) => {
      if (!line.trim()) return;
      this.tail = [...this.tail.slice(-4), line];
      o.onStderr?.(line);
    });
    this.child.on("error", (e) => this.ended(e.message));
    this.child.on("close", (code, signal) => this.ended(`It stopped unexpectedly (${signal ?? `exit code ${code}`})${this.tail.length ? `: ${this.tail.at(-1)!.slice(0, 300)}` : ""}`));
  }

  private ended(reason: string) {
    const mine = this.closed;
    this.closed = true;
    for (const w of this.waiting.values()) w.fail(new Error(reason));
    this.waiting.clear();
    if (!mine) this.o.onExit(reason);
  }

  private write(m: Params) {
    if (!this.closed) this.child.stdin!.write(`${JSON.stringify({ jsonrpc: "2.0", ...m })}\n`);
  }

  private read(line: string) {
    let m: Params;
    try {
      m = record(JSON.parse(line));
    } catch {
      return; // not a message (a banner, a warning on stdout)
    }
    if (typeof m.method === "string") {
      if (m.id === undefined) return this.o.onNotification(m.method, record(m.params));
      const id = m.id;
      if (typeof id !== "number" && typeof id !== "string") return;
      void this.o.onRequest(m.method, record(m.params), id).then(
        (result) => this.write({ id, result: result ?? {} }),
        (e: unknown) => this.write({ id, error: { code: -32601, message: e instanceof Error ? e.message : String(e) } }),
      );
      return;
    }
    const w = typeof m.id === "number" ? this.waiting.get(m.id) : undefined;
    if (!w) return;
    this.waiting.delete(m.id as number);
    if (m.error) {
      const e = record(m.error);
      w.fail(new RpcError(typeof e.message === "string" ? e.message : "Unknown error", typeof e.code === "number" ? e.code : undefined));
    } else w.ok(m.result);
  }

  request(method: string, params: Params): Promise<Params> {
    if (this.closed) return Promise.reject(new Error("It isn't running"));
    const id = this.next++;
    let timer: ReturnType<typeof setTimeout> | undefined;
    return new Promise<unknown>((ok, fail) => {
      this.waiting.set(id, { ok, fail });
      if (this.o.requestTimeoutMs) {
        timer = setTimeout(() => {
          if (this.waiting.delete(id)) fail(new RpcError(`${method} timed out after ${this.o.requestTimeoutMs} ms`));
        }, this.o.requestTimeoutMs);
      }
      this.write({ id, method, params });
    }).finally(() => clearTimeout(timer)).then(record);
  }

  notify(method: string, params?: Params) {
    this.write({ method, ...(params ? { params } : {}) });
  }

  close() {
    if (this.child.exitCode !== null || this.child.signalCode !== null) return;
    this.closed = true;
    for (const w of this.waiting.values()) w.fail(new Error("Stopped"));
    this.waiting.clear();
    this.child.stdin!.end();
    this.child.kill("SIGTERM");
    const t = setTimeout(() => this.child.kill("SIGKILL"), 3000);
    t.unref();
    this.child.once("exit", () => clearTimeout(t));
  }
}

/** A queue read with `for await`: what a tool's callbacks push, in order, until `end` (or `fail`). */
export class Feed<T> implements AsyncIterable<T> {
  private items: T[] = [];
  private wake: (() => void) | undefined;
  private over = false;
  private error: Error | undefined;

  push(...items: T[]) {
    if (this.over) return;
    this.items.push(...items);
    this.wake?.();
  }
  end() {
    this.over = true;
    this.wake?.();
  }
  fail(e: Error) {
    if (this.over) return;
    this.error = e;
    this.end();
  }
  async *[Symbol.asyncIterator]() {
    for (;;) {
      while (this.items.length) yield this.items.shift()!;
      if (this.over) {
        if (this.error) throw this.error;
        return;
      }
      await new Promise<void>((ok) => (this.wake = ok));
      this.wake = undefined;
    }
  }
}

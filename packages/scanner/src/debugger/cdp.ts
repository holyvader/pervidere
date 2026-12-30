/*
 * Chrome DevTools Protocol, as little as the live preview's debugger needs: commands with replies and
 * events, over one connection to the browser, with flat sessions (`sessionId`) for the targets it
 * attaches to (the preview's frame). Two ways in:
 * - a browser's debugging WebSocket (Chrome or Chromium started with `--remote-debugging-port`, the
 *   tests' headless Chromium): `PERVIDERE_CDP=<port or ws:// URL>`;
 * - the desktop app's own window (Electron's `webContents.debugger`), relayed by its main process
 *   over a pipe to the sidecar (`pipeTransport`): no port is opened.
 */

export interface CdpEvent {
  method: string;
  params: Record<string, unknown>;
  sessionId?: string;
}

/** A line to and from the browser: a command (`id`), its reply (`id` + result / error), or an event (`method`). */
export interface CdpMessage {
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
  sessionId?: string;
  result?: Record<string, unknown>;
  error?: { message: string };
}

/** Where the messages go: send one, hear each one, know when it's gone. */
export interface Transport {
  send(msg: CdpMessage): void;
  onMessage(fn: (msg: CdpMessage) => void): void;
  onClose(fn: (why: string) => void): void;
  close(): void;
}

export class Cdp {
  private next = 1;
  private waiting = new Map<number, { ok: (r: Record<string, unknown>) => void; fail: (e: Error) => void; method: string }>();
  private listeners = new Set<(e: CdpEvent) => void>();
  closed: string | undefined;

  constructor(private transport: Transport) {
    transport.onMessage((m) => {
      if (m.id !== undefined) {
        const w = this.waiting.get(m.id);
        if (!w) return;
        this.waiting.delete(m.id);
        if (m.error) w.fail(new Error(`${w.method}: ${m.error.message}`));
        else w.ok(m.result ?? {});
      } else if (m.method) {
        const e: CdpEvent = { method: m.method, params: m.params ?? {}, ...(m.sessionId ? { sessionId: m.sessionId } : {}) };
        for (const l of this.listeners) l(e);
      }
    });
    transport.onClose((why) => {
      this.closed = why;
      for (const w of this.waiting.values()) w.fail(new Error(`The browser connection closed (${why})`));
      this.waiting.clear();
      for (const l of this.listeners) l({ method: "pervidere.closed", params: { why } });
    });
  }

  send<T = Record<string, unknown>>(method: string, params: Record<string, unknown> = {}, sessionId?: string, timeoutMs = 15000): Promise<T> {
    if (this.closed) return Promise.reject(new Error(`The browser connection closed (${this.closed})`));
    const id = this.next++;
    return new Promise<T>((ok, fail) => {
      const timer = setTimeout(() => {
        if (this.waiting.delete(id)) fail(new Error(`${method}: no answer from the browser`));
      }, timeoutMs);
      this.waiting.set(id, {
        method,
        ok: (r) => {
          clearTimeout(timer);
          ok(r as T);
        },
        fail: (e) => {
          clearTimeout(timer);
          fail(e);
        },
      });
      this.transport.send({ id, method, params, ...(sessionId ? { sessionId } : {}) });
    });
  }

  on(fn: (e: CdpEvent) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  close() {
    this.transport.close();
  }
}

/** The browser's WebSocket URL for `PERVIDERE_CDP` (a port on this machine, or a ws:// URL as it is). */
export async function browserSocketUrl(spec: string): Promise<string> {
  if (/^wss?:\/\//.test(spec)) return spec;
  const port = Number(spec);
  if (!Number.isInteger(port) || port <= 0) throw new Error(`The setting PERVIDERE_CDP has to be a port number or a ws:// address, and it is "${spec}". Change it and start the app again.`);
  const res = await fetch(`http://127.0.0.1:${port}/json/version`);
  const info = (await res.json()) as { webSocketDebuggerUrl?: string };
  if (!info.webSocketDebuggerUrl) throw new Error(`No browser debugging endpoint on port ${port}`);
  return info.webSocketDebuggerUrl;
}

/** A WebSocket to a browser's debugging endpoint (Node 22 and Bun have WebSocket built in). */
export function socketTransport(url: string): Promise<Transport> {
  return new Promise((ok, fail) => {
    const ws = new WebSocket(url);
    const onMsg: ((m: CdpMessage) => void)[] = [];
    const onClose: ((why: string) => void)[] = [];
    let open = false;
    ws.onopen = () => {
      open = true;
      ok({
        send: (m) => ws.send(JSON.stringify(m)),
        onMessage: (fn) => onMsg.push(fn),
        onClose: (fn) => onClose.push(fn),
        close: () => ws.close(),
      });
    };
    ws.onmessage = (e) => {
      let m: CdpMessage;
      try {
        m = JSON.parse(String(e.data)) as CdpMessage;
      } catch {
        return;
      }
      for (const fn of onMsg) fn(m);
    };
    ws.onerror = () => {
      if (!open) fail(new Error(`Couldn't connect to the browser at ${url}`));
    };
    ws.onclose = (e) => {
      for (const fn of onClose) fn(e.reason || `code ${e.code}`);
    };
  });
}

/**
 * Messages as JSON lines over a readable and a writable stream (the desktop app's main process
 * relays its window's `webContents.debugger` this way, on the sidecar's fd 3).
 */
export function pipeTransport(input: NodeJS.ReadableStream, output: NodeJS.WritableStream): Transport {
  const onMsg: ((m: CdpMessage) => void)[] = [];
  const onClose: ((why: string) => void)[] = [];
  let buf = "";
  input.setEncoding?.("utf8");
  input.on("data", (chunk: string | Buffer) => {
    buf += String(chunk);
    for (let nl = buf.indexOf("\n"); nl >= 0; nl = buf.indexOf("\n")) {
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      if (!line.trim()) continue;
      try {
        const m = JSON.parse(line) as CdpMessage;
        for (const fn of onMsg) fn(m);
      } catch {
        /* not a message */
      }
    }
  });
  input.on("end", () => onClose.forEach((fn) => fn("the app closed the debugger pipe")));
  return {
    send: (m) => void output.write(JSON.stringify(m) + "\n"),
    onMessage: (fn) => onMsg.push(fn),
    onClose: (fn) => onClose.push(fn),
    close: () => {},
  };
}

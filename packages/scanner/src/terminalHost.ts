#!/usr/bin/env bun
/*
 * The dev server's pseudo-terminals (terminal.ts): Vite runs on Node, which has none, so this small
 * Bun process holds them. Commands come in on stdin and events go out on stdout, a JSON object a
 * line. The server gone (stdin ends), the shells go too.
 */
import { createInterface } from "node:readline";
import { openPty, type Pty, type PtyOptions } from "./pty.ts";

export type HostCommand = { op: "open"; id: string; options: PtyOptions } | { op: "write"; id: string; data: string } | { op: "resize"; id: string; cols: number; rows: number };
export type HostEvent = { type: "started"; id: string; pid: number } | { type: "failed"; id: string; error: string } | { type: "data"; id: string; text: string } | { type: "quiet"; id: string; keys: boolean } | { type: "exit"; id: string; code: number | null };

const ptys = new Map<string, Pty>();
const say = (e: HostEvent) => process.stdout.write(`${JSON.stringify(e)}\n`);

const input = createInterface({ input: process.stdin });
input.on("line", (line) => {
  const c = JSON.parse(line) as HostCommand;
  if (c.op === "write") return ptys.get(c.id)?.write(c.data);
  if (c.op === "resize") return ptys.get(c.id)?.resize(c.cols, c.rows);
  const { id } = c;
  try {
    const pty = openPty(c.options, {
      data: (text) => say({ type: "data", id, text }),
      quiet: (keys) => say({ type: "quiet", id, keys }),
      exit: (code) => {
        ptys.delete(id);
        say({ type: "exit", id, code });
      },
    });
    ptys.set(id, pty);
    say({ type: "started", id, pid: pty.pid });
  } catch (e) {
    say({ type: "failed", id, error: (e as Error).message });
  }
});
input.on("close", () => {
  for (const p of ptys.values()) {
    try {
      process.kill(-p.pid, "SIGHUP");
    } catch {
      /* gone */
    }
  }
  setTimeout(() => process.exit(0), 200);
});

import { execFile } from "node:child_process";
import type { PortListener } from "@pervidere/schema";

/*
 * What listens on a TCP port, and ending it (the Scripts console's "free the port": a dev server
 * that can't start because something — an old run, another terminal — holds its port). macOS /
 * Linux through `lsof`, Windows through `netstat` + `tasklist` / `taskkill`. Never this process.
 */

const run = (cmd: string, args: string[]) =>
  new Promise<string>((ok) => execFile(cmd, args, { windowsHide: true, timeout: 5000, maxBuffer: 4_000_000 }, (_e, out) => ok(String(out ?? ""))));

export const validPort = (port: unknown): port is number => typeof port === "number" && Number.isInteger(port) && port > 0 && port < 65536;

/** The processes listening on `port` (TCP), with their command lines. */
export async function portListeners(port: number): Promise<PortListener[] | { error: string }> {
  if (!validPort(port)) return { error: "Not a port" };
  if (process.platform === "win32") {
    const out = await run("netstat", ["-ano", "-p", "TCP"]);
    const pids = new Set<number>();
    for (const line of out.split(/\r?\n/)) {
      const cols = line.trim().split(/\s+/);
      if (cols.length >= 5 && /LISTEN/i.test(cols[3]!) && cols[1]!.endsWith(`:${port}`)) pids.add(Number(cols[4]));
    }
    const list: PortListener[] = [];
    for (const pid of pids) {
      if (!pid || pid === process.pid) continue;
      const row = (await run("tasklist", ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"])).split(/\r?\n/)[0] ?? "";
      list.push({ pid, command: /^"([^"]*)"/.exec(row)?.[1] ?? `pid ${pid}` });
    }
    return list;
  }
  const out = await run("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-Fp"]);
  const pids = [...new Set(out.split("\n").filter((l) => l.startsWith("p")).map((l) => Number(l.slice(1))))].filter((pid) => pid > 0 && pid !== process.pid);
  const list: PortListener[] = [];
  for (const pid of pids) list.push({ pid, command: (await run("ps", ["-o", "command=", "-p", String(pid)])).trim() || `pid ${pid}` });
  return list;
}

/**
 * Ends the processes listening on `port` among `pids` (the ones the user saw and confirmed): a
 * process no longer on that port is left alone. Asked to quit, then killed after `graceMs`.
 */
export async function freePort(port: number, pids: number[], graceMs = 2000): Promise<{ killed: number[] } | { error: string }> {
  const now = await portListeners(port);
  if ("error" in now) return now;
  const targets = now.map((l) => l.pid).filter((pid) => pids.includes(pid));
  for (const pid of targets) {
    if (process.platform === "win32") await run("taskkill", ["/pid", String(pid), "/T", "/F"]);
    else {
      try {
        process.kill(pid, "SIGTERM");
      } catch {
        /* gone already */
      }
    }
  }
  if (process.platform !== "win32" && targets.length) {
    const deadline = Date.now() + graceMs;
    let left = targets;
    while (left.length && Date.now() < deadline) {
      await new Promise((ok) => setTimeout(ok, 100));
      left = left.filter((pid) => {
        try {
          process.kill(pid, 0);
          return true;
        } catch {
          return false;
        }
      });
    }
    for (const pid of left) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        /* gone */
      }
    }
  }
  return { killed: targets };
}

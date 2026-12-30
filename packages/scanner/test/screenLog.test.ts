import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addOutput, type RunEvent, type RunSummary, type TerminalEvent } from "@pervidere/schema";
import { ScreenLog } from "../src/screenLog.ts";
import { dismissRun, followRun, runScript, stopRun } from "../src/scripts.ts";
import { closeTerminal, followTerminals } from "../src/terminal.ts";
import { terminalRequest } from "../src/terminalApi.ts";

const logOf = (...pieces: string[]) => {
  const s = new ScreenLog();
  return pieces.reduce((log, p) => {
    const d = s.write(p);
    return d ? addOutput(log, d) : log;
  }, "");
};

describe("a terminal's output as a log", () => {
  test("plain lines go on as they are, colours and titles left out, a sequence cut in two too", () => {
    expect(logOf("one\r\ntwo\r\n", "\x1b]0;title\x07\x1b[32mthr", "ee\x1b[3", "9m\r\nfour")).toBe("one\ntwo\nthree\nfour");
  });
  test("a line drawn again is one line: a progress bar, a spinner, a list", () => {
    expect(logOf("get 1%", "\rget 50%", "\rget 100%\r\n", "done\r\n")).toBe("get 100%\ndone\n");
    expect(logOf("a\r\n⠙ Building", "\x1b[1G\x1b[0K⠹ Building", "\x1b[1G\x1b[0K✔ Built\r\nb\r\n")).toBe("a\n✔ Built\nb\n");
    expect(logOf("? Kit\r\n❯ react\r\n  vue\r\n\r\nhelp", "\x1b[2K\x1b[1A\x1b[2K\x1b[1A\x1b[2K\x1b[1A\x1b[2K\x1b[1A\x1b[2K\x1b[G✔ Kit vue", "\r\nnext\r\n")).toBe("✔ Kit vue\nnext\n");
  });
  test("a cleared screen goes on below; a full-screen program is no log", () => {
    expect(logOf("old\r\n", "\x1b[2J\x1b[3J\x1b[Hnew\r\n")).toBe("old\nnew\n");
    expect(logOf("before\r\n", "\x1b[?1049h\x1b[Hedit\r\nme", "\x1b[?1049lafter\r\n")).toBe("before\nafter\n");
  });
  test("however the output is cut, the log ends the same", () => {
    const parts = ["word", "x", "\r\n", "\r", "\x1b[1A", "\x1b[2K", "\x1b[G", "\x1b[3C", "\x1b[0K", "\x1b[31m", "é✔"];
    let seed = 7;
    const next = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
    for (let i = 0; i < 300; i++) {
      const all = Array.from({ length: 40 }, () => parts[next(parts.length)]!).join("");
      const cut: string[] = [];
      for (let at = 0; at < all.length; ) cut.push(all.slice(at, (at += 1 + next(9))));
      expect(logOf(...cut).trimEnd()).toBe(logOf(all).trimEnd());
    }
  });
  test("what waits for a person: a question in line mode, an open line or no cursor when keys are read", () => {
    const at = (text: string, keys: boolean) => {
      const s = new ScreenLog();
      s.write(text);
      return s.waits(keys);
    };
    expect([at("Name: ", false), at("Go on? [y/N] ", false), at("Compiling", false), at("ready\r\n", false)]).toEqual([true, true, false, false]);
    expect([at("? Name", true), at("└\r\n\x1b[?25l", true), at("press h for help\r\n", true)]).toEqual([true, true, false]);
  });
});

const dir = realpathSync(mkdtempSync(join(tmpdir(), "pv-ask-")));
writeFileSync(
  join(dir, "package.json"),
  JSON.stringify({ scripts: { ask: `node ${JSON.stringify(join(import.meta.dir, "fixtures/prompt/ask.mjs"))}`, read: `printf 'Name: '; read n; echo "hi $n"`, colour: `node -p "'depth ' + process.stdout.getColorDepth({ ...process.env, NO_COLOR: undefined }) + ' ci ' + ('CI' in process.env)"`, quiet: "echo ready; sleep 30", long: `node -e "for (let i = 0; i < 20000; i++) console.log('line ' + i)"` } }),
);
writeFileSync(join(dir, "package-lock.json"), "{}");
afterAll(() => rmSync(dir, { recursive: true, force: true }));

async function start(script: string) {
  const run = (await runScript(dir, script)) as RunSummary;
  const seen = { log: "", end: undefined as RunSummary | undefined, asks: 0 };
  followRun(run.id, 0, (e: RunEvent) => {
    if (e.type === "out") seen.log = addOutput(seen.log, e);
    else if (e.type === "asks") seen.asks += e.run.asks ? 1 : 0;
    else seen.end = e.run;
  });
  const until = async (ok: () => unknown) => {
    for (let i = 0; i < 400 && !ok(); i++) await Bun.sleep(25);
    if (!ok()) throw new Error(`not there: ${JSON.stringify(seen.log)}`);
  };
  const type = async (data: string) => expect((await terminalRequest("input", "POST", "application/json", async () => ({ id: run.id, data }))).status).toBe(200);
  return { run, seen, until, type };
}

describe.skipIf(process.platform === "win32")("a script that asks", () => {
  test("IDE-76 a script's question is answered with what is typed: text, then a list with the arrows; the log keeps each question once", async () => {
    const { run, seen, until, type } = await start("ask");
    await until(() => run.asks);
    expect(run).toMatchObject({ terminal: true, asked: true });
    await type("demo\r");
    await until(() => seen.log.includes("❯ react"));
    await until(() => run.asks);
    await type("\x1b[B");
    await until(() => seen.log.includes("❯ vue"));
    await type("\r");
    await until(() => seen.end);
    expect(seen.end).toMatchObject({ status: "exited", exitCode: 0, asked: true });
    expect(seen.end!.asks).toBeUndefined();
    expect(seen.log).toContain("✔ Project name? demo\n✔ Framework? vue\nmade demo with vue\n");
    expect(seen.log.match(/Framework\?/g)).toHaveLength(1);
  }, 20_000);

  test("a shell's own question, and Ctrl+C", async () => {
    const a = await start("read");
    await a.until(() => a.run.asks);
    await a.type("Ada\r");
    await a.until(() => a.seen.end);
    expect(a.seen.log).toContain("Name: Ada\nhi Ada\n");
    const b = await start("ask");
    await b.until(() => b.run.asks);
    await b.type("\x03");
    await b.until(() => b.seen.end);
    expect(b.seen.end!.status).toBe("failed");
  }, 20_000);

  test("a script may use colours, as in a terminal", async () => {
    const { seen, until } = await start("colour");
    await until(() => seen.end);
    // (an empty CI would tell Node there are none)
    expect(seen.log).toContain(`depth 24 ci ${"CI" in process.env}`);
  }, 20_000);

  test("one that only prints isn't said to ask, and all it prints is there at its end", async () => {
    const q = await start("quiet");
    await q.until(() => q.seen.log.includes("ready"));
    await Bun.sleep(600);
    expect(q.run.asks).toBeUndefined();
    stopRun(q.run.id);
    await q.until(() => q.seen.end);
    expect(q.seen.end!.status).toBe("stopped");
    const l = await start("long");
    await l.until(() => l.seen.end);
    expect(l.seen.log).toContain("line 0\n");
    expect(l.seen.log).toContain("line 19999\n");
    expect(l.seen.log.match(/^line \d+$/gm)).toHaveLength(20_000);
  }, 30_000);

  test("its terminal is the run's: closing terminals leaves it, dismissing the run takes it away", async () => {
    const events: TerminalEvent[] = [];
    const stop = followTerminals((e) => events.push(e));
    const { run, until, seen } = await start("quiet");
    expect(events.some((e) => e.type === "open" && e.terminal.id === run.id && e.terminal.script === "quiet")).toBe(true);
    await closeTerminal(run.id, true);
    expect(run.status).toBe("running");
    stopRun(run.id);
    await until(() => seen.end);
    dismissRun(run.id);
    expect(events.some((e) => e.type === "gone" && e.id === run.id)).toBe(true);
    stop();
  }, 20_000);
});

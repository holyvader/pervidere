import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INSTALL_SCRIPT } from "@rae/schema";
import { dismissRun, followRun, LOCAL_URL, listRuns, listScripts, onInspector, runScript, stopRun, type RunEvent, type RunSummary } from "../src/scripts.ts";

const dir = mkdtempSync(join(tmpdir(), "rae-scripts-"));
writeFileSync(
  join(dir, "package.json"),
  JSON.stringify({
    name: "demo",
    scripts: { hello: "echo hello && echo oops 1>&2", fail: "exit 3", serve: "echo 'Local: http://localhost:4321/' && sleep 30", two: "echo 'api on http://localhost:4322/' && echo 'ui at http://127.0.0.1:4323/ and http://localhost:4322/x' && sleep 30", dot: "echo 'listening on http://localhost:3000.' && sleep 30", odd: 42,
      // a wrapper reporting its script was killed, yet exiting 0 (`bun --filter`, some npm setups)
      wrapped: `echo 'error: script "dev" was terminated by signal SIGTERM (Polite quit request)' 1>&2; exit 0`,
      killed: "kill -TERM $$",
      // a Node process started with the inspector on (Debug): its address, and Node's notes about it
      insp: `echo "opts=$NODE_OPTIONS"; printf 'Debugger %s on ws://127.0.0.1:1234/ab-cd\\n' listening 1>&2; printf 'For %s, see: https://nodejs.org/en/docs/inspector\\n' help 1>&2; echo done`,
      // ends on end of stdin (an MCP server on stdio): must keep running as in a terminal
      tty: `bun -e "console.log('stdin tty', !!process.stdin.isTTY, 'stdout tty', !!process.stdout.isTTY, 'cols', process.stdout.columns)"`,
      stdin: `bun -e "process.stdin.once('end', () => { console.log('stdin ended'); process.exit(5) }); process.stdin.resume(); setTimeout(() => { console.log('still here'); process.exit(0) }, 800)"` },
  }),
);
writeFileSync(join(dir, "bun.lock"), "");
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** Everything a run printed, and how it ended. */
function finished(id: string): Promise<{ out: string; run: RunSummary }> {
  return new Promise((done) => {
    let out = "";
    followRun(id, 0, (e: RunEvent) => {
      if (e.type === "out") out += e.text;
      else done({ out, run: e.run });
    });
  });
}

describe("package.json scripts", () => {
  test("lists the scripts (strings only) and the package manager from the lockfile", () => {
    const info = listScripts(dir);
    expect(info).toMatchObject({ dir, name: "demo", manager: "bun", scripts: { hello: "echo hello && echo oops 1>&2", fail: "exit 3" } });
    // the built-in install comes first, with the folder's package manager
    expect(Object.entries((info as { scripts: Record<string, string> }).scripts)[0]).toEqual([INSTALL_SCRIPT, "bun install"]);
    expect("odd" in (info as { scripts: object }).scripts).toBe(false);
    expect(listScripts(join(dir, "nope"))).toHaveProperty("error");
  });

  test("gives package.json's name and version when they are non-empty strings (the Projects panel)", () => {
    const other = mkdtempSync(join(tmpdir(), "rae-pkg-"));
    try {
      writeFileSync(join(other, "package.json"), JSON.stringify({ name: " my-app ", version: "1.2.0" }));
      expect(listScripts(other)).toMatchObject({ name: "my-app", version: "1.2.0" });
      writeFileSync(join(other, "package.json"), JSON.stringify({ name: "", version: 3 }));
      const info = listScripts(other);
      expect("name" in info || "version" in info).toBe(false);
    } finally {
      rmSync(other, { recursive: true, force: true });
    }
  });

  test("runs a script by name: its output, both streams, and how it ended", async () => {
    const run = await runScript(dir, "hello");
    if ("error" in run) throw new Error(run.error);
    const { out, run: end } = await finished(run.id);
    expect(out).toContain("hello");
    expect(out).toContain("oops");
    expect(end).toMatchObject({ status: "exited", exitCode: 0 });

    const bad = await runScript(dir, "fail");
    if ("error" in bad) throw new Error(bad.error);
    expect((await finished(bad.id)).run).toMatchObject({ status: "failed", exitCode: 3 });
  }, 20000);

  test("Debug: the inspector on in NODE_OPTIONS, each address it prints handed to the debugger, Node's notes left out", async () => {
    const seen: string[] = [];
    const before = (globalThis as { __raeInspectorHooks?: unknown }).__raeInspectorHooks;
    onInspector(
      (url, at) => seen.push(`+${url} ${at}`),
      (url) => seen.push(`-${url}`),
    );
    try {
      const run = await runScript(dir, "insp", { debug: true });
      if ("error" in run) throw new Error(run.error);
      expect(run.debug).toBe(true);
      const { out, run: end } = await finished(run.id);
      expect(out).toMatch(/opts=.*--inspect=127\.0\.0\.1:0/);
      expect(out).toContain("done");
      expect(out).not.toContain("Debugger listening");
      expect(out).not.toContain("For help");
      expect(end.inspectors).toEqual(["ws://127.0.0.1:1234/ab-cd"]);
      // added as printed, let go when the run ends
      expect(seen).toEqual([`+ws://127.0.0.1:1234/ab-cd ${dir}`, "-ws://127.0.0.1:1234/ab-cd"]);
      // without Debug: no inspector
      const plain = await runScript(dir, "insp");
      if ("error" in plain) throw new Error(plain.error);
      const p = await finished(plain.id);
      expect(p.out).not.toContain("--inspect");
      expect(p.run.debug).toBeUndefined();
    } finally {
      (globalThis as { __raeInspectorHooks?: unknown }).__raeInspectorHooks = before;
    }
  }, 20000);

  test("a run killed by a signal fails with it, even when its wrapper exits 0", async () => {
    const wrapped = await runScript(dir, "wrapped");
    if ("error" in wrapped) throw new Error(wrapped.error);
    expect((await finished(wrapped.id)).run).toMatchObject({ status: "failed", exitCode: 0, signal: "SIGTERM" });
    const killed = await runScript(dir, "killed");
    if ("error" in killed) throw new Error(killed.error);
    expect((await finished(killed.id)).run).toMatchObject({ status: "failed", signal: "SIGTERM" });
  }, 20000);

  test("stdin stays open, as in a terminal (stdio servers don't quit at once)", async () => {
    const run = await runScript(dir, "stdin");
    if ("error" in run) throw new Error(run.error);
    const { out, run: end } = await finished(run.id);
    expect(out).toContain("still here");
    expect(end).toMatchObject({ status: "exited", exitCode: 0 });
  }, 20000);

  test("a script runs in a terminal, as from the user's shell (macOS / Linux)", async () => {
    if (process.platform === "win32") return;
    const run = await runScript(dir, "tty");
    if ("error" in run) throw new Error(run.error);
    const { out, run: end } = await finished(run.id);
    expect(out).toContain("stdin tty true stdout tty true cols 120");
    expect(out).not.toContain("\r");
    expect(end).toMatchObject({ status: "exited", exitCode: 0 });
  }, 20000);

  test("install: the dependencies, with the folder's package manager", async () => {
    const run = await runScript(dir, INSTALL_SCRIPT);
    if ("error" in run) throw new Error(run.error);
    expect(run.command).toBe("bun install");
    const ended = await finished(run.id);
    expect(ended.run.status).toBe("exited");
  }, 60000);

  test("a finished run can be dismissed (gone from the list); a running one can't", async () => {
    const failed = await runScript(dir, "fail");
    if ("error" in failed) throw new Error(failed.error);
    await finished(failed.id);
    expect(listRuns(dir).some((r) => r.id === failed.id)).toBe(true);
    expect(dismissRun(failed.id)).toEqual({ ok: true });
    expect(listRuns(dir).some((r) => r.id === failed.id)).toBe(false);
    expect(dismissRun(failed.id)).toEqual({ ok: true }); // already gone: fine
    const serving = await runScript(dir, "serve");
    if ("error" in serving) throw new Error(serving.error);
    expect(dismissRun(serving.id)).toHaveProperty("error");
    const ended = finished(serving.id);
    stopRun(serving.id);
    await ended;
  }, 20000);

  test("only scripts the package.json names", async () => {
    expect(await runScript(dir, "rm -rf /")).toHaveProperty("error");
    expect(await runScript(dir, "odd")).toHaveProperty("error");
  });

  test("a dev server: its address is found, it keeps running, and stopping it ends it", async () => {
    const run = await runScript(dir, "serve");
    if ("error" in run) throw new Error(run.error);
    const ended = finished(run.id);
    for (let i = 0; i < 100 && !run.url; i++) await Bun.sleep(50);
    expect(run.url).toBe("http://localhost:4321/");
    expect(run.status).toBe("running");
    // running already: the same run, not a second one
    expect(await runScript(dir, "serve")).toMatchObject({ id: run.id });
    stopRun(run.id);
    // ended by Stop: "stopped", not "failed"
    expect((await ended).run.status).toBe("stopped");
  }, 20000);

  test("an address followed by punctuation is found without it", async () => {
    const run = await runScript(dir, "dot");
    if ("error" in run) throw new Error(run.error);
    const ended = finished(run.id);
    for (let i = 0; i < 100 && !run.url; i++) await Bun.sleep(50);
    expect(run.url).toBe("http://localhost:3000");
    stopRun(run.id);
    await ended;
  }, 20000);

  test("two requests to run a script at once start it once", async () => {
    const [a, b] = await Promise.all([runScript(dir, "serve"), runScript(dir, "serve")]);
    if ("error" in a || "error" in b) throw new Error("couldn't start");
    expect(b.id).toBe(a.id);
    const ended = finished(a.id);
    stopRun(a.id);
    await ended;
  }, 20000);

  test("a run keeps every local address it printed, one per origin, the first as its url", async () => {
    const run = await runScript(dir, "two");
    if ("error" in run) throw new Error(run.error);
    for (let i = 0; i < 50 && (listRuns(dir).find((r) => r.id === run.id)?.urls?.length ?? 0) < 2; i++) await Bun.sleep(50);
    expect(listRuns(dir).find((r) => r.id === run.id)).toMatchObject({ url: "http://localhost:4322/", urls: ["http://localhost:4322/", "http://127.0.0.1:4323/"] });
    const ended = finished(run.id);
    stopRun(run.id);
    await ended;
  }, 20000);

  test("the module loaded again (a dev server restarting) still knows the runs started before", async () => {
    const run = await runScript(dir, "serve");
    if ("error" in run) throw new Error(run.error);
    const again = (await import(`../src/scripts.ts?reload=${Date.now()}`)) as typeof import("../src/scripts.ts");
    expect(again.listRuns(dir).find((r) => r.id === run.id)).toMatchObject({ status: "running" });
    const ended = finished(run.id);
    expect(again.stopRun(run.id)).toBeTruthy();
    expect((await ended).run.status).toBe("stopped");
  }, 20000);

  test("local addresses: trailing punctuation left out, paths kept", () => {
    const find = (t: string) => LOCAL_URL.exec(t)?.[0];
    expect(find("at http://localhost:3000.")).toBe("http://localhost:3000");
    expect(find("at http://localhost:3000, ready")).toBe("http://localhost:3000");
    expect(find("➜ Local: http://localhost:5173/")).toBe("http://localhost:5173/");
    expect(find("see http://127.0.0.1:8080/docs/api.")).toBe("http://127.0.0.1:8080/docs/api");
  });
});

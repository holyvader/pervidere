import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Cdp, type CdpMessage, socketTransport, type Transport } from "../src/debugger/cdp.ts";
import { fromWebkit, scopeType, toWebkit, webkitTransport } from "../src/debugger/webkitAdapter.ts";
import { BUN_INSPECTOR } from "../src/scripts.ts";

/* F3.2: bun's WebKit dialect behind a CDP face. Frames recorded from bun 1.4.4 (the spike). */
const PAUSED: CdpMessage = { method: "Debugger.paused", params: { callFrames: [{ callFrameId: '{"ordinal":0,"injectedScriptId":1}', functionName: "price", location: { scriptId: "2", lineNumber: 8, columnNumber: 2 }, scopeChain: [{ object: { type: "object", objectId: '{"injectedScriptId":1,"id":1}', className: "DebuggerScope" }, type: "closure" }, { object: { type: "object", objectId: '{"injectedScriptId":1,"id":2}' }, type: "closure" }, { object: { type: "object", objectId: '{"injectedScriptId":1,"id":4}' }, type: "globalLexicalEnvironment" }, { object: { type: "object", objectId: '{"injectedScriptId":1,"id":5}' }, type: "global" }], this: { type: "undefined" } }], reason: "Breakpoint", data: { breakpointId: "/tmp/spike/price.test.ts:8:0" } } };

describe("WebKit → CDP", () => {
  test("a pause: reason, hit breakpoint, scope types (first closure = local)", () => {
    const p = fromWebkit(PAUSED).params!;
    expect(p.reason).toBe("other");
    expect(p.hitBreakpoints).toEqual(["/tmp/spike/price.test.ts:8:0"]);
    expect((p.callFrames as { scopeChain: { type: string }[] }[])[0]!.scopeChain.map((s) => s.type)).toEqual(["local", "closure", "script", "global"]);
    expect([scopeType("nestedLexical", false), scopeType("catch", false), scopeType("with", false)]).toEqual(["block", "block", "block"]);
  });
  test("scriptParsed: a file:// URL; bun's inline map kept (its positions are the transpiled code's)", () => {
    const m = fromWebkit({ method: "Debugger.scriptParsed", params: { scriptId: "2", url: "/tmp/spike/price.test.ts", sourceMapURL: "data:application/json;base64,e30=" } });
    expect(m.params).toEqual({ scriptId: "2", url: "file:///tmp/spike/price.test.ts", sourceMapURL: "data:application/json;base64,e30=" });
  });
  test("replies: getProperties' properties → result, wasThrown → exceptionDetails, -32601 → {}", () => {
    expect(fromWebkit({ id: 7, result: { properties: [{ name: "base", value: { type: "number", value: 10 } }] } }, "Runtime.getProperties")).toEqual({ id: 7, result: { result: [{ name: "base", value: { type: "number", value: 10 } }] } });
    expect(fromWebkit({ id: 8, result: { result: { type: "object", description: "ReferenceError: x" }, wasThrown: true } }, "Debugger.evaluateOnCallFrame").result).toMatchObject({ exceptionDetails: { text: "ReferenceError: x" } });
    expect(fromWebkit({ id: 9, error: { message: "'Runtime.runIfWaitingForDebugger' was not found", code: -32601 } as { message: string } })).toEqual({ id: 9, result: {} });
  });
});

describe("CDP → WebKit", () => {
  test("runIfWaitingForDebugger → Inspector.initialized; conditions into options; file URLs into paths; unknown ones local", () => {
    expect(toWebkit({ id: 1, method: "Runtime.runIfWaitingForDebugger", params: {} })).toEqual({ id: 1, method: "Inspector.initialized", params: {} });
    expect(toWebkit({ id: 2, method: "Debugger.setBreakpointByUrl", params: { url: "file:///a/b.test.ts", lineNumber: 4, condition: "x > 1" } })).toEqual({ id: 2, method: "Debugger.setBreakpointByUrl", params: { url: "/a/b.test.ts", lineNumber: 4, options: { condition: "x > 1" } } });
    expect(toWebkit({ id: 3, method: "Debugger.setInstrumentationBreakpoint", params: {} })).toBe("local");
  });
  test("the transport: Inspector.enable before Debugger.enable, local answers, replies translated by the method asked", async () => {
    const sent: CdpMessage[] = [];
    let deliver: (m: CdpMessage) => void = () => {};
    const inner: Transport = { send: (m) => void sent.push(m), onMessage: (fn) => void (deliver = fn), onClose: () => {}, close: () => {} };
    const cdp = new Cdp(webkitTransport(inner));
    const enabled = cdp.send("Debugger.enable");
    expect(sent.map((m) => m.method)).toEqual(["Inspector.enable", "Debugger.enable", "Debugger.setBreakpointsActive"]);
    deliver({ id: sent[0]!.id, result: {} });
    deliver({ id: sent[1]!.id, result: {} });
    await enabled;
    expect(await cdp.send("Debugger.setBlackboxPatterns", { patterns: [] })).toEqual({});
    const props = cdp.send<{ result: unknown[] }>("Runtime.getProperties", { objectId: "o" });
    deliver({ id: sent.at(-1)!.id, result: { properties: [{ name: "tax" }] } });
    expect((await props).result).toEqual([{ name: "tax" }]);
  });
});

// AC0.2 / F3.0: the real thing, skipped without bun on PATH (the spike, kept as a test)
const bun = Bun.which("bun");
describe.skipIf(!bun)("real bun (slow, the F3.0 spike): pauses, locals, step, resume; lines are the transpiled code's", () => {
  test("pause + locals + stepOver through the adapter; a .ts line lands on the transpiled line (why Debug stays off)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rae-bun-debug-"));
    const file = join(dir, "price.test.ts");
    writeFileSync(file, 'import { test, expect } from "bun:test";\ninterface P {\n  n: number;\n}\nfunction price(p: P): number {\n  const base = p.n * 2;\n  const tax = base / 10;\n  return base + tax;\n}\ntest("price", () => {\n  expect(price({ n: 5 })).toBe(11);\n});\n');
    const child = Bun.spawn([bun!, "--inspect-wait=127.0.0.1:0", "--no-orphans", "test", "--timeout=0", "./price.test.ts"], { cwd: dir, stdout: "pipe", stderr: "pipe" });
    try {
      let text = "";
      const reader = child.stderr.getReader();
      let url: string | undefined;
      while (!url) {
        const { value, done } = await reader.read();
        if (done) break;
        text += new TextDecoder().decode(value);
        for (const line of text.split("\n")) url ??= BUN_INSPECTOR.exec(line)?.[1];
      }
      expect(url).toBeTruthy();
      const cdp = new Cdp(webkitTransport(await socketTransport(url!)));
      const paused: Record<string, unknown>[] = [];
      const parsed: Record<string, unknown>[] = [];
      cdp.on((e) => (e.method === "Debugger.paused" ? paused.push(e.params) : e.method === "Debugger.scriptParsed" && parsed.push(e.params)));
      await cdp.send("Debugger.enable");
      await cdp.send("Runtime.enable");
      // bun strips the 3-line interface: `const tax` is .ts line 6 (0-based) but transpiled line 3.
      // A breakpoint at .ts line 6 would land on transpiled line 6 (`test(…)`, module code): the finding.
      await cdp.send("Debugger.setBreakpointByUrl", { url: pathToFileURL(file).href, lineNumber: 3 });
      await cdp.send("Runtime.runIfWaitingForDebugger");
      for (let i = 0; i < 100 && !paused.length; i++) await Bun.sleep(50);
      const frame = (paused[0]!.callFrames as { callFrameId: string; location: { lineNumber: number }; scopeChain: { type: string; object: { objectId: string } }[] }[])[0]!;
      expect(frame.location.lineNumber).toBe(3);
      expect((paused[0]!.callFrames as { functionName: string }[])[0]!.functionName).toBe("price");
      expect(String(parsed.find((p) => String(p.url).endsWith("price.test.ts"))?.sourceMapURL)).toStartWith("data:application/json;base64,");
      expect(frame.scopeChain[0]!.type).toBe("local");
      const props = await cdp.send<{ result: { name: string; value?: { value?: unknown } }[] }>("Runtime.getProperties", { objectId: frame.scopeChain[0]!.object.objectId, ownProperties: true, accessorPropertiesOnly: false, generatePreview: false, objectGroup: "rae-pause" });
      expect(props.result.find((p) => p.name === "base")?.value?.value).toBe(10);
      await cdp.send("Debugger.stepOver");
      for (let i = 0; i < 100 && paused.length < 2; i++) await Bun.sleep(50);
      expect((paused[1]!.callFrames as { location: { lineNumber: number } }[])[0]!.location.lineNumber).toBe(4);
      await cdp.send("Debugger.resume");
      expect(await Promise.race([child.exited, Bun.sleep(8000).then(() => "timeout")])).toBe(0);
      cdp.close();
    } finally {
      child.kill("SIGKILL");
      rmSync(dir, { recursive: true, force: true });
    }
  }, 20000);
});

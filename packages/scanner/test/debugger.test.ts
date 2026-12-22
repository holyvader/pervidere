import { describe, expect, test } from "bun:test";
import type { DebugEvent } from "@pervidere/schema";
import type { CdpMessage, Transport } from "../src/debugger/cdp.ts";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { conditionOf, debugRequest, followDebug, setServerTransport, setTransport, toValue } from "../src/debugger/index.ts";
import { previews } from "../src/preview/proxy.ts";
import { generatedFor, type SourceMap } from "../src/preview/sourceMap.ts";
import { breakAt } from "../src/preview/frames.ts";

/** Runs a logpoint's / condition's expression as the page would, with these locals and a console to watch. */
function run(expr: string, locals: Record<string, unknown>) {
  const logged: unknown[][] = [];
  const console = { log: (...a: unknown[]) => logged.push(a) };
  const result = new Function("console", ...Object.keys(locals), `return (${expr});`)(console, ...Object.values(locals));
  return { result, logged };
}

describe("breakpoint conditions", () => {
  test("a plain breakpoint has none; a conditional one is its expression", () => {
    expect(conditionOf({ id: "a", file: "f", line: 1, enabled: true })).toBeUndefined();
    expect(conditionOf({ id: "a", file: "f", line: 1, enabled: true, condition: "  x > 1 " })).toBe("x > 1");
  });

  test("a logpoint logs its values with its mark and never pauses", () => {
    const c = conditionOf({ id: "lp1", file: "f", line: 1, enabled: true, log: '"user", user.name, n' })!;
    const { result, logged } = run(c, { user: { name: "Ada" }, n: 2 });
    expect(result).toBe(false);
    expect(logged).toEqual([["⁣pv-lp:lp1", "user", "Ada", 2]]);
  });

  test("a logpoint whose expression throws logs the error as its own (marked !), still not pausing", () => {
    const c = conditionOf({ id: "lp2", file: "f", line: 1, enabled: true, log: "missing.name" })!;
    const { result, logged } = run(c, {});
    expect(result).toBe(false);
    expect(logged[0]![0]).toBe("⁣pv-lp:lp2!");
    expect(String(logged[0]![1])).toContain("ReferenceError");
  });

  test("a logpoint with a condition logs only when it holds", () => {
    const c = conditionOf({ id: "lp3", file: "f", line: 1, enabled: true, log: "n", condition: "n > 1" })!;
    expect(run(c, { n: 1 }).logged).toEqual([]);
    expect(run(c, { n: 2 }).logged).toEqual([["⁣pv-lp:lp3", 2]]);
  });
});

describe("values from the page", () => {
  test("primitives, functions and objects (fetched later by ref)", () => {
    expect(toValue({ type: "string", value: "hi" })).toEqual({ t: "string", v: "hi" });
    expect(toValue({ type: "number", value: 3 })).toEqual({ t: "number", v: 3 });
    expect(toValue({ type: "number", unserializableValue: "NaN" })).toEqual({ t: "number", v: "NaN" });
    expect(toValue({ type: "bigint", unserializableValue: "12n" })).toEqual({ t: "bigint", v: "12" });
    expect(toValue({ type: "undefined" })).toEqual({ t: "undefined" });
    expect(toValue({ type: "object", subtype: "null" })).toEqual({ t: "null" });
    expect(toValue({ type: "function", description: "function onSelect(id) {}" })).toEqual({ t: "function", name: "onSelect" });
    expect(toValue({ type: "object", className: "Object", description: "Object", objectId: "o1" })).toEqual({ t: "more", hint: "Object", ref: "o1" });
    expect(toValue({ type: "object", subtype: "node", description: "div#app.main", objectId: "n1" })).toEqual({ t: "dom", name: "div" });
    const long = toValue({ type: "string", value: "x".repeat(10_050) });
    expect(long).toMatchObject({ t: "string", cut: 10_050 });
  });
});

// a source map by hand: VLQ segments [genCol, source, srcLine, srcCol]
const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const vlq = (n: number) => {
  let v = n < 0 ? (-n << 1) | 1 : n << 1;
  let out = "";
  do {
    let d = v & 31;
    v >>>= 5;
    if (v) d |= 32;
    out += B64[d];
  } while (v);
  return out;
};
/** Generated line i (0-based) holds `lines[i]`: [genCol, srcLine] pairs (one source). */
function mapOf(lines: [number, number][][]): SourceMap {
  let prevSrcLine = 0;
  const mappings = lines
    .map((segs) => {
      let prevCol = 0;
      return segs
        .map(([col, srcLine]) => {
          const s = vlq(col - prevCol) + vlq(0) + vlq(srcLine - prevSrcLine) + vlq(0);
          prevCol = col;
          prevSrcLine = srcLine;
          return s;
        })
        .join(",");
    })
    .join(";");
  return { version: 3, sources: ["src/A.tsx"], mappings } as unknown as SourceMap;
}

describe("where a source line runs", () => {
  test("each generated line a source line maps to; a line with no code moves down to the next", async () => {
    const { decodeMap } = await import("../src/preview/sourceMap.ts");
    // source line 2 (0-based 1) → generated lines 3 and 7; source line 5 (0-based 4) → generated 9
    const raw = mapOf([[], [], [], [[4, 1]], [], [], [], [[0, 1]], [], [[2, 4]]]) as unknown as { version: 3; sources: string[]; mappings: string };
    const map = decodeMap(raw, "http://x/src/A.tsx");
    const isA = (s: string) => s.endsWith("src/A.tsx");
    // (0-based lines in and out)
    expect(generatedFor(map, isA, 1)).toEqual([
      { line: 3, col: 4 },
      { line: 7, col: 0 },
    ]);
    // source lines 3 and 4 have no code: the breakpoint goes to line 5's
    expect(generatedFor(map, isA, 2)).toEqual([{ line: 9, col: 2 }]);
    expect(generatedFor(map, () => false, 1)).toEqual([]);
  });
});

describe("one place per line breakpoint", () => {
  const code = ['import { x } from "/src/x.ts";', "function C() {", "  return jsx(\"div\", { onClick: () => {", "    go();", "  } });", "}"].join("\n");
  test("the first place that's code of its own: not an import, not indentation carried over", () => {
    expect(breakAt([{ line: 0, col: 0 }, { line: 3, col: 0 }, { line: 2, col: 9 }, { line: 4, col: 2 }], code)).toEqual([{ line: 2, col: 9 }]);
  });
  test("one place stays; nothing known keeps the first", () => {
    expect(breakAt([{ line: 3, col: 0 }], code)).toEqual([{ line: 3, col: 0 }]);
    expect(breakAt([{ line: 5, col: 1 }, { line: 2, col: 0 }], undefined)).toEqual([{ line: 5, col: 1 }]);
    expect(breakAt([], code)).toEqual([]);
  });
});

/** A browser that answers like Chrome's DevTools protocol, enough for one debugging session. */
function fakeBrowser(opts: { autoAttachOnly?: boolean } = {}) {
  const sent: CdpMessage[] = [];
  let push: (m: CdpMessage) => void = () => {};
  const answers: Record<string, (m: CdpMessage) => Record<string, unknown>> = {
    "Target.getTargets": () => ({ targetInfos: [{ targetId: "T1", type: "iframe", url: "http://localhost:4001/" }] }),
    "Target.attachToTarget": () => ({ sessionId: "S1" }),
    "Debugger.setBreakpoint": (m) => {
      const loc = m.params!.location as { scriptId: string; lineNumber: number; columnNumber: number };
      return { breakpointId: `cdp-${loc.lineNumber}`, actualLocation: loc };
    },
  };
  const transport: Transport = {
    send(m) {
      sent.push(m);
      if (m.method === "Target.setDiscoverTargets" && opts.autoAttachOnly) return queueMicrotask(() => push({ id: m.id, error: { message: "Not allowed" } }));
      const result = answers[m.method!]?.(m) ?? {};
      queueMicrotask(() => push({ id: m.id, result }));
    },
    onMessage(fn) {
      push = fn;
    },
    onClose() {},
    close() {},
  };
  return { transport, sent, event: (method: string, params: Record<string, unknown>, sessionId?: string) => push({ method, params, ...(sessionId ? { sessionId } : {}) }) };
}

const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));

describe("a debugging session on the preview's frame", () => {
  // the preview's resolver: generated line = source line + 10
  previews.set("http://localhost:4001", {
    self: "http://localhost:4001",
    upstream: "http://localhost:5300",
    root: "/app",
    resolver: {
      resolve: async () => [],
      site: async (_url: string, line: number, col: number) => ({ file: "src/A.tsx", line: line - 10, col }),
      generated: async (_url: string, file: string, line: number) => (file === "src/A.tsx" ? [{ line: line + 9, col: 0 }] : []),
      sourcesOf: async () => ["src/A.tsx"],
    } as never,
  });

  test("attaches to the frame, binds breakpoints where the map says, maps a pause and tells logpoints apart", async () => {
    const b = fakeBrowser();
    setTransport(async () => b.transport);
    const events: DebugEvent[] = [];
    const stop = followDebug((e) => events.push(e));
    expect((await debugRequest({ op: "attach", preview: "http://localhost:4001" })).status).toBe(200);
    expect(b.sent.some((m) => m.method === "Target.attachToTarget" && m.params?.targetId === "T1")).toBe(true);
    expect(b.sent.some((m) => m.method === "Debugger.enable" && m.sessionId === "S1")).toBe(true);

    await debugRequest({
      op: "breakpoints",
      list: [
        { id: "b1", file: "src/A.tsx", line: 7, enabled: true },
        { id: "off", file: "src/A.tsx", line: 8, enabled: false },
        { id: "lp", file: "src/A.tsx", line: 9, enabled: true, log: "x" },
      ],
    });
    b.event("Debugger.scriptParsed", { scriptId: "s1", url: "http://localhost:4001/src/A.tsx" }, "S1");
    await tick();
    const set = b.sent.filter((m) => m.method === "Debugger.setBreakpoint");
    // line 7 → generated 16 (0-based); the disabled one isn't set; the logpoint carries its condition
    expect(set.map((m) => (m.params!.location as { lineNumber: number }).lineNumber).sort()).toEqual([16, 18]);
    expect(String(set.find((m) => (m.params!.location as { lineNumber: number }).lineNumber === 18)!.params!.condition)).toContain("pv-lp:lp");
    const status = (await debugRequest({ op: "status" })).body as { bindings: { id: string; bound: boolean }[] };
    expect(status.bindings.find((x) => x.id === "b1")?.bound).toBe(true);
    expect(status.bindings.find((x) => x.id === "off")?.bound).toBe(false);

    // a pause: frames mapped to the source, the hit counted
    b.event(
      "Debugger.paused",
      {
        reason: "other",
        hitBreakpoints: ["cdp-16"],
        callFrames: [
          { callFrameId: "cf0", functionName: "onClick", url: "http://localhost:4001/src/A.tsx", location: { scriptId: "s1", lineNumber: 16, columnNumber: 4 }, scopeChain: [{ type: "local", object: { type: "object", objectId: "sc1", description: "Object" } }] },
          { callFrameId: "cf1", functionName: "dispatch", url: "http://localhost:4001/node_modules/.vite/deps/react-dom.js", location: { scriptId: "s2", lineNumber: 5, columnNumber: 0 }, scopeChain: [] },
        ],
      },
      "S1",
    );
    await tick();
    const paused = events.find((e) => e.type === "paused");
    expect(paused?.type === "paused" && paused.paused.reason).toBe("breakpoint");
    expect(paused?.type === "paused" && paused.paused.breakpoint).toBe("b1");
    expect(paused?.type === "paused" && paused.paused.frames[0]).toMatchObject({ name: "onClick", file: "src/A.tsx", line: 7 });
    expect(paused?.type === "paused" && paused.paused.frames[1]?.library).toBe(true);

    // the page's own log, and the logpoint's (badge: `logpoint`, at its line)
    b.event("Runtime.consoleAPICalled", { type: "log", args: [{ type: "string", value: "hello" }] }, "S1");
    b.event("Runtime.consoleAPICalled", { type: "log", args: [{ type: "string", value: "⁣pv-lp:lp" }, { type: "number", value: 5 }] }, "S1");
    await tick();
    const logs = events.flatMap((e) => (e.type === "console" ? [e.entry] : []));
    expect(logs.find((l) => !l.logpoint)?.args).toEqual([{ t: "string", v: "hello" }]);
    expect(logs.find((l) => l.logpoint)).toMatchObject({ logpoint: "lp", args: [{ t: "number", v: 5 }], at: { file: "src/A.tsx", line: 9 } });

    // stepping skips libraries: the ignore list went with the attach
    const bb = b.sent.find((m) => m.method === "Debugger.setBlackboxPatterns");
    expect(bb?.params?.patterns).toContain("/node_modules/");
    expect(new RegExp((bb!.params!.patterns as string[])[1]!).test("http://x/node_modules/.vite/deps/react-dom.js")).toBe(true);

    // a resume lets go of what the pause handed out
    b.event("Debugger.resumed", {}, "S1");
    await tick();
    expect(b.sent.some((m) => m.method === "Runtime.releaseObjectGroup" && m.params?.objectGroup === "pv-pause")).toBe(true);

    // HMR: the module saved again is bound again, its old version forgotten
    const before = b.sent.filter((m) => m.method === "Debugger.setBreakpoint").length;
    b.event("Debugger.scriptParsed", { scriptId: "s1b", url: "http://localhost:4001/src/A.tsx?t=123" }, "S1");
    await tick();
    expect(b.sent.filter((m) => m.method === "Debugger.setBreakpoint").length).toBe(before + 2);
    const removedBefore = b.sent.filter((m) => m.method === "Debugger.removeBreakpoint").length;
    await debugRequest({ op: "breakpoints", list: [] });
    // only the live version's breakpoints are taken out (the old script's were dropped with it)
    expect(b.sent.filter((m) => m.method === "Debugger.removeBreakpoint").length - removedBefore).toBe(2);

    // a step goes to the browser in the frame's session
    await debugRequest({ op: "stepOver" });
    expect(b.sent.some((m) => m.method === "Debugger.stepOver" && m.sessionId === "S1")).toBe(true);
    await debugRequest({ op: "detach" });
    stop();
  });

  test("the desktop app's window debugger (auto-attach only): the preview's frame is adopted as it attaches", async () => {
    // a fresh connection: the last one is let go
    const b = fakeBrowser({ autoAttachOnly: true });
    setTransport(async () => b.transport);
    b.transport.onClose(() => {});
    const attaching = debugRequest({ op: "attach", preview: "http://localhost:4001" });
    await tick(50);
    b.event("Target.attachedToTarget", { sessionId: "S9", targetInfo: { targetId: "T9", type: "iframe", url: "http://localhost:4001/" } });
    const r = await attaching;
    expect(r.status).toBe(200);
    expect(b.sent.some((m) => m.method === "Target.setAutoAttach" && !m.sessionId)).toBe(true);
    expect(b.sent.some((m) => m.method === "Target.attachToTarget")).toBe(false);
    expect(b.sent.some((m) => m.method === "Debugger.enable" && m.sessionId === "S9")).toBe(true);
    await debugRequest({ op: "detach" });
  });
});

describe("the dev server's Node processes (option C)", () => {
  /** A Node inspector: answers what a session asks, records it, and can be made to send events. */
  function fakeNode() {
    const sent: CdpMessage[] = [];
    let push: (m: CdpMessage) => void = () => {};
    let closed: (why: string) => void = () => {};
    const answers: Record<string, (m: CdpMessage) => Record<string, unknown>> = {
      "Debugger.setBreakpoint": (m) => {
        const loc = m.params!.location as { scriptId: string; lineNumber: number; columnNumber: number };
        return { breakpointId: `node-${loc.lineNumber}`, actualLocation: loc };
      },
      "Debugger.evaluateOnCallFrame": () => ({ result: { type: "number", value: 2 } }),
      "Runtime.getProperties": () => ({ result: [{ name: "id", value: { type: "number", value: 1 } }] }),
    };
    const transport: Transport = {
      send(m) {
        sent.push(m);
        const result = answers[m.method!]?.(m) ?? {};
        queueMicrotask(() => push({ id: m.id, result }));
      },
      onMessage(fn) {
        push = fn;
      },
      onClose(fn) {
        closed = fn;
      },
      close() {},
    };
    return { transport, sent, event: (method: string, params: Record<string, unknown>) => push({ method, params }), close: (why: string) => closed(why) };
  }

  test("each process a Debug run starts is attached; breakpoints bind in the project's scripts, pauses and console are the server's", async () => {
    const root = mkdtempSync(join(tmpdir(), "pv-node-"));
    mkdirSync(join(root, "lib"));
    writeFileSync(join(root, "lib", "users.js"), "export function getUser(id) {\n  return USERS.find((u) => u.id === id);\n}\n");
    const fileUrl = pathToFileURL(join(root, "lib", "users.js")).href;
    const node = fakeNode();
    setServerTransport(async () => node.transport);
    // the debugger's hooks, as scripts.ts calls them for a Debug run (another test may have swapped them)
    const hooks = (globalThis as { __pvInspectorHooks?: { add: (u: string, d: string) => void; remove: (u: string) => void } }).__pvInspectorHooks!;
    const events: DebugEvent[] = [];
    const stop = followDebug((e) => events.push(e));
    try {
      await debugRequest({ op: "breakpoints", root, list: [{ id: "srv1", file: "lib/users.js", line: 2, enabled: true }] });
      hooks.add("ws://127.0.0.1:1/x", root);
      await tick(50);
      expect(node.sent.some((m) => m.method === "Debugger.enable")).toBe(true);
      const bb = node.sent.find((m) => m.method === "Debugger.setBlackboxPatterns");
      expect((bb!.params!.patterns as string[]).some((p) => new RegExp(p).test("node:internal/process/task_queues"))).toBe(true);

      // the project's script gets the breakpoint (no map: its own lines); a package's doesn't
      node.event("Debugger.scriptParsed", { scriptId: "9", url: fileUrl });
      node.event("Debugger.scriptParsed", { scriptId: "10", url: pathToFileURL(join(root, "node_modules", "x", "index.js")).href });
      node.event("Debugger.scriptParsed", { scriptId: "11", url: "node:internal/main" });
      await tick(50);
      const set = node.sent.filter((m) => m.method === "Debugger.setBreakpoint");
      expect(set.map((m) => m.params!.location)).toEqual([{ scriptId: "9", lineNumber: 1, columnNumber: 0 }]);
      let status = ((await debugRequest({ op: "status" })).body as { servers?: { key: string; scripts: number }[]; bindings: { id: string; bound: boolean }[] });
      const key = status.servers![0]!.key;
      expect(status.servers![0]!.scripts).toBe(1);
      expect(status.bindings.find((b) => b.id === "srv1")?.bound).toBe(true);

      // a pause: the server's, its ids carry the process's key
      node.event("Debugger.paused", {
        reason: "other",
        hitBreakpoints: ["node-1"],
        callFrames: [{ callFrameId: "cf1", functionName: "getUser", location: { scriptId: "9", lineNumber: 1, columnNumber: 2 }, scopeChain: [{ type: "local", object: { type: "object", objectId: "o1", description: "Object" } }] }],
      });
      await tick();
      const paused = events.findLast((e) => e.type === "paused") as Extract<DebugEvent, { type: "paused" }>;
      expect(paused.paused).toMatchObject({ reason: "breakpoint", where: "server", breakpoint: "srv1" });
      expect(paused.paused.frames[0]).toMatchObject({ id: `${key}|cf1`, name: "getUser", file: "lib/users.js", line: 2 });
      expect(paused.paused.frames[0]!.scopes[0]!.value).toEqual({ t: "more", hint: "Object", ref: `${key}|o1` });

      // evaluate, properties and stepping go to that process, with its own ids
      expect((await debugRequest({ op: "evaluate", expression: "id + 1", frame: `${key}|cf1` })).body).toEqual({ value: { t: "number", v: 2 } });
      expect(node.sent.findLast((m) => m.method === "Debugger.evaluateOnCallFrame")!.params!.callFrameId).toBe("cf1");
      expect((await debugRequest({ op: "properties", ref: `${key}|o1` })).body).toEqual({ entries: [["id", { t: "number", v: 1 }]] });
      expect(node.sent.findLast((m) => m.method === "Runtime.getProperties")!.params!.objectId).toBe("o1");
      await debugRequest({ op: "stepOver" });
      expect(node.sent.some((m) => m.method === "Debugger.stepOver")).toBe(true);
      node.event("Debugger.resumed", {});
      await tick();
      expect(events.at(-1)).toEqual({ type: "resumed" });

      // the framework's own exceptions (nothing of the project's on the stack) go on by themselves
      const resumes = node.sent.filter((m) => m.method === "Debugger.resume").length;
      const before = events.length;
      node.event("Debugger.paused", { reason: "exception", data: { type: "object", description: "NEXT_NOT_FOUND" }, callFrames: [{ callFrameId: "cf2", functionName: "notFound", location: { scriptId: "10", lineNumber: 0 }, scopeChain: [] }] });
      await tick();
      expect(node.sent.filter((m) => m.method === "Debugger.resume").length).toBe(resumes + 1);
      expect(events.slice(before).some((e) => e.type === "paused")).toBe(false);

      // console: the project's lines are the server's; the server talking about itself isn't relayed
      node.event("Runtime.consoleAPICalled", { type: "log", args: [{ type: "string", value: "✓ Ready" }], stackTrace: { callFrames: [{ url: pathToFileURL(join(root, "node_modules", "next", "x.js")).href, lineNumber: 3, columnNumber: 0 }] } });
      node.event("Runtime.consoleAPICalled", {
        type: "log",
        args: [{ type: "string", value: "getUser" }],
        stackTrace: { callFrames: [{ url: pathToFileURL(join(root, "node_modules", "next", "console.js")).href, lineNumber: 3, columnNumber: 0 }, { url: fileUrl, lineNumber: 1, columnNumber: 2 }] },
      });
      await tick();
      const logs = events.filter((e) => e.type === "console").map((e) => (e as Extract<DebugEvent, { type: "console" }>).entry);
      expect(logs.some((l) => l.args[0]?.t === "string" && l.args[0].v === "✓ Ready")).toBe(false);
      expect(logs.find((l) => l.args[0]?.t === "string" && l.args[0].v === "getUser")).toMatchObject({ source: "server", at: { file: "lib/users.js", line: 2 } });

      // the process ended (its socket closed): gone, its breakpoints no longer bound
      node.close("exit");
      await tick();
      status = (await debugRequest({ op: "status" })).body as typeof status;
      expect(status.servers).toBeUndefined();
      expect(status.bindings.find((b) => b.id === "srv1")?.bound).toBe(false);
    } finally {
      stop();
      await debugRequest({ op: "breakpoints", list: [] });
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("light until needed: no console or async stacks in a process without the project's code; rebuilt chunks read again; steps skip sourceless glue", async () => {
    const root = mkdtempSync(join(tmpdir(), "pv-node-"));
    mkdirSync(join(root, "lib"));
    writeFileSync(join(root, "lib", "a.js"), "export function a() {\n  return 1;\n}\n");
    const fileUrl = pathToFileURL(join(root, "lib", "a.js")).href;
    const node = fakeNode();
    setServerTransport(async () => node.transport);
    const hooks = (globalThis as { __pvInspectorHooks?: { add: (u: string, d: string) => void; remove: (u: string) => void } }).__pvInspectorHooks!;
    const depth = () => node.sent.filter((m) => m.method === "Debugger.setAsyncCallStackDepth").map((m) => m.params!.maxDepth);
    try {
      await debugRequest({ op: "breakpoints", root, list: [] });
      hooks.add("ws://127.0.0.1:2/y", root);
      await tick(50);
      // nothing to stop at: no async stacks; no project script yet: no Runtime (console) either
      expect(depth()).toEqual([0]);
      expect(node.sent.some((m) => m.method === "Runtime.enable")).toBe(false);
      // packages and Turbopack's chunks of packages don't count as the project's
      node.event("Debugger.scriptParsed", { scriptId: "1", url: pathToFileURL(join(root, ".next", "server", "chunks", "node_modules_next_dist_x.js")).href });
      await tick();
      expect(node.sent.some((m) => m.method === "Runtime.enable")).toBe(false);
      node.event("Debugger.scriptParsed", { scriptId: "2", url: fileUrl });
      await tick(50);
      expect(node.sent.some((m) => m.method === "Runtime.enable")).toBe(true);

      // a breakpoint turns async stacks on; a logpoint alone wouldn't
      await debugRequest({ op: "breakpoints", root, list: [{ id: "lp", file: "lib/a.js", line: 2, enabled: true, log: "1" }] });
      expect(depth().at(-1)).toBe(0);
      await debugRequest({ op: "breakpoints", root, list: [{ id: "b", file: "lib/a.js", line: 2, enabled: true }] });
      expect(depth().at(-1)).toBe(16);

      // the chunk rebuilt under the same URL, its line moved: bound again from the file as it is now
      writeFileSync(join(root, "lib", "a.js"), "// moved\nexport function a() {\n  return 1;\n}\n");
      node.event("Debugger.scriptParsed", { scriptId: "3", url: fileUrl });
      await tick(50);
      expect(node.sent.filter((m) => m.method === "Debugger.setBreakpoint").at(-1)!.params!.location).toMatchObject({ scriptId: "3" });

      // a step that lands in code with no source steps on by itself
      const status = (await debugRequest({ op: "status" })).body as { servers: { key: string }[] };
      expect(status.servers.length).toBeGreaterThan(0);
      node.event("Debugger.paused", { reason: "other", hitBreakpoints: ["node-1"], callFrames: [{ callFrameId: "c1", functionName: "a", location: { scriptId: "3", lineNumber: 1 }, scopeChain: [] }] });
      await tick();
      await debugRequest({ op: "stepInto" });
      const steps = () => node.sent.filter((m) => m.method === "Debugger.stepInto").length;
      const before = steps();
      node.event("Debugger.paused", { reason: "other", callFrames: [{ callFrameId: "c2", functionName: "", location: { scriptId: "99", lineNumber: 5 }, scopeChain: [] }] });
      await tick();
      expect(steps()).toBe(before + 1);
      // the project's line again: a real stop
      node.event("Debugger.paused", { reason: "other", callFrames: [{ callFrameId: "c3", functionName: "a", location: { scriptId: "3", lineNumber: 2 }, scopeChain: [] }] });
      await tick();
      expect(steps()).toBe(before + 1);
      expect(((await debugRequest({ op: "status" })).body as { paused?: { frames: { file?: string }[] } }).paused?.frames[0]?.file).toBe("lib/a.js");
      await debugRequest({ op: "resume" });
      hooks.remove("ws://127.0.0.1:2/y");
    } finally {
      await debugRequest({ op: "breakpoints", list: [] });
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("blackboxed ranges (steps skip a bundle's glue)", () => {
  test("positions flip between the project's code and the rest; the first interval is the project's", async () => {
    const { decodeMap, ignoreRanges } = await import("../src/preview/sourceMap.ts");
    // line 0: glue (no segments); line 1: own at col 0, glue (a no-source segment) from col 10; line 2: a package's
    const raw = { version: 3, sources: ["app/a.ts", "node_modules/x/i.js"], mappings: ";AAAA,U;CCAA" };
    const map = decodeMap(raw, "file:///p/x.js");
    const own = (s: string) => s.endsWith("app/a.ts");
    expect(ignoreRanges(map, own)).toEqual([
      { lineNumber: 0, columnNumber: 0 },
      { lineNumber: 1, columnNumber: 0 },
      { lineNumber: 1, columnNumber: 10 },
    ]);
    // a no-source segment still reads as the code before it
    const { lookup } = await import("../src/preview/sourceMap.ts");
    expect(lookup(map, 1, 12)?.source).toContain("app/a.ts");
  });
});

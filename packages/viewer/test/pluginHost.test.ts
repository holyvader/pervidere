import { describe, expect, test } from "bun:test";
import { admitMessage, allowNotice, BOOTSTRAP, LIMITS, messageSize, CALM, CSP, frameAttributes, handleCall, type HostCtx, noticeTiming, prelude, splitStatus, statusDelay, workerSource } from "../src/lib/pluginHost.ts";

function ctx(over: Partial<HostCtx> & { readOnly?: boolean; noEditor?: boolean; user?: boolean } = {}) {
  const log: string[] = [];
  let text = "hello world";
  const c: HostCtx = {
    plugin: { id: "word-count", name: "Word Count", permissions: ["editor:read", "editor:write"], commands: new Set(["count-words"]), statusItems: new Set(["words"]) },
    editor: {
      active: () => (over.noEditor ? null : { file: "app/page.tsx", language: "script", lineCount: 1, readOnly: !!over.readOnly, selection: { from: 0, to: 5, text: "hello" } }),
      text: () => (over.noEditor ? null : text),
      replace: (t) => {
        log.push(`replace ${t}`);
        text = t + text.slice(5);
      },
    },
    userAction: () => over.user ?? true,
    registered: new Set(),
    setStatus: (id, t) => log.push(`status ${id}=${t}`),
    notify: (m) => log.push(`notify ${m}`),
    appNotice: (m) => log.push(`app ${m}`),
    watch: () => log.push("watch"),
    storage: { get: () => undefined, set: () => true },
    ready: () => log.push("ready"),
    ...over,
  };
  return { c, log };
}

describe("handleCall (F7.5)", () => {
  test("each method's happy path", () => {
    const { c, log } = ctx();
    expect(handleCall(c, "commands.register", ["count-words"])).toEqual({ ok: true, value: null });
    expect(c.registered.has("count-words")).toBe(true);
    expect(handleCall(c, "statusBar.set", ["words", "2 words"]).ok).toBe(true);
    expect(handleCall(c, "ui.notify", ["hi"]).ok).toBe(true);
    expect(handleCall(c, "editor.getActive", [])).toMatchObject({ ok: true, value: { file: "app/page.tsx", selection: { text: "hello" } } });
    expect(handleCall(c, "editor.getText", [])).toEqual({ ok: true, value: "hello world" });
    expect(handleCall(c, "editor.onDidChange", []).ok).toBe(true);
    expect(handleCall(c, "editor.replaceSelection", ["HELLO"]).ok).toBe(true);
    expect(handleCall(c, "host.ready", []).ok).toBe(true);
    expect(log).toEqual(["status words=2 words", "notify hi", "watch", "replace HELLO", "ready"]);
  });
  test("editor:read missing → denied", () => {
    const { c } = ctx();
    c.plugin = { ...c.plugin, permissions: [] };
    for (const m of ["editor.getActive", "editor.getText", "editor.onDidChange", "editor.replaceSelection"]) expect((handleCall(c, m, ["x"]) as { error: { code: string } }).error.code).toBe("denied");
  });
  test("replaceSelection on a read-only editor → busy, nothing dispatched, the app says why", () => {
    const { c, log } = ctx({ readOnly: true });
    expect(handleCall(c, "editor.replaceSelection", ["X"])).toMatchObject({ ok: false, error: { code: "busy" } });
    expect(log).toEqual(["app app/page.tsx is read-only, so Word Count can't change it."]);
  });
  test("A7: an edit outside a user's command is denied; inside it, allowed", () => {
    const outside = ctx({ user: false });
    expect(handleCall(outside.c, "editor.replaceSelection", ["X"])).toMatchObject({ ok: false, error: { code: "denied" } });
    expect(outside.log).toEqual([]);
    const inside = ctx({ user: true });
    expect(handleCall(inside.c, "editor.replaceSelection", ["X"]).ok).toBe(true);
    expect(inside.log).toEqual(["replace X"]);
  });
  test("text over 256 KB → invalid; undeclared ids → invalid; non-string arguments → invalid", () => {
    const { c, log } = ctx();
    expect(handleCall(c, "editor.replaceSelection", ["x".repeat(256 * 1024 + 1)])).toMatchObject({ error: { code: "invalid" } });
    expect(handleCall(c, "statusBar.set", ["other", "x"])).toMatchObject({ error: { code: "invalid" } });
    expect(handleCall(c, "commands.register", ["not-declared"])).toMatchObject({ error: { code: "invalid" } });
    expect(handleCall(c, "statusBar.set", ["words", 5])).toMatchObject({ error: { code: "invalid" } });
    expect(handleCall(c, "statusBar.set", ["words", "x".repeat(61)])).toMatchObject({ error: { code: "invalid" } });
    expect(handleCall(c, "ui.notify", [{}])).toMatchObject({ error: { code: "invalid" } });
    expect(handleCall(c, "ui.notify", ["x".repeat(201)])).toMatchObject({ error: { code: "invalid" } });
    expect(handleCall(c, "editor.replaceSelection", [42])).toMatchObject({ error: { code: "invalid" } });
    expect(handleCall(c, 7, [])).toMatchObject({ error: { code: "invalid" } });
    expect(handleCall(c, "ui.notify", "hi")).toMatchObject({ error: { code: "invalid" } });
    expect(log).toEqual([]);
  });
  test("an unknown method → unknown; no editor → null / busy", () => {
    const { c } = ctx({ noEditor: true });
    expect(handleCall(c, "fs.read", ["/"])).toMatchObject({ error: { code: "unknown" } });
    expect(handleCall(c, "__proto__", [])).toMatchObject({ error: { code: "unknown" } });
    expect(handleCall(c, "editor.getText", [])).toEqual({ ok: true, value: null });
    expect(handleCall(c, "editor.replaceSelection", ["x"])).toMatchObject({ error: { code: "busy" } });
  });
  test("status text is one line; an empty text hides the item", () => {
    const { c, log } = ctx();
    handleCall(c, "statusBar.set", ["words", "a\nb"]);
    handleCall(c, "statusBar.set", ["words", "  "]);
    handleCall(c, "statusBar.set", ["words", null]);
    expect(log).toEqual(["status words=a b", "status words=null", "status words=null"]);
  });
  test("storage over its cap is refused", () => {
    const { c } = ctx({ storage: { get: () => 1, set: () => false } });
    expect(handleCall(c, "storage.get", ["k"])).toEqual({ ok: true, value: 1 });
    expect(handleCall(c, "storage.set", ["k", "v"])).toMatchObject({ error: { code: "invalid" } });
  });
});

describe("the sandbox's markup (F7.6, A4, A6)", () => {
  test("IDE-9 the bootstrap holds the exact CSP, first in <head>, and no plugin text", () => {
    expect(CSP).toBe("default-src 'none'; script-src 'unsafe-inline'; worker-src blob:");
    expect(BOOTSTRAP).toContain(`<head><meta http-equiv="Content-Security-Policy" content="${CSP}"><script>`);
    expect(BOOTSTRAP.indexOf("Content-Security-Policy")).toBeLessThan(BOOTSTRAP.indexOf("<script>"));
    expect(BOOTSTRAP).not.toContain("count-words");
  });
  test("the bootstrap takes one message from its parent, then stops listening; it never reads the worker", () => {
    expect(BOOTSTRAP).toContain("e.source !== parent");
    expect(BOOTSTRAP).toContain('removeEventListener("message", take)');
    expect(BOOTSTRAP).not.toContain("w.onmessage");
    expect(BOOTSTRAP).toContain("String(ev.message).slice(0, 200)");
  });
  test("IDE-9 the iframe: sandbox exactly allow-scripts, hidden, no allow, no src", () => {
    const a = frameAttributes("word-count");
    expect(a.sandbox).toBe("allow-scripts");
    expect("hidden" in a).toBe(true);
    expect(a["data-pv-plugin"]).toBe("word-count");
    expect("allow" in a).toBe(false);
    expect("src" in a).toBe(false);
  });
  test("the worker gets the prelude, then the plugin's code in its own scope; the plugin's id is JSON", () => {
    const src = workerSource({ id: 'x"); evil("', version: "1.0.0" }, "pervidere.ui.notify('hi');");
    expect(src.indexOf("var pervidere = Object.freeze")).toBeLessThan(src.indexOf("pervidere.ui.notify('hi')"));
    expect(prelude({ id: 'x"); evil("', version: "1" })).toContain(JSON.stringify({ id: 'x"); evil("', version: "1" }));
  });
});

describe("the calm budget (D13)", () => {
  test("status text: at most once per 500 ms per item, the newest wins", () => {
    expect(statusDelay(0, 10_000)).toBe(0);
    expect(statusDelay(10_000, 10_200)).toBe(300);
  });
  test("notices: one a second, three in 30 s", () => {
    expect(allowNotice([], 0)).toBe(true);
    expect(allowNotice([1000], 1500)).toBe(false);
    expect(allowNotice([1000, 3000, 5000], 7000)).toBe(false);
    expect(allowNotice([1000, 3000, 5000], 32_000)).toBe(true);
  });
  test("a plugin notice waits while the user is busy or an app notice is new, and is dropped after 7 s", () => {
    expect(noticeTiming({ now: 1000, since: 1000, busy: false })).toBe("show");
    expect(noticeTiming({ now: 1000, since: 1000, busy: true })).toBe("hold");
    expect(noticeTiming({ now: 3000, since: 1000, busy: false, appNoticeAt: 2000 })).toBe("hold");
    expect(noticeTiming({ now: 5000, since: 1000, busy: false, appNoticeAt: 2000 })).toBe("show");
    expect(noticeTiming({ now: 1000 + CALM.holdMaxMs, since: 1000, busy: true })).toBe("drop");
  });
  test("three status items in the bar, the rest behind +N", () => {
    expect(splitStatus([1, 2, 3, 4, 5])).toEqual({ shown: [1, 2, 3], more: [4, 5] });
  });
});

describe("messages from the worker: the rate limit first, then the size (F7.3, review S4)", () => {
  const big = "x".repeat(300 * 1024);
  test("oversized messages count against the limit: a flood of them stops the plugin", () => {
    let calls: number[] = [];
    const verdicts: string[] = [];
    for (let i = 0; i < LIMITS.callsPerSecond + 1; i++) {
      const a = admitMessage(calls, 1000 + i, { t: "call", n: i, method: "ui.notify", args: [big] });
      calls = a.calls;
      verdicts.push(a.verdict);
    }
    expect(verdicts.slice(0, -1).every((v) => v === "drop")).toBe(true);
    expect(verdicts.at(-1)).toBe("stop");
  });
  test("one 1 MB message is dropped and the plugin keeps going", () => {
    const a = admitMessage([], 0, { t: "call", n: 1, args: ["x".repeat(1024 * 1024)] });
    expect(a.verdict).toBe("drop");
    expect(admitMessage(a.calls, 10, { t: "call", n: 2, method: "ui.notify", args: ["hi"] }).verdict).toBe("ok");
  });
  test("the size is measured without copying, binary data and odd objects included", () => {
    expect(messageSize({ t: "call", n: 1, method: "ui.notify", args: ["hi"] }, LIMITS.messageBytes)).toBeLessThan(100);
    expect(messageSize({ args: [new Uint8Array(100 * 1024)] }, LIMITS.messageBytes)).toBeGreaterThan(LIMITS.messageBytes);
    expect(messageSize(new Map(), LIMITS.messageBytes)).toBe(Infinity);
    const loop: Record<string, unknown> = { t: "call" };
    loop.self = loop;
    expect(messageSize(loop, LIMITS.messageBytes)).toBeGreaterThan(LIMITS.messageBytes);
    expect(messageSize({ args: new Array(1_000_000).fill(1) }, LIMITS.messageBytes)).toBeGreaterThan(LIMITS.messageBytes);
  });
});

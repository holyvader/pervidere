import { fileURLToPath, pathToFileURL } from "node:url";
import type { CdpMessage, Transport } from "./cdp.ts";

/*
 * bun's inspector (F3.2, spike groundwork, not switched on): WebKit's protocol under CDP-looking
 * names. This wraps a transport so `ScriptSession` speaks CDP unchanged. Spike against bun 1.4.4
 * (spec §5 F3.0, webkitAdapter.test.ts): breakpoints by URL pause, step / resume /
 * evaluateOnCallFrame / getProperties answer. But bun's lines are the transpiled code's (types
 * stripped), with the map inline in `scriptParsed`; a breakpoint set before the file loads lands on
 * the transpiled line, and WebKit has no "hold before the script runs" (CDP's instrumentation
 * breakpoint), so a .ts breakpoint can't be placed reliably yet: Debug stays off for bun (F3.4).
 * A `debugger;` statement did not pause either. Differences handled:
 * - no `Runtime.runIfWaitingForDebugger`: WebKit goes on at `Inspector.initialized`;
 * - `Inspector.enable` before `Debugger.enable`, and `Debugger.setBreakpointsActive` after it;
 * - script URLs are plain paths (`/x/a.test.ts`), CDP's are file:// URLs;
 * - breakpoint conditions go in `options`;
 * - `Runtime.getProperties` answers `properties` (CDP: `result`), evaluations `wasThrown`;
 * - scopes: WebKit's `closure` for the innermost function is CDP's `local`, `nestedLexical` is `block`,
 *   `globalLexicalEnvironment` is `script`;
 * - a pause's reason `Breakpoint` + `data.breakpointId` is CDP's `other` + `hitBreakpoints`;
 * - methods WebKit doesn't know are answered `{}` here (or their -32601 turned into `{}`), never errors.
 */

/** CDP methods with no WebKit twin: answered `{}` without asking. */
const LOCAL = new Set(["Debugger.setInstrumentationBreakpoint", "Debugger.setBlackboxPatterns", "Debugger.setBlackboxedRanges", "Runtime.discardConsoleEntries", "Debugger.setAsyncCallStackDepth"]);
/** Our own commands' ids (their replies are swallowed). */
const OWN = 1_000_000_000;

const toUrl = (u: unknown) => (typeof u === "string" && u.startsWith("/") ? pathToFileURL(u).href : u);
const toPath = (u: unknown) => {
  if (typeof u !== "string" || !u.startsWith("file://")) return u;
  try {
    return fileURLToPath(u);
  } catch {
    return u;
  }
};

/** WebKit scope types → CDP's (the first closure is the function's own locals). */
export function scopeType(type: string, first: boolean): string {
  if (type === "closure") return first ? "local" : "closure";
  if (type === "nestedLexical" || type === "catch" || type === "functionName" || type === "with") return "block";
  if (type === "globalLexicalEnvironment") return "script";
  return type;
}

/** One message from bun, as CDP would say it (`method` = the command a reply answers). */
export function fromWebkit(msg: CdpMessage, method?: string): CdpMessage {
  if (msg.id !== undefined) {
    if (msg.error && /-32601|not found|Unknown|not supported/i.test(`${(msg.error as { code?: number }).code ?? ""} ${msg.error.message}`)) return { id: msg.id, result: {} };
    const r = msg.result;
    if (!r) return msg;
    if (method === "Runtime.getProperties" && Array.isArray(r.properties)) return { id: msg.id, result: { result: r.properties } };
    if ((method === "Debugger.evaluateOnCallFrame" || method === "Runtime.evaluate" || method === "Runtime.callFunctionOn") && r.wasThrown) {
      const res = r.result as { description?: string } | undefined;
      return { id: msg.id, result: { result: r.result, exceptionDetails: { text: res?.description ?? "Error", exception: r.result } } };
    }
    return msg;
  }
  const p = msg.params ?? {};
  // the inline map stays: positions are the transpiled code's (the session maps them, as for vitest)
  if (msg.method === "Debugger.scriptParsed") return { method: msg.method, params: { ...p, url: toUrl(p.url) } };
  if (msg.method === "Debugger.paused") {
    const frames = Array.isArray(p.callFrames) ? (p.callFrames as Record<string, unknown>[]) : [];
    const data = p.data as { breakpointId?: string } | undefined;
    const reason = String(p.reason ?? "other");
    return {
      method: msg.method,
      params: {
        ...p,
        reason: reason === "Breakpoint" || reason === "PauseOnNextStatement" || reason === "DebuggerStatement" ? "other" : reason === "exception" || reason === "Exception" ? "exception" : "other",
        ...(reason === "Breakpoint" && data?.breakpointId ? { hitBreakpoints: [data.breakpointId] } : {}),
        callFrames: frames.map((f) => {
          const chain = Array.isArray(f.scopeChain) ? (f.scopeChain as Record<string, unknown>[]) : [];
          let firstClosure = true;
          return {
            ...f,
            url: toUrl(f.url) ?? "",
            scopeChain: chain.map((s) => {
              const t = scopeType(String(s.type), s.type === "closure" && firstClosure);
              if (s.type === "closure") firstClosure = false;
              return { ...s, type: t };
            }),
          };
        }),
      },
    };
  }
  return msg;
}

/** One command for bun: renamed, its arguments moved (or a list of messages: Inspector.enable first). */
export function toWebkit(msg: CdpMessage): CdpMessage | "local" {
  const m = msg.method ?? "";
  const p = msg.params ?? {};
  if (LOCAL.has(m)) return "local";
  if (m === "Runtime.runIfWaitingForDebugger") return { id: msg.id, method: "Inspector.initialized", params: {} };
  if (m === "Debugger.setBreakpointByUrl" || m === "Debugger.setBreakpoint") {
    const { condition, url, ...rest } = p as { condition?: string; url?: string };
    return { id: msg.id, method: m, params: { ...rest, ...(url !== undefined ? { url: toPath(url) } : {}), ...(condition ? { options: { condition } } : {}) } };
  }
  if (m === "Runtime.evaluate") {
    const { replMode: _r, userGesture: _u, throwOnSideEffect: _t, ...rest } = p;
    return { ...msg, params: rest };
  }
  if (m === "Debugger.evaluateOnCallFrame") {
    const { throwOnSideEffect: _t, ...rest } = p;
    return { ...msg, params: rest };
  }
  return msg;
}

/** A transport to bun's inspector that speaks CDP to its user. */
export function webkitTransport(inner: Transport): Transport {
  const asked = new Map<number, string>();
  let mine = OWN;
  let listener: ((m: CdpMessage) => void) | undefined;
  let enabled = false;
  inner.onMessage((m) => {
    if (m.id !== undefined && m.id >= OWN) return;
    const method = m.id !== undefined ? asked.get(m.id) : undefined;
    if (m.id !== undefined) asked.delete(m.id);
    listener?.(fromWebkit(m, method));
  });
  return {
    send(msg) {
      if (msg.method === "Debugger.enable" && !enabled) {
        enabled = true;
        inner.send({ id: mine++, method: "Inspector.enable", params: {} });
      }
      const out = toWebkit(msg);
      if (out === "local") {
        queueMicrotask(() => listener?.({ id: msg.id, result: {} }));
        return;
      }
      if (out.id !== undefined && msg.method) asked.set(out.id, msg.method);
      inner.send(out);
      // WebKit starts with breakpoints inactive (the spike: none hit without this)
      if (msg.method === "Debugger.enable") inner.send({ id: mine++, method: "Debugger.setBreakpointsActive", params: { active: true } });
    },
    onMessage(fn) {
      listener = fn;
    },
    onClose(fn) {
      inner.onClose(fn);
    },
    close() {
      inner.close();
    },
  };
}

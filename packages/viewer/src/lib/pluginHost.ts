import type { PluginPermission } from "@rae/schema/plugins";

/*
 * The sandbox for plugin code (spec §3.2, F7). Per running code plugin: a hidden iframe with
 * `sandbox="allow-scripts"` (opaque origin) whose srcdoc is our inert bootstrap (A6) under a
 * `default-src 'none'` CSP, and inside it a Worker made from a blob of our prelude + the plugin's
 * code. The plugin's code runs only in that worker: no DOM, no network, no storage, no frame to
 * navigate. The app and the worker talk over one MessagePort; every message is hostile until
 * `handleCall` (pure, unit-tested) has checked its method, arguments, permission and declared ids.
 * The main window never evaluates plugin code.
 */

export const CSP = "default-src 'none'; script-src 'unsafe-inline'; worker-src blob:";

/**
 * The iframe's document (A4, A6): the CSP meta first in <head>, then a script that accepts exactly
 * one message from the parent (code + port), makes the worker, hands it the port and stops
 * listening. It never reads the worker's messages; it forwards only the worker's errors, cut short.
 */
export const BOOTSTRAP = `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="${CSP}"><script>
(function () {
  function take(e) {
    if (e.source !== parent || !e.data || typeof e.data.code !== "string" || !e.ports || !e.ports[0]) return;
    removeEventListener("message", take);
    var w = new Worker(URL.createObjectURL(new Blob([e.data.code], { type: "text/javascript" })));
    w.onerror = function (ev) { ev.preventDefault(); parent.postMessage({ t: "error", message: String(ev.message).slice(0, 200) }, "*"); };
    w.postMessage(null, [e.ports[0]]);
  }
  addEventListener("message", take);
  parent.postMessage({ t: "ready" }, "*");
})();
</script></head><body></body></html>`;

/** The iframe's attributes (A4): no `allow`, no `src`. */
export const frameAttributes = (id: string): Record<string, string> => ({ sandbox: "allow-scripts", hidden: "", "data-rae-plugin": id, srcdoc: BOOTSTRAP });

/** The worker's `rae` global (host API v1, spec §7.4): promise calls over the port, its handler tables. */
export function prelude(plugin: { id: string; version: string }): string {
  return `(function () {
"use strict";
var port, n = 0, pending = new Map(), handlers = new Map(), listeners = [], queue = [];
function send(m) { if (port) port.postMessage(m); else queue.push(m); }
function call(method, args) { return new Promise(function (ok, no) { var id = ++n; pending.set(id, { ok: ok, no: no }); send({ t: "call", n: id, method: method, args: args }); }); }
self.onmessage = function (e) {
  if (port || !e.ports || !e.ports[0]) return;
  port = e.ports[0]; self.onmessage = null;
  port.onmessage = function (ev) {
    var m = ev.data || {};
    if (m.t === "result") { var p = pending.get(m.n); if (p) { pending.delete(m.n); m.ok ? p.ok(m.value) : p.no(m.error); } }
    else if (m.t === "invoke") { var h = handlers.get(m.command); Promise.resolve().then(function () { return h && h(); }).catch(function () {}).then(function () { send({ t: "done", n: m.n }); }); }
    else if (m.t === "event" && m.name === "editor") listeners.forEach(function (l) { try { l(m.data); } catch (_) {} });
  };
  queue.forEach(function (m) { port.postMessage(m); }); queue = [];
};
var rae = Object.freeze({
  apiVersion: 1,
  plugin: Object.freeze(${JSON.stringify({ id: plugin.id, version: plugin.version })}),
  commands: Object.freeze({ register: function (id, handler) { handlers.set(String(id), handler); return call("commands.register", [id]); } }),
  statusBar: Object.freeze({ set: function (id, text) { return call("statusBar.set", [id, text]); } }),
  ui: Object.freeze({ notify: function (message) { return call("ui.notify", [message]); } }),
  editor: Object.freeze({
    getActive: function () { return call("editor.getActive", []); },
    getText: function () { return call("editor.getText", []); },
    replaceSelection: function (text) { return call("editor.replaceSelection", [text]); },
    onDidChange: function (l) { listeners.push(l); return call("editor.onDidChange", []); }
  }),
  storage: Object.freeze({ get: function (k) { return call("storage.get", [k]); }, set: function (k, v) { return call("storage.set", [k, v]); } }),
  _call: call
});
self.rae = rae;
})();
`;
}

/** Wraps the plugin's code after the prelude; `ready` once its top level has run. */
export const workerSource = (plugin: { id: string; version: string }, code: string) => `${prelude(plugin)}\n;(function (rae) {\n${code}\n})(self.rae);\nself.rae._call("host.ready", []).catch(function () {});\n`;

export const LIMITS = {
  /** A message over this (JSON) is dropped and counted. */
  messageBytes: 256 * 1024,
  startMs: 5000,
  /** More calls than this in a second stop the plugin. */
  callsPerSecond: 100,
  notifyChars: 200,
  statusChars: 60,
  writeBytes: 256 * 1024,
  textBytes: 2 * 1024 * 1024,
  storageBytes: 64 * 1024,
  /** An editor write is allowed this long after a user's command (A7), or until its handler ends. */
  userActionMs: 3000,
  running: 20,
  editorDebounceMs: 150,
} as const;

/**
 * A message's size, about its JSON length, measured without copying it and stopping once over `cap`:
 * text by its length, numbers and the like as a few characters, binary data by 4 per byte; anything
 * that isn't plain data (a Map, a Blob...) counts as over.
 */
export function messageSize(v: unknown, cap: number): number {
  let n = 0;
  const todo: unknown[] = [v];
  while (todo.length && n <= cap) {
    const x = todo.pop();
    if (typeof x === "string") n += x.length + 2;
    else if (x === null || typeof x !== "object") n += 8;
    else if (ArrayBuffer.isView(x) || x instanceof ArrayBuffer) n += 4 * x.byteLength + 2;
    else if (Array.isArray(x)) {
      n += 2;
      for (let i = 0; i < x.length && n <= cap; i++, n++) todo.push(x[i]);
    } else if (Object.getPrototypeOf(x) === Object.prototype || Object.getPrototypeOf(x) === null) {
      n += 2;
      for (const k in x) {
        if (n > cap) break;
        n += k.length + 4;
        todo.push((x as Record<string, unknown>)[k]);
      }
    } else return Infinity;
  }
  return n;
}

/**
 * Every message from a worker, before anything else (F7.3, review S4): counted against the calls a
 * second whatever its size (over the limit: "stop"), then one over the size limit is "drop"ped.
 */
export function admitMessage(calls: number[], now: number, data: unknown): { calls: number[]; verdict: "ok" | "drop" | "stop" } {
  const recent = calls.filter((t) => now - t < 1000);
  recent.push(now);
  if (recent.length > LIMITS.callsPerSecond) return { calls: recent, verdict: "stop" };
  return { calls: recent, verdict: messageSize(data, LIMITS.messageBytes) > LIMITS.messageBytes ? "drop" : "ok" };
}

/** The calm budget (D13, design §9). */
export const CALM = {
  statusMs: 500,
  statusShown: 3,
  noticeGapMs: 1000,
  noticeWindowMs: 30_000,
  noticesPerWindow: 3,
  appNoticeKeepMs: 2000,
  holdMaxMs: 7000,
} as const;

/** When a status item's newest text may be applied (trailing throttle, 500 ms per item). */
export const statusDelay = (lastApplied: number, now: number) => Math.max(0, lastApplied + CALM.statusMs - now);

/** A plugin's notice allowed now: one a second, three in 30 s (the rest are dropped and counted). */
export const allowNotice = (sent: readonly number[], now: number) => !sent.some((t) => now - t < CALM.noticeGapMs) && sent.filter((t) => now - t < CALM.noticeWindowMs).length < CALM.noticesPerWindow;

/** A plugin notice: shown, held (the user is busy, or an app notice is younger than 2 s), or dropped once held 7 s. */
export function noticeTiming(o: { now: number; since: number; busy: boolean; appNoticeAt?: number }): "show" | "hold" | "drop" {
  if (o.now - o.since >= CALM.holdMaxMs) return "drop";
  if (o.busy || (o.appNoticeAt !== undefined && o.now - o.appNoticeAt < CALM.appNoticeKeepMs)) return "hold";
  return "show";
}

/** The status bar's plugin items: three shown, the rest behind "+N". */
export const splitStatus = <T,>(items: readonly T[]) => ({ shown: items.slice(0, CALM.statusShown), more: items.slice(CALM.statusShown) });

// ── handleCall: every method, checked ────────────────────────────────────────────────────────────

export interface ActiveEditor {
  file: string;
  language: string;
  lineCount: number;
  readOnly: boolean;
  selection: { from: number; to: number; text: string };
}
export interface EditorAdapter {
  active(): ActiveEditor | null;
  text(): string | null;
  replace(text: string): void;
}
export interface HostCtx {
  plugin: { id: string; name: string; permissions: readonly PluginPermission[]; commands: ReadonlySet<string>; statusItems: ReadonlySet<string> };
  editor: EditorAdapter;
  /** Inside a user's command (A7). */
  userAction: () => boolean;
  registered: Set<string>;
  setStatus: (id: string, text: string | null) => void;
  notify: (message: string) => void;
  /** The app's own notice (not the plugin's): a read-only file. */
  appNotice: (message: string) => void;
  watch: () => void;
  storage: { get: (key: string) => unknown; set: (key: string, value: unknown) => boolean };
  ready: () => void;
}
export type CallError = { code: "denied" | "unknown" | "invalid" | "busy"; message: string };
export type CallResult = { ok: true; value: unknown } | { ok: false; error: CallError };

const ok = (value: unknown = null): CallResult => ({ ok: true, value });
const no = (code: CallError["code"], message: string): CallResult => ({ ok: false, error: { code, message } });
const oneLine = (s: string) => s.replace(/[\r\n\t]+/g, " ");

/** One call from a worker, checked in the main window: allow-list, arguments, permission, declared ids. */
export function handleCall(ctx: HostCtx, method: unknown, args: unknown): CallResult {
  if (typeof method !== "string") return no("invalid", "method must be a string");
  if (!Array.isArray(args)) return no("invalid", "args must be a list");
  const can = (p: PluginPermission) => ctx.plugin.permissions.includes(p);
  switch (method) {
    case "host.ready":
      ctx.ready();
      return ok();
    case "commands.register": {
      const [id] = args;
      if (typeof id !== "string" || !ctx.plugin.commands.has(id)) return no("invalid", "That command isn't declared in plugin.json");
      ctx.registered.add(id);
      return ok();
    }
    case "statusBar.set": {
      const [id, text] = args;
      if (typeof id !== "string" || !ctx.plugin.statusItems.has(id)) return no("invalid", "That status item isn't declared in plugin.json");
      if (text !== null && typeof text !== "string") return no("invalid", "text must be a string or null");
      if (typeof text === "string" && text.length > LIMITS.statusChars) return no("invalid", `text is longer than ${LIMITS.statusChars} characters`);
      ctx.setStatus(id, text === null || !text.trim() ? null : oneLine(text));
      return ok();
    }
    case "ui.notify": {
      const [m] = args;
      if (typeof m !== "string" || !m.trim()) return no("invalid", "message must be text");
      if (m.length > LIMITS.notifyChars) return no("invalid", `message is longer than ${LIMITS.notifyChars} characters`);
      ctx.notify(oneLine(m));
      return ok();
    }
    case "editor.getActive":
      if (!can("editor:read")) return no("denied", "Needs the editor:read permission");
      return ok(ctx.editor.active());
    case "editor.getText": {
      if (!can("editor:read")) return no("denied", "Needs the editor:read permission");
      const text = ctx.editor.text();
      if (text !== null && text.length > LIMITS.textBytes) return no("invalid", "The file is larger than 2 MB");
      return ok(text);
    }
    case "editor.onDidChange":
      if (!can("editor:read")) return no("denied", "Needs the editor:read permission");
      ctx.watch();
      return ok();
    case "editor.replaceSelection": {
      if (!can("editor:write")) return no("denied", "Needs the editor:write permission");
      const [text] = args;
      if (typeof text !== "string") return no("invalid", "text must be a string");
      if (text.length > LIMITS.writeBytes) return no("invalid", "text is larger than 256 KB");
      if (!ctx.userAction()) return no("denied", "Edits are only allowed while running one of the plugin's commands");
      const a = ctx.editor.active();
      if (!a) return no("busy", "No file is open in the editor");
      if (a.readOnly) {
        ctx.appNotice(`${a.file} is read-only, so ${ctx.plugin.name} can't change it.`);
        return no("busy", "The file is read-only");
      }
      ctx.editor.replace(text);
      return ok();
    }
    case "storage.get": {
      const [key] = args;
      if (typeof key !== "string" || key.length > 100) return no("invalid", "key must be text up to 100 characters");
      return ok(ctx.storage.get(key) ?? null);
    }
    case "storage.set": {
      const [key, value] = args;
      if (typeof key !== "string" || key.length > 100) return no("invalid", "key must be text up to 100 characters");
      return ctx.storage.set(key, value) ? ok() : no("invalid", "The plugin's storage is over 64 KB");
    }
    default:
      return no("unknown", "Unknown method");
  }
}

// ── The running sandboxes (DOM) ──────────────────────────────────────────────────────────────────

export interface StartOptions {
  id: string;
  version: string;
  code: string;
  ctx: Omit<HostCtx, "userAction" | "ready">;
  onRunning: () => void;
  onFailed: (reason: string) => void;
  onDropped: () => void;
}
interface Sandbox {
  opts: StartOptions;
  frame: HTMLIFrameElement;
  port?: MessagePort;
  timer?: ReturnType<typeof setTimeout>;
  calls: number[];
  n: number;
  invoking?: number;
  until: number;
  done: boolean;
}
const sandboxes = new Map<string, Sandbox>();

function fail(s: Sandbox, reason: string) {
  if (s.done) return;
  stopPlugin(s.opts.id);
  s.opts.onFailed(reason);
}

function onPortMessage(s: Sandbox, e: MessageEvent) {
  if (s.done) return;
  const a = admitMessage(s.calls, Date.now(), e.data);
  s.calls = a.calls;
  if (a.verdict === "stop") return fail(s, "Stopped: too many requests");
  if (a.verdict === "drop") return s.opts.onDropped();
  const m = e.data as { t?: unknown; n?: unknown; method?: unknown; args?: unknown } | null;
  if (!m || typeof m !== "object") return;
  if (m.t === "done") {
    if (m.n === s.invoking) s.until = 0;
    return;
  }
  if (m.t !== "call" || typeof m.n !== "number") return;
  const ctx: HostCtx = {
    ...s.opts.ctx,
    userAction: () => Date.now() < s.until,
    ready: () => {
      clearTimeout(s.timer);
      s.opts.onRunning();
    },
  };
  let r: CallResult;
  try {
    r = handleCall(ctx, m.method, m.args);
  } catch {
    r = no("invalid", "The call failed");
  }
  s.port?.postMessage({ t: "result", n: m.n, ...r });
}

function onWindowMessage(e: MessageEvent) {
  for (const s of sandboxes.values()) {
    if (e.source !== s.frame.contentWindow) continue;
    const d = e.data as { t?: unknown; message?: unknown } | null;
    if (d?.t === "ready" && !s.port) {
      const ch = new MessageChannel();
      s.port = ch.port1;
      ch.port1.onmessage = (ev) => onPortMessage(s, ev);
      s.frame.contentWindow!.postMessage({ code: workerSource({ id: s.opts.id, version: s.opts.version }, s.opts.code) }, "*", [ch.port2]);
    } else if (d?.t === "error") fail(s, `Stopped: ${String(d.message).slice(0, 200)}`);
    return;
  }
}

let listening = false;
/** Starts a code plugin in its sandbox; `onRunning` once its top level ran, `onFailed` on a timeout, an error or a limit. */
export function startPlugin(opts: StartOptions) {
  stopPlugin(opts.id);
  if (sandboxes.size >= LIMITS.running) return opts.onFailed("Not started: 20 plugins are already running");
  if (!listening) {
    listening = true;
    window.addEventListener("message", onWindowMessage);
  }
  const frame = document.createElement("iframe");
  for (const [k, v] of Object.entries(frameAttributes(opts.id))) frame.setAttribute(k, v);
  const s: Sandbox = { opts, frame, calls: [], n: 0, until: 0, done: false };
  s.timer = setTimeout(() => fail(s, "Didn't start within 5 seconds"), LIMITS.startMs);
  sandboxes.set(opts.id, s);
  document.body.appendChild(frame);
}

/** Removes a plugin's iframe (which ends its worker). */
export function stopPlugin(id: string) {
  const s = sandboxes.get(id);
  if (!s) return;
  s.done = true;
  clearTimeout(s.timer);
  s.port?.close();
  s.frame.remove();
  sandboxes.delete(id);
}

/** Runs a plugin's command; `fromUser` opens the editor-write window until its handler ends (A7). */
export function invokeCommand(id: string, command: string, fromUser: boolean) {
  const s = sandboxes.get(id);
  if (!s?.port) return;
  const n = ++s.n;
  if (fromUser) {
    s.invoking = n;
    s.until = Date.now() + LIMITS.userActionMs;
  }
  s.port.postMessage({ t: "invoke", command, n });
}

/** Sends the worker an editor event (its `onDidChange` listeners). */
export function sendEvent(id: string, data: unknown) {
  sandboxes.get(id)?.port?.postMessage({ t: "event", name: "editor", data });
}

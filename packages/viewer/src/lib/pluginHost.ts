import { pluginSent } from "@pervidere/schema/say";
import { LEGACY_PLUGIN_GLOBAL } from "@pervidere/schema/legacy";
import { PLUGIN_BOOT, allowedUrl, hasControlChar, pluginBranchError, type PluginPermission, type PluginSecretDecl, type PluginSourceDecl, type PluginViewDecl } from "@pervidere/schema/plugins";
import { normalizeDetail, normalizeView, type Detail, type ViewState } from "./pluginViews.ts";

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
export const BOOTSTRAP = `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="${CSP}"><script>${PLUGIN_BOOT}</script></head><body></body></html>`;

/** The iframe's attributes (A4): no `allow`, no `src`. */
export const frameAttributes = (id: string): Record<string, string> => ({ sandbox: "allow-scripts", hidden: "", "data-pv-plugin": id, srcdoc: BOOTSTRAP });

/** The worker's `pervidere` global (host API v2, spec §7.4): promise calls over the port, its handler tables. */
export function prelude(plugin: { id: string; version: string }): string {
  return `(function () {
"use strict";
var port, n = 0, pending = new Map(), handlers = new Map(), filters = new Map(), opens = new Map(), searches = new Map(), sources = new Map(), listeners = [], secretListeners = [], queue = [];
function send(m) { if (port) port.postMessage(m); else queue.push(m); }
function call(method, args) { return new Promise(function (ok, no) { var id = ++n; pending.set(id, { ok: ok, no: no }); send({ t: "call", n: id, method: method, args: args }); }); }
self.onmessage = function (e) {
  if (port || !e.ports || !e.ports[0]) return;
  port = e.ports[0]; self.onmessage = null;
  port.onmessage = function (ev) {
    var m = ev.data || {};
    if (m.t === "result") { var p = pending.get(m.n); if (p) { pending.delete(m.n); m.ok ? p.ok(m.value) : p.no(m.error); } }
    else if (m.t === "invoke") { var h = handlers.get(m.command); Promise.resolve().then(function () { return h && h(m.arg); }).catch(function () {}).then(function () { send({ t: "done", n: m.n }); }); }
    else if (m.t === "event" && m.name === "editor") listeners.forEach(function (l) { try { l(m.data); } catch (_) {} });
    else if (m.t === "event" && m.name === "secrets") secretListeners.forEach(function (l) { Promise.resolve().then(function () { return l(m.data); }).catch(function () {}); });
    else if (m.t === "filter") { var f = filters.get(m.view); if (f) Promise.resolve().then(function () { return f(m.values); }).catch(function () {}); }
    else if (m.t === "search") { var q = searches.get(m.view); if (q) Promise.resolve().then(function () { return q(m.query); }).catch(function () {}); }
    else if (m.t === "source") { var sh = sources.get(m.source); Promise.resolve().then(function () { return sh ? sh(m.ask) : null; }).then(function (r) { return call("sources.answer", [m.n, r === undefined ? null : r]); }, function () { return call("sources.answer", [m.n, null]); }).catch(function () {}); }
    else if (m.t === "open") { var o = opens.get(m.view); Promise.resolve().then(function () { return o ? o(m.row) : null; }).then(function (d) { return call("views.detail", [m.n, d === undefined ? null : d]); }, function () { return call("views.detail", [m.n, null]); }).catch(function () {}); }
  };
  queue.forEach(function (m) { port.postMessage(m); }); queue = [];
};
var pervidere = Object.freeze({
  apiVersion: 5,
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
  net: Object.freeze({ fetch: function (url, init) { return call("net.fetch", [url, init === undefined ? {} : init]); } }),
  secrets: Object.freeze({ has: function (id) { return call("secrets.has", [id]); }, host: function (id) { return call("secrets.host", [id]); }, request: function (id) { return call("secrets.request", [id]); }, onDidChange: function (l) { var p = call("secrets.onDidChange", []); p.then(function () { secretListeners.push(l); }, function () {}); return p; } }),
  views: Object.freeze({
    set: function (id, state) { return call("views.set", [id, state]); },
    filters: function (id) { return call("views.filters", [id]); },
    onFilter: function (id, h) { filters.set(String(id), h); return call("views.onFilter", [id]); },
    onSearch: function (id, h) { searches.set(String(id), h); return call("views.onSearch", [id]); },
    onOpen: function (id, h) { opens.set(String(id), h); return call("views.onOpen", [id]); }
  }),
  sources: Object.freeze({ provide: function (id, h) { sources.set(String(id), h); return call("sources.provide", [id]); } }),
  git: Object.freeze({ current: function () { return call("git.current", []); }, createBranch: function (name, opts) { return call("git.createBranch", [name, opts === undefined ? {} : opts]); } }),
  threads: Object.freeze({ start: function (o) { return call("threads.start", [o]); } }),
  _call: call
});
self.pervidere = self.${LEGACY_PLUGIN_GLOBAL} = pervidere;
})();
`;
}

/** Wraps the plugin's code after the prelude; `ready` once its top level has run. */
export const workerSource = (plugin: { id: string; version: string }, code: string) => `${prelude(plugin)}\n;(function (pervidere, ${LEGACY_PLUGIN_GLOBAL}) {\n${code}\n})(self.pervidere, self.pervidere);\nself.pervidere._call("host.ready", []).catch(function () {});\n`;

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
  netConcurrent: 4,
  netPerMinute: 60,
  /** More requests than this in 10 minutes stop the plugin. */
  netBurstStop: 600,
  netBodyBytes: 128 * 1024,
  viewMs: 250,
  promptChars: 4000,
  titleChars: 120,
  branchChars: 100,
  barViews: 3,
  filterMs: 300,
  /** What is typed in a view's search box is sent once the typing pauses this long (Enter: at once). */
  searchMs: 400,
  searchChars: 200,
  detailMs: 20_000,
} as const;

/** A request budget per plugin: 4 at once, 60 a minute (busy), 600 in 10 minutes (stop). */
export function admitNet(log: readonly number[], inFlight: number, now: number): { log: number[]; verdict: "ok" | "busy" | "stop" } {
  const recent = log.filter((t) => now - t < 600_000);
  if (recent.length >= LIMITS.netBurstStop) return { log: recent, verdict: "stop" };
  if (inFlight >= LIMITS.netConcurrent || recent.filter((t) => now - t < 60_000).length >= LIMITS.netPerMinute) return { log: recent, verdict: "busy" };
  return { log: [...recent, now], verdict: "ok" };
}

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
  // ── host API v2 (all optional: a v1 host has none) ──
  /** The plugin's declared views, secrets and hosts (as consented). */
  declared?: { views: readonly PluginViewDecl[]; secrets: readonly PluginSecretDecl[]; hosts: readonly string[]; links: readonly string[] };
  /** Ends the user-action window (A9: one dialog per user action). */
  consume?: () => void;
  /** The request budget's state, and the plugin's stop. */
  netState?: { log: number[]; inFlight: number };
  stop?: (reason: string) => void;
  net?: (url: string, init: NetInit) => Promise<CallResult>;
  secrets?: { has: (id: string) => Promise<boolean>; host: (id: string) => Promise<string | null>; request: (id: string) => Promise<CallResult> };
  views?: { set: (view: string, state: ViewState) => void; filters: (view: string) => Record<string, string>; watchFilter: (view: string) => void; watchOpen: (view: string) => void; detail: (n: number, doc: Detail | null, error?: string) => void };
  /** API v5: the plugin's declared data sources; `answer` gives back what is wrong with an answer, if anything. */
  sources?: { declared: readonly PluginSourceDecl[]; provide: (source: string) => void; answer: (n: number, value: unknown) => string | undefined };
  git?: { current: () => Promise<unknown>; createBranch: (name: string, issue?: { view: string; row: string }) => Promise<CallResult> };
  threads?: { start: (o: { title: string; prompt: string }) => Promise<CallResult> };
}
export interface NetInit {
  method: string;
  headers: Record<string, string>;
  body?: string;
  secret?: string;
  timeoutMs?: number;
}
export type CallCode = "denied" | "unknown" | "invalid" | "busy" | "blocked" | "redirect" | "too_large" | "timeout" | "unsupported" | "no_secret" | "network" | "exists" | "changed";
export type CallError = { code: CallCode; message: string };
export type CallResult = { ok: true; value: unknown } | { ok: false; error: CallError };

export const ok = (value: unknown = null): CallResult => ({ ok: true, value });
export const no = (code: CallError["code"], message: string): CallResult => ({ ok: false, error: { code, message } });
const oneLine = (s: string) => s.replace(/[\r\n\t]+/g, " ");

/** One call from a worker, checked in the main window: allow-list, arguments, permission, declared ids. */
export function handleCall(ctx: HostCtx, method: unknown, args: unknown): CallResult {
  if (typeof method !== "string") return no("invalid", pluginSent("method", "a string"));
  if (!Array.isArray(args)) return no("invalid", pluginSent("args", "a list"));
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
      if (text !== null && typeof text !== "string") return no("invalid", pluginSent("text", "a string or null"));
      if (typeof text === "string" && text.length > LIMITS.statusChars) return no("invalid", `text is longer than ${LIMITS.statusChars} characters`);
      ctx.setStatus(id, text === null || !text.trim() ? null : oneLine(text));
      return ok();
    }
    case "ui.notify": {
      const [m] = args;
      if (typeof m !== "string" || !m.trim()) return no("invalid", pluginSent("message", "text"));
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
      if (typeof text !== "string") return no("invalid", pluginSent("text", "a string"));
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
      if (typeof key !== "string" || key.length > 100) return no("invalid", pluginSent("key", "text up to 100 characters"));
      return ok(ctx.storage.get(key) ?? null);
    }
    case "storage.set": {
      const [key, value] = args;
      if (typeof key !== "string" || key.length > 100) return no("invalid", pluginSent("key", "text up to 100 characters"));
      return ctx.storage.set(key, value) ? ok() : no("invalid", "The plugin's storage is over 64 KB");
    }
    default:
      return no("unknown", "Unknown method");
  }
}

const V2 = new Set(["net.fetch", "secrets.has", "secrets.host", "secrets.request", "secrets.onDidChange", "views.set", "views.filters", "views.onFilter", "views.onSearch", "views.onOpen", "views.detail", "sources.provide", "sources.answer", "git.current", "git.createBranch", "threads.start"]);
/** Any call from a worker: v1 methods answer at once, v2 ones may answer later (network, dialogs). */
export function hostCall(ctx: HostCtx, method: unknown, args: unknown): CallResult | Promise<CallResult> {
  if (typeof method === "string" && V2.has(method) && Array.isArray(args)) return handleV2(ctx, method, args, (p) => ctx.plugin.permissions.includes(p));
  return handleCall(ctx, method, args);
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"];

/** Host API v2 (spec §7.4 + design §14–§17): network, secrets, views, git, threads. */
function handleV2(ctx: HostCtx, method: string, args: unknown[], can: (p: PluginPermission) => boolean): CallResult | Promise<CallResult> {
  const d = ctx.declared ?? { views: [], secrets: [], hosts: [], links: [] };
  const view = (id: unknown) => (typeof id === "string" ? d.views.find((v) => v.id === id) : undefined);
  const secret = (id: unknown) => (typeof id === "string" ? d.secrets.find((s) => s.id === id) : undefined);
  /** A dialog call: only inside a user's command, and the first one ends the window (A9). */
  const dialog = (): CallResult | undefined => {
    if (!ctx.userAction()) return no("denied", "Only allowed while running one of the plugin's commands");
    ctx.consume?.();
    return undefined;
  };
  switch (method) {
    case "net.fetch": {
      if (!can("network") || !ctx.net) return no("denied", "Needs the network permission");
      const [url, init] = args;
      if (typeof url !== "string" || url.length > 2048) return no("invalid", pluginSent("url", "text up to 2,048 characters"));
      if (!allowedUrl(url, d.hosts)) {
        let host = url;
        try {
          host = new URL(url).host || url;
        } catch {
          /* the url itself */
        }
        return no("denied", `Not an allowed site: ${host.slice(0, 100)}`);
      }
      if (init !== undefined && !isObj(init)) return no("invalid", pluginSent("init", "an object"));
      const i = (init ?? {}) as Record<string, unknown>;
      const m = i.method === undefined ? "GET" : typeof i.method === "string" ? i.method.toUpperCase() : "";
      if (!METHODS.includes(m)) return no("invalid", `method ${String(i.method).slice(0, 20)} isn't allowed`);
      const headers: Record<string, string> = {};
      if (i.headers !== undefined) {
        if (!isObj(i.headers)) return no("invalid", pluginSent("headers", "an object"));
        for (const [k, v] of Object.entries(i.headers)) {
          if (typeof v !== "string") return no("invalid", pluginSent(`header ${k.slice(0, 40)}`, `text`));
          headers[k] = v;
        }
      }
      if (i.body !== undefined && typeof i.body !== "string") return no("invalid", pluginSent("body", "text"));
      if (typeof i.body === "string" && m === "GET") return no("invalid", "A GET request can't have a body");
      if (typeof i.body === "string" && i.body.length > LIMITS.netBodyBytes) return no("invalid", "body is larger than 128 KB");
      if (i.secret !== undefined && !(can("secrets") && secret(i.secret))) return no("denied", "That secret isn't declared, or the secrets permission is missing");
      if (i.timeoutMs !== undefined && (typeof i.timeoutMs !== "number" || i.timeoutMs < 100 || i.timeoutMs > 30_000)) return no("invalid", pluginSent("timeoutMs", "100–30,000"));
      if (ctx.netState) {
        const a = admitNet(ctx.netState.log, ctx.netState.inFlight, Date.now());
        ctx.netState.log = a.log;
        if (a.verdict === "stop") {
          ctx.stop?.("Stopped: too many requests");
          return no("busy", "Too many requests");
        }
        if (a.verdict === "busy") return no("busy", "Too many requests at once: try again in a moment");
      }
      const st = ctx.netState;
      if (st) st.inFlight++;
      return ctx
        .net(url, { method: m, headers, ...(typeof i.body === "string" ? { body: i.body } : {}), ...(typeof i.secret === "string" ? { secret: i.secret } : {}), ...(typeof i.timeoutMs === "number" ? { timeoutMs: i.timeoutMs } : {}) })
        .finally(() => {
          if (st) st.inFlight--;
        });
    }
    case "secrets.has": {
      if (!can("secrets") || !ctx.secrets) return no("denied", "Needs the secrets permission");
      if (!secret(args[0])) return no("invalid", "That secret isn't declared in plugin.json");
      return ctx.secrets.has(args[0] as string).then((v) => ok(v));
    }
    case "secrets.host": {
      // the site the user saved with a slot secret (Jira A6): the plugin builds its URLs from it; never the email
      if (!can("secrets") || !ctx.secrets) return no("denied", "Needs the secrets permission");
      if (!secret(args[0])?.userHost) return no("invalid", "That secret has no site (userHost) in plugin.json");
      return ctx.secrets.host(args[0] as string).then((v) => ok(v));
    }
    case "secrets.onDidChange": {
      // the app tells the worker after every save or forget of one of its secrets (the view's Set and Settings alike)
      if (!can("secrets") || !ctx.secrets) return no("denied", "Needs the secrets permission");
      return ok();
    }
    case "secrets.request": {
      if (!can("secrets") || !ctx.secrets) return no("denied", "Needs the secrets permission");
      if (!secret(args[0])) return no("invalid", "That secret isn't declared in plugin.json");
      // one argument only: a plugin can't prefill the site or the email (A2)
      return dialog() ?? ctx.secrets.request(args[0] as string);
    }
    case "views.set": {
      const v = view(args[0]);
      if (!v || !ctx.views) return no("invalid", "That view isn't declared in plugin.json");
      const r = normalizeView(args[1], { commands: ctx.plugin.commands, links: d.links });
      if (!r.ok) return no("invalid", r.error);
      ctx.views.set(v.id, r.value);
      return ok();
    }
    case "views.filters": {
      const v = view(args[0]);
      if (!v || !ctx.views) return no("invalid", "That view isn't declared in plugin.json");
      return ok(ctx.views.filters(v.id));
    }
    case "views.onFilter": {
      const v = view(args[0]);
      if (!v || !ctx.views) return no("invalid", "That view isn't declared in plugin.json");
      ctx.views.watchFilter(v.id);
      return ok();
    }
    case "views.onSearch": {
      if (!view(args[0])?.search || !ctx.views) return no("invalid", "onSearch needs a view declared with \"search\"");
      return ok();
    }
    case "views.onOpen": {
      const v = view(args[0]);
      if (!v?.tabs || !ctx.views) return no("invalid", "onOpen needs a view declared with \"tabs\": true");
      ctx.views.watchOpen(v.id);
      return ok();
    }
    case "views.detail": {
      const [n, doc] = args;
      if (typeof n !== "number" || !ctx.views) return no("invalid", "Unknown request");
      if (doc === null) {
        ctx.views.detail(n, null);
        return ok();
      }
      const r = normalizeDetail(doc, { commands: ctx.plugin.commands, links: d.links, name: ctx.plugin.name });
      ctx.views.detail(n, r.ok ? r.value : null, r.ok ? undefined : r.error);
      return r.ok ? ok() : no("invalid", r.error);
    }
    case "sources.provide": {
      // API v5: the plugin answers a custom panel's ask for one of its declared sources (lib/pluginSources.ts)
      if (typeof args[0] !== "string" || !ctx.sources?.declared.some((x) => x.id === args[0])) return no("invalid", "That source isn't declared in plugin.json");
      ctx.sources.provide(args[0]);
      return ok();
    }
    case "sources.answer": {
      const [n, value] = args;
      if (typeof n !== "number" || !ctx.sources) return no("invalid", "Unknown request");
      const problem = ctx.sources.answer(n, value);
      return problem ? no("invalid", problem) : ok();
    }
    case "git.current":
      if (!can("git:read") || !ctx.git) return no("denied", "Needs the git:read permission");
      return ctx.git.current().then((v) => ok(v ?? null));
    case "git.createBranch": {
      if (!can("git:branch") || !ctx.git) return no("denied", "Needs the git:branch permission");
      const [name, opts] = args;
      const why = pluginBranchError(name);
      if (why) return no("invalid", why);
      let issue: { view: string; row: string } | undefined;
      if (opts !== undefined && !isObj(opts)) return no("invalid", pluginSent("options", "an object"));
      const iss = isObj(opts) ? opts.issue : undefined;
      if (iss !== undefined) {
        if (!isObj(iss) || !view(iss.view)?.tabs) return no("invalid", pluginSent("issue.view", "the plugin's tabs view"));
        if (typeof iss.row !== "string" || !iss.row || iss.row.length > 200) return no("invalid", pluginSent("issue.row", "text up to 200 characters"));
        issue = { view: iss.view as string, row: iss.row };
      }
      return dialog() ?? ctx.git.createBranch(name as string, issue);
    }
    case "threads.start": {
      if (!can("threads:create") || !ctx.threads) return no("denied", "Needs the threads:create permission");
      const [o] = args;
      if (!isObj(o)) return no("invalid", "Pass {title, prompt}");
      const { title, prompt } = o;
      if (typeof title !== "string" || !title.trim() || title.length > LIMITS.titleChars || hasControlChar(title)) return no("invalid", pluginSent("title", "one line of 1–120 characters"));
      if (typeof prompt !== "string" || prompt.length > LIMITS.promptChars) return no("invalid", pluginSent("prompt", "text up to 4,000 characters"));
      return dialog() ?? ctx.threads.start({ title: title.trim(), prompt });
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
  ctx: Omit<HostCtx, "userAction" | "ready" | "consume" | "netState" | "stop">;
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
  net: { log: number[]; inFlight: number };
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
    consume: () => {
      s.until = 0;
    },
    netState: s.net,
    stop: (reason) => fail(s, reason),
    ready: () => {
      clearTimeout(s.timer);
      s.opts.onRunning();
    },
  };
  const n = m.n;
  const post = (r: CallResult) => {
    if (!s.done) s.port?.postMessage({ t: "result", n, ...r });
  };
  let r: CallResult | Promise<CallResult>;
  try {
    r = hostCall(ctx, m.method, m.args);
  } catch {
    r = no("invalid", "The call failed");
  }
  if (r instanceof Promise) r.then(post, (e: unknown) => post(no("network", String((e as Error)?.message ?? e).slice(0, 200))));
  else post(r);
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
  const s: Sandbox = { opts, frame, calls: [], n: 0, until: 0, done: false, net: { log: [], inFlight: 0 } };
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
export function invokeCommand(id: string, command: string, fromUser: boolean, arg?: { view: string; row: string }) {
  const s = sandboxes.get(id);
  if (!s?.port) return;
  const n = ++s.n;
  if (fromUser) {
    s.invoking = n;
    s.until = Date.now() + LIMITS.userActionMs;
  }
  s.port.postMessage({ t: "invoke", command, n, ...(arg ? { arg: { view: arg.view, row: arg.row } } : {}) });
}

/** Sends a view's filter values (not a user action). */
export function sendFilter(id: string, view: string, values: Record<string, string>) {
  sandboxes.get(id)?.port?.postMessage({ t: "filter", view, values });
}

/** Sends what the view's search box holds now (`""`: cleared); not a user action. */
export function sendSearch(id: string, view: string, query: string) {
  sandboxes.get(id)?.port?.postMessage({ t: "search", view, query });
}

/** Asks the worker's open handler for a row's document; the answer comes back as `views.detail(n, doc)`. */
export function sendOpen(id: string, view: string, row: string, n: number): boolean {
  const port = sandboxes.get(id)?.port;
  port?.postMessage({ t: "open", view, row, n });
  return !!port;
}

/** Asks the worker's source handler for rows (a custom panel reads it); the answer comes back as `sources.answer(n, result)`. */
export function sendSource(id: string, source: string, n: number, ask: unknown): boolean {
  const port = sandboxes.get(id)?.port;
  port?.postMessage({ t: "source", source, n, ask });
  return !!port;
}

/** Tells the worker one of its secrets was saved or forgotten (its `secrets.onDidChange` listeners): never the value. */
export function sendSecrets(id: string, name: string) {
  sandboxes.get(id)?.port?.postMessage({ t: "event", name: "secrets", data: { id: name } });
}

/** Sends the worker an editor event (its `onDidChange` listeners). */
export function sendEvent(id: string, data: unknown) {
  sandboxes.get(id)?.port?.postMessage({ t: "event", name: "editor", data });
}

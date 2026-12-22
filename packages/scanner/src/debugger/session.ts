import type { DebugBreakpoint, DebugConsoleEntry, DebugFrame, DebugPaused, DebugStatus, LiveValue } from "@pervidere/schema";
import { isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Resolver } from "../preview/frames.ts";

/*
 * One JavaScript runtime being debugged: the preview's page (a frame target of the browser) or a
 * Node process of the project's dev server (its inspector). It keeps the scripts the runtime loaded,
 * binds breakpoints in them through their source maps, maps pauses and console output back to the
 * sources, and answers the paused frame's questions (properties, evaluate). The Debugger owns the
 * connections and the breakpoint list; this is what's the same for every runtime.
 *
 * Ids handed out (call frames, object refs) carry the session's key (`<key>|<id>`), so a request
 * finds its runtime again; the page's key is empty (its ids go as they are).
 */

/** A logpoint's mark, first in its console.log: the console entry is the logpoint's, not the page's. */
export const LOGPOINT = "⁣pv-lp:";
/** Scripts stepping never stops in (regexes on their URLs). */
export const BLACKBOX = [
  "/node_modules/",
  "/\\.vite/deps/",
  "/@vite/",
  "/@react-refresh",
  "/_next/static/chunks/(webpack|framework|main)",
  "__pv_preview",
  "^node:",
  "/next/dist/",
  // Turbopack's chunks of packages (`node_modules_next_dist_…js`) and its runtime
  "/node_modules_[^/]*$",
  "\\[turbopack\\]",
];
/** What a pause hands out (scope objects, evaluated values): let go on resume, so the runtime can free them. */
export const PAUSE_GROUP = "pv-pause";

/** Await parents kept in a pause's call stack. */
const ASYNC_DEPTH = 16;
/** Steps taken by themselves through code with no source (a bundler's glue) before giving up. */
const SMART_STEPS = 300;

export type Send = <T = unknown>(method: string, params?: Record<string, unknown>) => Promise<T>;

/** What a session asks of the Debugger that owns it. */
export interface SessionHost {
  breakpoints(): DebugBreakpoint[];
  /** A breakpoint was bound (`line`: where it really is, when that's another line), or hit. */
  bound(id: string, line: number | undefined): void;
  hit(id: string): void;
  bindingsChanged(): void;
  pushConsole(e: Omit<DebugConsoleEntry, "seq" | "time">): void;
  paused(session: ScriptSession, paused: DebugPaused): void;
  resumed(session: ScriptSession): void;
}

interface Script {
  url: string;
  /** Its parts that aren't the project's are blackboxed (set on its first pause). */
  ranged?: boolean;
  /** CDP breakpoint ids per breakpoint id bound in it. */
  bound: Map<string, string>;
}

export interface SessionOptions {
  /** "" for the page; servers' are "s1", "s2"… */
  key: string;
  /** Shown with its pauses and console entries ("server"); none for the page. */
  label?: string;
  send: Send;
  resolver: () => Resolver | undefined;
  /** Scripts of the project (breakpoints are bound in them). */
  wants: (url: string) => boolean;
  host: SessionHost;
  /**
   * Test debug runs (A2): breakpoints bound before the runtime's code runs. (a) predicted ones by URL
   * (`Debugger.setBreakpointByUrl` on the file under `root`) sent before the runtime is released;
   * (b) an instrumentation pause before each script with a source map, held until its breakpoints
   * are bound, never shown.
   */
  holdOnLoad?: boolean;
  /** The project folder breakpoints' paths start at (for the predicted URLs). */
  root?: string;
}

export class ScriptSession {
  readonly key: string;
  readonly label: string | undefined;
  private send: Send;
  private resolver: () => Resolver | undefined;
  private wants: (url: string) => boolean;
  private host: SessionHost;
  private scripts = new Map<string, Script>();
  /** Every script's URL by id (the project's and its libraries'). */
  private urls = new Map<string, string>();
  /** CDP breakpoint id → ours. */
  private byCdp = new Map<string, string>();
  paused: DebugPaused | undefined;
  /** Runtime (console) is on. */
  private runtime = true;
  private asyncStacks = true;
  /** The last command was a step (a stop in code with no source steps on: VS Code's smartStep). */
  private stepping: "stepOver" | "stepInto" | "stepOut" | "pause" | undefined;
  private smartSteps = 0;
  private holdOnLoad: boolean;
  private root: string | undefined;
  /** Predicted breakpoints (A2a): ours → [CDP id, url]. */
  private predicted = new Map<string, { cdp: string; url: string }>();
  /** Scripts whose breakpoints are being bound (an instrumentation pause waits for them). */
  private binding = new Map<string, Promise<void>>();

  constructor(o: SessionOptions) {
    this.key = o.key;
    this.label = o.label;
    this.send = o.send;
    this.resolver = o.resolver;
    this.wants = o.wants;
    this.host = o.host;
    this.holdOnLoad = !!o.holdOnLoad;
    this.root = o.root;
  }

  /** A breakpoint's file URL as the runtime names an untransformed file (A2a). */
  private urlOf(file: string): string | undefined {
    if (isAbsolute(file)) return pathToFileURL(file).href;
    return this.root ? pathToFileURL(join(this.root, file)).href : undefined;
  }

  /** A2: predicted breakpoints and the instrumentation pause, before the runtime is released. */
  private async holdBreakpoints() {
    await this.send("Debugger.setInstrumentationBreakpoint", { instrumentation: "beforeScriptWithSourceMapExecution" }).catch(() => {});
    for (const b of this.host.breakpoints()) {
      if (!b.enabled || this.predicted.has(b.id)) continue;
      const url = this.urlOf(b.file);
      if (!url) continue;
      const condition = conditionOf(b);
      try {
        const r = await this.send<{ breakpointId: string }>("Debugger.setBreakpointByUrl", { url, lineNumber: b.line - 1, ...(condition ? { condition } : {}) });
        this.predicted.set(b.id, { cdp: r.breakpointId, url });
        this.byCdp.set(r.breakpointId, b.id);
      } catch {
        /* that location takes no breakpoint */
      }
    }
  }

  private async dropPredicted(bpId: string) {
    const p = this.predicted.get(bpId);
    if (!p) return;
    this.predicted.delete(bpId);
    this.byCdp.delete(p.cdp);
    await this.send("Debugger.removeBreakpoint", { breakpointId: p.cdp }).catch(() => {});
  }

  /** An id handed out, tagged with this session; `own` reads one back (undefined: another session's). */
  tag(id: string): string {
    return this.key ? `${this.key}|${id}` : id;
  }
  own(id: string): string | undefined {
    if (!this.key) return id.includes("|") && /^s\d+\|/.test(id) ? undefined : id;
    return id.startsWith(`${this.key}|`) ? id.slice(this.key.length + 1) : undefined;
  }

  /** Breakpoints of ours bound here. */
  has(bpId: string): boolean {
    if (this.predicted.has(bpId)) return true;
    for (const s of this.scripts.values()) if (s.bound.has(bpId)) return true;
    return false;
  }

  /**
   * `lazyRuntime`: Runtime (console, exceptions) only once the runtime loads a script of the
   * project (a server's helper processes never do; Runtime.enable slows every request). `asyncStacks`:
   * async call stacks (await parents) recorded: costly, so only while there's something to stop at.
   */
  async enable(pauseOnExceptions: DebugStatus["pauseOnExceptions"], opts: { lazyRuntime?: boolean; asyncStacks?: boolean } = {}) {
    this.scripts.clear();
    this.urls.clear();
    this.byCdp.clear();
    this.runtime = !opts.lazyRuntime;
    this.asyncStacks = opts.asyncStacks ?? true;
    await Promise.all([
      ...(this.runtime ? [this.send("Runtime.enable")] : []),
      this.send("Debugger.enable"),
      this.send("Debugger.setAsyncCallStackDepth", { maxDepth: this.asyncStacks ? ASYNC_DEPTH : 0 }),
      // stepping skips libraries and the bundler's code (DevTools' ignore list, VS Code's skipFiles)
      this.send("Debugger.setBlackboxPatterns", { patterns: BLACKBOX }).catch(() => {}),
      this.send("Debugger.setPauseOnExceptions", { state: pauseOnExceptions }),
    ]);
    // a test run (A2): its breakpoints in place before its first line runs
    if (this.holdOnLoad) await this.holdBreakpoints();
    // a target that waited for us goes on
    await this.send("Runtime.runIfWaitingForDebugger").catch(() => {});
  }

  /** Forgets everything (the runtime is gone): a pause it had ends. */
  drop() {
    this.predicted.clear();
    this.scripts.clear();
    this.urls.clear();
    this.byCdp.clear();
    if (this.paused) {
      this.paused = undefined;
      this.host.resumed(this);
    }
  }

  async onEvent(method: string, params: Record<string, unknown>) {
    switch (method) {
      case "Debugger.scriptParsed": {
        const url = params.url as string;
        const id = params.scriptId as string;
        // every script's URL (a frame names its script only by id): libraries are told apart by it
        if (this.urls.size > 5000) this.urls.clear();
        this.urls.set(id, url);
        if (!url || !this.wants(url)) return;
        if (!this.runtime) {
          this.runtime = true;
          void this.send("Runtime.enable").catch(() => {});
        }
        // a module loaded again (HMR's `?t=`, a server chunk rebuilt): the old version's entry goes;
        // rebuilt under the same URL (Turbopack's server chunks), what was read of it goes too
        const path = url.replace(/[?#].*$/, "");
        for (const [oldId, sc] of this.scripts)
          if (oldId !== id && sc.url.replace(/[?#].*$/, "") === path) {
            if (sc.url === url) this.resolver()?.forget?.(url);
            this.forgetScript(oldId);
          }
        this.scripts.set(id, { url, bound: new Map() });
        // a module transformed as it loaded (vitest's .ts): its lines are the runtime's map's, not the file's (m9)
        if (typeof params.sourceMapURL === "string" && params.sourceMapURL.startsWith("data:")) this.resolver()?.inlineMap?.(url, params.sourceMapURL);
        const p = this.bindScript(id);
        this.binding.set(id, p);
        try {
          await p;
        } finally {
          this.binding.delete(id);
        }
        return;
      }
      case "Debugger.paused":
        return this.onPaused(params);
      case "Debugger.resumed":
        void this.send("Runtime.releaseObjectGroup", { objectGroup: PAUSE_GROUP }).catch(() => {});
        if (this.paused) {
          this.paused = undefined;
          this.host.resumed(this);
        }
        return;
      case "Runtime.consoleAPICalled":
        return this.onConsole(params);
      case "Runtime.exceptionThrown": {
        const d = params.exceptionDetails as { text?: string; exception?: RemoteObject; stackTrace?: { callFrames: CallSite[] } };
        const args = d.exception ? [this.value(d.exception)] : [{ t: "string" as const, v: d.text ?? "Uncaught" }];
        const at = await this.siteOf(d.stackTrace?.callFrames?.[0]);
        return this.host.pushConsole({ level: "error", args, ...(at ? { at: { file: at.file, line: at.line } } : {}), ...this.source() });
      }
    }
  }

  private source(): Partial<DebugConsoleEntry> {
    return this.label ? { source: "server", ...(this.label !== "server" ? { sourceLabel: this.label } : {}) } : {};
  }

  // ── breakpoints ───────────────────────────────────────────────────────────────────────────────
  async bindAll() {
    for (const id of this.scripts.keys()) await this.bindScript(id);
  }

  private forgetScript(id: string) {
    const sc = this.scripts.get(id);
    if (!sc) return;
    for (const cdpId of sc.bound.values()) this.byCdp.delete(cdpId);
    this.scripts.delete(id);
  }

  async unbind(bpId: string) {
    await this.dropPredicted(bpId);
    for (const s of this.scripts.values()) {
      const cdpId = s.bound.get(bpId);
      if (!cdpId) continue;
      s.bound.delete(bpId);
      this.byCdp.delete(cdpId);
      await this.send("Debugger.removeBreakpoint", { breakpointId: cdpId }).catch(() => {});
    }
  }

  private async bindScript(scriptId: string) {
    const script = this.scripts.get(scriptId);
    const resolver = this.resolver();
    if (!script || !resolver) return;
    const want = this.host.breakpoints().filter((b) => b.enabled && !script.bound.has(b.id));
    if (!want.length) return;
    const files = new Set(await resolver.sourcesOf(script.url).catch(() => [] as string[]));
    let changed = false;
    for (const b of want) {
      if (files.size && !files.has(b.file)) continue;
      const at = (await resolver.generated(script.url, b.file, b.line).catch(() => []))[0];
      if (!at) continue;
      // A2a: the predicted breakpoint already stands at this very place (an untransformed file): kept;
      // bound through a source map somewhere else: the predicted one goes (it would pause on the wrong line)
      const pred = this.predicted.get(b.id);
      if (pred) {
        if (pred.url === script.url.replace(/[?#].*$/, "") && at.line === b.line - 1) {
          this.host.bound(b.id, undefined);
          changed = true;
          continue;
        }
        await this.dropPredicted(b.id);
      }
      const condition = conditionOf(b);
      try {
        const r = await this.send<{ breakpointId: string; actualLocation: { lineNumber: number; columnNumber?: number } }>("Debugger.setBreakpoint", {
          location: { scriptId, lineNumber: at.line, columnNumber: at.col },
          ...(condition ? { condition } : {}),
        });
        script.bound.set(b.id, r.breakpointId);
        this.byCdp.set(r.breakpointId, b.id);
        // where it really is: a line with no code of its own moves to the next that has
        const real = await resolver.site(script.url, r.actualLocation.lineNumber + 1, (r.actualLocation.columnNumber ?? 0) + 1).catch(() => null);
        this.host.bound(b.id, real?.file === b.file && real.line && real.line !== b.line ? real.line : undefined);
        changed = true;
      } catch {
        /* that location takes no breakpoint */
      }
    }
    if (changed) this.host.bindingsChanged();
  }

  private async rangeScript(scriptId: string) {
    const script = this.scripts.get(scriptId);
    const resolver = this.resolver();
    if (!script || script.ranged || !resolver?.ignoreRanges) return;
    script.ranged = true;
    const positions = await resolver.ignoreRanges(script.url).catch(() => []);
    if (positions.length) await this.send("Debugger.setBlackboxedRanges", { scriptId, positions }).catch(() => {});
  }

  async setPauseOnExceptions(state: DebugStatus["pauseOnExceptions"]) {
    await this.send("Debugger.setPauseOnExceptions", { state });
  }

  /** Async call stacks on or off (on while there are breakpoints or exceptions to stop at). */
  async setAsyncStacks(on: boolean) {
    if (on === this.asyncStacks) return;
    this.asyncStacks = on;
    await this.send("Debugger.setAsyncCallStackDepth", { maxDepth: on ? ASYNC_DEPTH : 0 }).catch(() => {});
  }

  // ── pausing ───────────────────────────────────────────────────────────────────────────────────
  private async onPaused(p: Record<string, unknown>) {
    // A2b: the pause before a script runs, held until its breakpoints are bound; never shown
    if (p.reason === "instrumentation") {
      const sid = (p.data as { scriptId?: string } | undefined)?.scriptId ?? (p.callFrames as CdpCallFrame[] | undefined)?.[0]?.location.scriptId;
      const pending = sid ? this.binding.get(sid) : undefined;
      if (pending) await pending.catch(() => {});
      void this.send("Debugger.resume").catch(() => {});
      return;
    }
    const callFrames = (p.callFrames ?? []) as CdpCallFrame[];
    const hits = (p.hitBreakpoints ?? []) as string[];
    const hit = hits.map((id) => this.byCdp.get(id)).find(Boolean);
    const reason = String(p.reason ?? "other");
    const exception = reason === "exception" || reason === "promiseRejection";
    // A step that stopped in code with no source (a bundler's glue between modules, a package's code
    // a step went into) goes on into the project's next line, as VS Code's smartStep. Decided on the
    // top frame alone: these stops can come by the hundred. (A Pause stops where it lands, as in
    // VS Code: a server stops in whatever runs next, its library frames folded in the call stack.)
    const step = this.stepping;
    this.stepping = undefined;
    if (step && step !== "pause" && !hits.length && !exception && this.smartSteps < SMART_STEPS && callFrames[0]) {
      await this.rangeScript(callFrames[0].location.scriptId);
      const top = await this.frameOf(callFrames[0]);
      if (!(top.file && !top.library)) {
        this.smartSteps++;
        this.stepping = step;
        void this.send(`Debugger.${step === "stepOver" ? "stepInto" : step}`).catch(() => {});
        return;
      }
    }
    // the scripts paused in: their bundler glue and packages' code blackboxed, so steps skip them
    // (DevTools' ignore list on source-mapped ranges); before any step is asked for
    await Promise.all(callFrames.slice(0, 20).map((f) => this.rangeScript(f.location.scriptId)));
    if (hit) this.host.hit(hit);
    const frames = await Promise.all(callFrames.slice(0, 60).map((f) => this.frameOf(f)));
    // A server throws inside its framework all the time (Next.js's notFound / redirect, caught
    // fetch failures): an exception with no project code on the stack isn't the user's to see.
    if (this.label && exception && !hit && !frames.some((f) => f.file && !f.library)) {
      void this.send("Debugger.resume").catch(() => {});
      return;
    }
    this.smartSteps = 0;
    const paused: DebugPaused = {
      // (hit before its setBreakpoint answer came back: a breakpoint all the same)
      reason: hit || hits.length ? "breakpoint" : exception ? "exception" : step === "pause" ? "debugCommand" : reason === "other" ? "step" : reason,
      frames,
      ...(hit ? { breakpoint: hit } : {}),
      ...(exception ? { exception: this.value(p.data as RemoteObject) } : {}),
      ...(this.label ? { where: "server" as const, ...(this.label !== "server" ? { label: this.label } : {}) } : {}),
    };
    // async parents (await, timers): their frames after a separator, no scopes
    let parent = p.asyncStackTrace as { callFrames: CallSite[]; parent?: unknown } | undefined;
    const asyncFrames: DebugFrame[] = [];
    for (let depth = 0; parent && depth < 4 && frames.length + asyncFrames.length < 80; depth++) {
      for (const c of parent.callFrames) {
        const site = await this.siteOf(c);
        asyncFrames.push({ id: "", name: c.functionName || "(anonymous)", url: c.url, scopes: [], ...(site ?? {}), ...(isLibrary(c.url, site?.file) ? { library: true } : {}) });
      }
      parent = parent.parent as typeof parent;
    }
    if (asyncFrames.length) {
      paused.asyncFrom = frames.length;
      paused.frames = [...frames, ...asyncFrames];
    }
    this.paused = paused;
    this.host.paused(this, paused);
  }

  private async frameOf(f: CdpCallFrame): Promise<DebugFrame> {
    const url = this.scripts.get(f.location.scriptId)?.url || this.urls.get(f.location.scriptId) || f.url || "";
    const site = await this.siteOf({ url, lineNumber: f.location.lineNumber, columnNumber: f.location.columnNumber ?? 0, functionName: f.functionName, scriptId: f.location.scriptId });
    return {
      id: this.tag(f.callFrameId),
      name: f.functionName || "(anonymous)",
      url,
      ...(site ?? {}),
      scopes: f.scopeChain.map((s) => ({ type: s.type, ...(s.name ? { name: s.name } : {}), value: this.value(s.object) })),
      ...(f.this && f.this.type !== "undefined" ? { self: this.value(f.this) } : {}),
      ...(isLibrary(url, site?.file) ? { library: true } : {}),
    };
  }

  private async siteOf(c: CallSite | undefined): Promise<{ file: string; line: number; col: number } | undefined> {
    if (!c) return undefined;
    const url = c.url || this.scripts.get(c.scriptId ?? "")?.url || this.urls.get(c.scriptId ?? "") || "";
    const resolver = this.resolver();
    const site = resolver && url ? await resolver.site(url, c.lineNumber + 1, c.columnNumber + 1).catch(() => null) : null;
    return site?.file && site.line ? { file: site.file, line: site.line, col: site.col ?? 1 } : undefined;
  }

  /** A remote object as the viewer shows it, its ref tagged with this session. */
  value(o: RemoteObject | undefined): LiveValue {
    const v = toValue(o);
    return v.t === "more" && v.ref ? { ...v, ref: this.tag(v.ref) } : v;
  }

  async command(op: "resume" | "pause" | "stepOver" | "stepInto" | "stepOut") {
    this.stepping = op === "resume" ? undefined : op;
    this.smartSteps = 0;
    await this.send(`Debugger.${op}`);
  }

  /** The properties of an object (`ref`: untagged): own first, internal ones after. */
  async properties(ref: string): Promise<[string, LiveValue][]> {
    const r = await this.send<{ result: { name: string; value?: RemoteObject; get?: RemoteObject }[]; internalProperties?: { name: string; value?: RemoteObject }[] }>("Runtime.getProperties", {
      objectId: ref,
      ownProperties: true,
      accessorPropertiesOnly: false,
      generatePreview: false,
      objectGroup: PAUSE_GROUP,
    });
    const out: [string, LiveValue][] = [];
    for (const p of r.result.slice(0, 500)) {
      if (p.value) out.push([p.name, this.value(p.value)]);
      else if (p.get) out.push([p.name, { t: "more", hint: "(getter)" }]);
    }
    for (const p of r.internalProperties ?? []) if (p.value && p.name !== "[[Prototype]]") out.push([p.name, this.value(p.value)]);
    return out;
  }

  /**
   * An expression in a paused frame (`frame`: untagged id), else in the runtime's global scope.
   * `pure`: refused (an error) if it would change anything (V8's side-effect check; the Code view's hover).
   */
  async evaluate(expression: string, frame: string | undefined, silent: boolean, pure = false): Promise<LiveValue> {
    type Result = { result: RemoteObject; exceptionDetails?: { exception?: RemoteObject; text: string } };
    const r = frame
      ? await this.send<Result>("Debugger.evaluateOnCallFrame", { callFrameId: frame, expression, silent, throwOnSideEffect: pure, objectGroup: PAUSE_GROUP })
      : await this.send<Result>("Runtime.evaluate", { expression, silent, replMode: true, userGesture: true, ...(pure ? { throwOnSideEffect: true } : {}), objectGroup: this.paused ? PAUSE_GROUP : "pv-console" });
    if (r.exceptionDetails) {
      const ex = r.exceptionDetails.exception;
      throw new Error(ex?.description?.split("\n")[0] ?? r.exceptionDetails.text);
    }
    return this.value(r.result);
  }

  // ── console ───────────────────────────────────────────────────────────────────────────────────
  private async onConsole(p: Record<string, unknown>) {
    const args = (p.args ?? []) as RemoteObject[];
    const type = String(p.type ?? "log");
    const level: DebugConsoleEntry["level"] = type === "error" || type === "assert" ? "error" : type === "warning" ? "warn" : type === "info" ? "info" : type === "debug" ? "debug" : "log";
    const first = args[0];
    const marked = first?.type === "string" && typeof first.value === "string" && first.value.startsWith(LOGPOINT) ? first.value.slice(LOGPOINT.length) : undefined;
    const failed = !!marked?.endsWith("!");
    const lp = failed ? marked!.slice(0, -1) : marked;
    const stack = (p.stackTrace as { callFrames?: CallSite[] } | undefined)?.callFrames ?? [];
    let at = await this.siteOf(stack[0]);
    if (this.label && !lp) {
      // a server's console is wrapped (Next.js's, a logger's): the line is the first of the project's.
      // Nothing of the project's on the stack: the server talking about itself (its banner, request
      // lines), already in the script's output.
      at = undefined;
      for (const c of stack.slice(0, 30)) {
        // a package's frame isn't looked up (its map can be megabytes)
        if (isLibrary(c.url)) continue;
        const site = await this.siteOf(c);
        if (site && !isLibrary(c.url, site.file)) {
          at = site;
          break;
        }
      }
      if (!at) return;
    }
    const bp = lp ? this.host.breakpoints().find((b) => b.id === lp) : undefined;
    this.host.pushConsole({
      level: failed ? "error" : level,
      args: (lp ? args.slice(1) : args).slice(0, 50).map((a) => this.value(a)),
      ...(lp ? { logpoint: lp } : {}),
      ...(bp ? { at: { file: bp.file, line: bp.line } } : at ? { at: { file: at.file, line: at.line } } : {}),
      ...this.source(),
    });
    if (lp) this.host.hit(lp);
  }

  clearConsole() {
    // the runtime lets go of what it logged and what the console evaluated
    void this.send("Runtime.discardConsoleEntries").catch(() => {});
    void this.send("Runtime.releaseObjectGroup", { objectGroup: "pv-console" }).catch(() => {});
  }
}

/** A breakpoint's CDP condition: a logpoint logs (with its mark) and never pauses. */
export function conditionOf(b: DebugBreakpoint): string | undefined {
  const cond = b.condition?.trim();
  const log = b.log?.trim();
  if (log) {
    // an expression that throws logs its error as the logpoint's (marked `!`), never as the page's
    const mark = JSON.stringify(LOGPOINT + b.id);
    const errMark = JSON.stringify(LOGPOINT + b.id + "!");
    const call = `((() => { try { console.log(${mark}, ${log}); } catch (e) { console.log(${errMark}, String(e)); } })(), false)`;
    return cond ? `(${cond}) && ${call}` : call;
  }
  return cond || undefined;
}

/** A script that isn't the project's: a package, the bundler's runtime, Node's own. */
export function isLibrary(url: string, file?: string): boolean {
  const lib = /\/node_modules\/|\/node_modules_[^/]*$|\[turbopack\]|\/\.vite\/deps\/|\/@vite\/|\/_next\/static\/chunks\/(?:webpack|framework|main)|react-dom|^node:/;
  return lib.test(url) || (!!file && (lib.test(file) || file.startsWith("../") || file.startsWith("node_modules/")));
}

export interface RemoteObject {
  type: string;
  subtype?: string;
  className?: string;
  value?: unknown;
  unserializableValue?: string;
  description?: string;
  objectId?: string;
}
interface CallSite {
  url: string;
  lineNumber: number;
  columnNumber: number;
  functionName?: string;
  scriptId?: string;
}
interface CdpCallFrame {
  callFrameId: string;
  functionName: string;
  url?: string;
  location: { scriptId: string; lineNumber: number; columnNumber?: number };
  scopeChain: { type: string; name?: string; object: RemoteObject }[];
  this?: RemoteObject;
}

/** A CDP remote object as the viewer shows values: primitives as they are, the rest by name with a ref to open. */
export function toValue(o: RemoteObject | undefined): LiveValue {
  if (!o) return { t: "undefined" };
  switch (o.type) {
    case "string":
      return typeof o.value === "string" && o.value.length > 10_000 ? { t: "string", v: o.value.slice(0, 10_000), cut: o.value.length } : { t: "string", v: String(o.value ?? "") };
    case "number":
      return { t: "number", v: o.unserializableValue === "NaN" || o.unserializableValue === "Infinity" || o.unserializableValue === "-Infinity" ? o.unserializableValue : Number(o.value ?? o.unserializableValue ?? 0) };
    case "bigint":
      return { t: "bigint", v: (o.unserializableValue ?? "0").replace(/n$/, "") };
    case "boolean":
      return { t: "boolean", v: !!o.value };
    case "undefined":
      return { t: "undefined" };
    case "symbol":
      return { t: "symbol", v: (o.description ?? "").replace(/^Symbol\(|\)$/g, "") };
    case "function":
      return { t: "function", name: (o.description ?? "").match(/^(?:async\s+)?(?:function\s*\*?\s*)?([\w$]+)/)?.[1] ?? "" };
  }
  if (o.subtype === "null") return { t: "null" };
  if (o.subtype === "node") return { t: "dom", name: (o.description ?? "node").split(/[#.]/)[0]!.toLowerCase() };
  if (o.subtype === "date") return { t: "date", v: o.description ?? "" };
  const hint = o.description ?? o.className ?? "Object";
  return o.objectId ? { t: "more", hint, ref: o.objectId } : { t: "string", v: hint };
}

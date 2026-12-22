import { realpathSync } from "node:fs";
import { isAbsolute, relative } from "node:path";
import { fileURLToPath } from "node:url";
import type { DebugBinding, DebugBreakpoint, DebugConsoleEntry, DebugEvent, DebugPaused, DebugServer, DebugStatus, LiveValue } from "@pervidere/schema";
import { createResolver, type Resolver } from "../preview/frames.ts";
import { previews } from "../preview/proxy.ts";
import { type InspectorOptions, onInspector } from "../scripts.ts";
import { browserSocketUrl, Cdp, type CdpEvent, socketTransport, type Transport } from "./cdp.ts";
import { webkitTransport } from "./webkitAdapter.ts";
import { type Send, ScriptSession, type SessionHost } from "./session.ts";

export { BLACKBOX, conditionOf, toValue } from "./session.ts";

/*
 * The debugger. Two kinds of runtime:
 *
 * - The live preview's page (option B), through the Chrome DevTools Protocol. The desktop app hands
 *   its own window's debugger in (`setTransport`, a pipe from Electron's main process); otherwise
 *   `PERVIDERE_CDP` names a browser's debugging port (a Chrome started with --remote-debugging-port, the
 *   headless tests). The preview runs on another site than the viewer (proxy.ts), so it's a frame
 *   target of its own: pausing it leaves the viewer running.
 * - The dev server's Node processes (option C): a script run with Debug starts with the Node
 *   inspector on (`--inspect=127.0.0.1:0` in NODE_OPTIONS, every process on a port of its own);
 *   each address it prints is attached to here (scripts.ts `onInspector`). Next.js's render worker
 *   is one of them: its server components, route handlers and server actions pause there.
 *
 * Breakpoints are kept on source lines (project paths, from the Code view's gutter) and bound in
 * every script of the project each runtime loads, through its source map; a script loaded again
 * (HMR, a reload, a rebuilt server chunk) is bound again. A pause sends its call stack mapped back
 * to the sources, with scopes fetched as they're opened. Console output (the page's, the server's,
 * logpoints') is relayed too, each told apart. One debugger per host process; the viewer drives it
 * with `debugRequest` (POST /api/debug) and hears it through `followDebug` (GET /api/debug/events).
 */

const CONSOLE_MAX = 1000;

type Listener = (e: DebugEvent) => void;

let transportFactory: (() => Promise<Transport>) | undefined;
const fromEnv = process.env.PERVIDERE_CDP;
if (fromEnv) transportFactory = async () => socketTransport(await browserSocketUrl(fromEnv));

/** The desktop app's window debugger (main process ↔ sidecar pipe). */
export function setTransport(make: () => Promise<Transport>) {
  transportFactory = make;
  // a connection through the last one is let go
  (globalThis as { __pvDebugger?: { reset?: () => void } }).__pvDebugger?.reset?.();
}

/** How servers connect (tests swap it for a fake inspector). */
let serverTransport: (url: string) => Promise<Transport> = socketTransport;
export function setServerTransport(make: (url: string) => Promise<Transport>) {
  serverTransport = make;
}

interface Server {
  url: string;
  root: string;
  cdp: Cdp | undefined;
  session: ScriptSession;
  /** Scripts of the project it loaded (shown: 0 is a helper, a package manager). */
  scripts: number;
}

class Debugger {
  private cdp: Cdp | undefined;
  private connecting: Promise<Cdp> | undefined;
  private target: string | undefined;
  private preview: string | undefined;
  /** The preview's page, while attached. */
  private page: ScriptSession | undefined;
  /** The dev server's Node processes, by inspector address. */
  private servers = new Map<string, Server>();
  private nextServer = 0;
  /** The project's folder (the viewer says it): server scripts' paths are taken from it. */
  private root: string | undefined;
  private resolvers = new Map<string, Resolver>();
  private breakpointList: DebugBreakpoint[] = [];
  private bindings = new Map<string, DebugBinding>();
  /** Runtimes paused, latest last: the latest is the one shown and driven. */
  private pausedIn: ScriptSession[] = [];
  private pauseOnExceptions: DebugStatus["pauseOnExceptions"] = "none";
  private listeners = new Set<Listener>();
  private console: DebugConsoleEntry[] = [];
  private seq = 0;
  /** The last entry before the current page loaded. */
  private pageStart = 0;
  private lastError: string | undefined;
  /** The connection can only auto-attach (the desktop app's window debugger). */
  private autoAttach = false;
  /** The app's window debugger was let go (DevTools took it, the window reloaded): set up again on next use. */
  private reinit = false;
  /** Auto-attached targets by session id (their url as of the last change). */
  private attached = new Map<string, { sessionId: string; targetId: string; type: string; url: string }>();

  /** Forgets the browser connection (another transport): the next use connects again. */
  reset() {
    this.cdp?.close();
    this.cdp = undefined;
    this.attached.clear();
    this.dropPage();
    this.preview = undefined;
    this.lastError = undefined;
  }

  private sessions(): ScriptSession[] {
    return [...(this.page ? [this.page] : []), ...[...this.servers.values()].map((s) => s.session)];
  }

  private paused(): DebugPaused | undefined {
    return this.pausedIn.at(-1)?.paused;
  }

  status(): DebugStatus {
    const paused = this.paused();
    const servers: DebugServer[] = [...this.servers.values()].map((s) => ({ key: s.session.key, url: s.url, scripts: s.scripts }));
    return {
      available: !!transportFactory,
      ...(transportFactory ? (this.lastError ? { why: this.lastError } : {}) : { why: "Breakpoints in the preview need the desktop app (or a browser started with --remote-debugging-port and PERVIDERE_CDP)" }),
      attached: !!this.page,
      ...(paused ? { paused } : {}),
      bindings: this.bindingList(),
      pauseOnExceptions: this.pauseOnExceptions,
      ...(servers.length ? { servers } : {}),
    };
  }

  private bindingList(): DebugBinding[] {
    const sessions = this.sessions();
    return [...this.bindings.values()].map((b) => {
      const bound = sessions.some((s) => s.has(b.id));
      if (bound) return { ...b, bound };
      const { line: _line, ...rest } = b;
      return { ...rest, bound };
    });
  }

  follow(fn: Listener): () => void {
    this.listeners.add(fn);
    fn({ type: "status", status: this.status() });
    // the current page's entries (a viewer opened later doesn't get earlier pages' logs again)
    for (const entry of this.console.filter((e) => e.seq > this.pageStart).slice(-200)) fn({ type: "console", entry });
    return () => this.listeners.delete(fn);
  }

  private emit(e: DebugEvent) {
    for (const l of this.listeners) l(e);
  }
  private emitStatus() {
    this.emit({ type: "status", status: this.status() });
  }

  // ── SessionHost ───────────────────────────────────────────────────────────────────────────────
  breakpoints(): DebugBreakpoint[] {
    return this.breakpointList;
  }
  bound(id: string, line: number | undefined) {
    const b = this.bindings.get(id);
    if (!b) return;
    if (line) b.line = line;
    else delete b.line;
  }
  hit(id: string) {
    const b = this.bindings.get(id);
    if (b) b.hits++;
  }
  bindingsChanged() {
    this.emit({ type: "bindings", bindings: this.bindingList() });
  }
  paused_(session: ScriptSession, paused: DebugPaused) {
    this.pausedIn = [...this.pausedIn.filter((s) => s !== session), session];
    this.emit({ type: "paused", paused });
    if (paused.breakpoint) this.bindingsChanged();
  }
  resumed_(session: ScriptSession) {
    const was = this.pausedIn.at(-1) === session;
    this.pausedIn = this.pausedIn.filter((s) => s !== session);
    if (!was) return;
    // another runtime still paused (the page waiting on a paused server, or the other way): shown now
    const next = this.paused();
    this.emit(next ? { type: "paused", paused: next } : { type: "resumed" });
  }

  // ── the page ──────────────────────────────────────────────────────────────────────────────────
  private async connect(): Promise<Cdp> {
    if (this.cdp && !this.cdp.closed) {
      if (this.reinit) await this.init(this.cdp);
      return this.cdp;
    }
    if (!transportFactory) throw new Error(this.status().why);
    this.connecting ??= (async () => {
      const cdp = new Cdp(await transportFactory!());
      cdp.on((e) => void this.onEvent(e).catch(() => {}));
      await this.init(cdp);
      this.cdp = cdp;
      return cdp;
    })().finally(() => (this.connecting = undefined));
    return this.connecting;
  }

  /** New frames of the preview (it's reloaded, recreated) are attached as they appear. */
  private async init(cdp: Cdp) {
    this.reinit = false;
    // A browser's own socket can list and discover targets. The desktop app's window debugger
    // can't (page level: auto-attach only), so its preview frame comes in by auto-attach.
    this.autoAttach = await cdp.send("Target.setDiscoverTargets", { discover: true }).then(
      () => false,
      () => true,
    );
    if (this.autoAttach) await cdp.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
  }

  /** Attaches to the preview's page (`preview`: the proxy's origin). */
  async attach(preview: string): Promise<DebugStatus> {
    if (!previews.has(preview)) throw new Error("No live preview at that address");
    this.preview = preview;
    this.root ??= previews.get(preview)?.root;
    try {
      const cdp = await this.connect();
      if (!this.page) {
        if (this.autoAttach) await this.adoptAttached(cdp);
        else await this.attachTo(cdp, await this.findTarget(cdp));
      }
      this.lastError = undefined;
    } catch (e) {
      this.lastError = (e as Error).message;
      throw e;
    } finally {
      this.emitStatus();
    }
    return this.status();
  }

  private async findTarget(cdp: Cdp): Promise<string> {
    const { targetInfos } = await cdp.send<{ targetInfos: { targetId: string; type: string; url: string }[] }>("Target.getTargets");
    const mine = (t: { url: string }) => this.isPreviewUrl(t.url);
    const frame = targetInfos.find((t) => t.type === "iframe" && mine(t)) ?? targetInfos.find((t) => t.type === "page" && mine(t));
    if (!frame) throw new Error("The preview's page isn't a frame of its own (it would pause the whole app): reload the preview and try again");
    return frame.targetId;
  }

  /** Auto-attach mode: the preview frame's session is one already attached (or about to be). */
  private async adoptAttached(cdp: Cdp) {
    const find = () => [...this.attached.values()].find((t) => this.isPreviewUrl(t.url) && t.type === "iframe");
    const found = find();
    if (found) return this.setup(cdp, found.sessionId, found.targetId);
    // the frame may not be loaded yet: wait a little for it
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 100));
      if (this.page) return;
      const t = find();
      if (t) return this.setup(cdp, t.sessionId, t.targetId);
    }
    throw new Error("The preview's page isn't a frame of its own (it would pause the whole app): reload the preview and try again");
  }

  private isPreviewUrl(url: string): boolean {
    if (!this.preview) return false;
    try {
      return new URL(url).origin === this.preview;
    } catch {
      return false;
    }
  }

  private async attachTo(cdp: Cdp, targetId: string) {
    const { sessionId } = await cdp.send<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: true });
    await this.setup(cdp, sessionId, targetId);
  }

  private pageSession: string | undefined;

  private async setup(cdp: Cdp, sessionId: string, targetId: string) {
    // the console says where a new page starts (a reload, the preview opened again)
    if (this.console.length) this.pushConsole({ level: "info", args: [{ t: "string", v: "─── page loaded ───" }] });
    this.pageStart = this.seq;
    this.page?.drop();
    this.pageSession = sessionId;
    this.target = targetId;
    this.page = new ScriptSession({
      key: "",
      send: (method, params) => cdp.send(method, params ?? {}, sessionId),
      resolver: () => (this.preview ? previews.get(this.preview)?.resolver : undefined),
      wants: (url) => this.isPreviewUrl(url) && !/\/node_modules\/|\/@vite\/|\/@react-refresh|__pv_preview/.test(url),
      host: this.hostFor(),
    });
    this.bindingsChanged();
    await this.page.enable(this.pauseOnExceptions, { asyncStacks: this.wantsAsync() });
  }

  /** SessionHost with `paused` / `resumed` (named apart from the class's own `paused()`). */
  private hostFor(): SessionHost {
    return {
      breakpoints: () => this.breakpoints(),
      bound: (id, line) => this.bound(id, line),
      hit: (id) => this.hit(id),
      bindingsChanged: () => this.bindingsChanged(),
      pushConsole: (e) => this.pushConsole(e),
      paused: (s, p) => this.paused_(s, p),
      resumed: (s) => this.resumed_(s),
    };
  }

  async detach(): Promise<DebugStatus> {
    const cdp = this.cdp;
    if (cdp && this.pageSession) {
      await cdp.send("Debugger.disable", {}, this.pageSession).catch(() => {});
      // an auto-attached frame stays attached (it couldn't be attached again); disabling dropped its breakpoints
      if (!this.autoAttach) await cdp.send("Target.detachFromTarget", { sessionId: this.pageSession }).catch(() => {});
    }
    this.dropPage();
    this.preview = undefined;
    this.emitStatus();
    return this.status();
  }

  private dropPage() {
    const page = this.page;
    this.page = undefined;
    this.pageSession = undefined;
    this.target = undefined;
    page?.drop();
  }

  private async onEvent(e: CdpEvent) {
    const cdp = this.cdp!;
    if (e.method === "pervidere.detached") {
      this.attached.clear();
      this.reinit = true;
      this.dropPage();
      this.lastError = `The debugger was let go (${String(e.params.why)})`;
      return this.emitStatus();
    }
    if (e.method === "pervidere.closed") {
      this.cdp = undefined;
      this.attached.clear();
      this.dropPage();
      this.lastError = `The browser connection closed (${String(e.params.why)})`;
      return this.emitStatus();
    }
    if (e.method === "Target.targetCreated" || e.method === "Target.targetInfoChanged") {
      // the preview's frame made again (a reload, the view remounted): attach to the new one
      const info = e.params.targetInfo as { targetId: string; type: string; url: string; attached?: boolean };
      for (const t of this.attached.values()) if (t.targetId === info.targetId) t.url = info.url;
      const wanted = this.preview && !this.page && info.type === "iframe" && this.isPreviewUrl(info.url);
      if (this.autoAttach) {
        const t = [...this.attached.values()].find((t) => t.targetId === info.targetId);
        if (t && wanted) {
          await this.setup(cdp, t.sessionId, t.targetId).catch(() => {});
          this.emitStatus();
        }
        return;
      }
      if (wanted) {
        await this.attachTo(cdp, info.targetId).catch(() => {});
        this.emitStatus();
      }
      return;
    }
    if (e.method === "Target.attachedToTarget") {
      const sessionId = e.params.sessionId as string;
      const info = e.params.targetInfo as { targetId: string; type: string; url: string };
      this.attached.set(sessionId, { sessionId, targetId: info.targetId, type: info.type, url: info.url });
      // frames of frames get the same treatment; a reloaded preview frame is adopted again
      await cdp.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, sessionId).catch(() => {});
      if (this.preview && !this.page && info.type === "iframe" && this.isPreviewUrl(info.url)) {
        await this.setup(cdp, sessionId, info.targetId).catch(() => {});
        this.emitStatus();
      }
      return;
    }
    if (e.method === "Target.detachedFromTarget" || e.method === "Target.targetDestroyed") {
      if (e.params.sessionId) this.attached.delete(e.params.sessionId as string);
      const gone = (e.params.sessionId as string | undefined) === this.pageSession || (e.params.targetId as string | undefined) === this.target;
      if (gone) {
        this.dropPage();
        this.emitStatus();
      }
      return;
    }
    if (this.page && e.sessionId === this.pageSession) await this.page.onEvent(e.method, e.params);
  }

  // ── the dev server ────────────────────────────────────────────────────────────────────────────
  /** Sets the project's folder (where breakpoints' paths start). */
  setRoot(root: string) {
    this.root = root;
  }

  private resolverFor(root: string): Resolver {
    let r = this.resolvers.get(root);
    if (!r) {
      // a server's scripts are files on disk (no dev server address to go through)
      r = createResolver("http://127.0.0.1:9", "http://127.0.0.1:9", root);
      this.resolvers.set(root, r);
    }
    return r;
  }

  /** Attaches to a Node process's inspector (`url`: ws://…) of a script run in `dir`. */
  async addServer(url: string, dir: string, opts: InspectorOptions = {}): Promise<void> {
    if (this.servers.has(url)) return;
    // a script run in a package of the project: its paths still start at the project's folder
    const root = this.root && inside(this.root, dir) ? this.root : dir;
    const real = realOf(root);
    const resolver = this.resolverFor(root);
    const key = `s${++this.nextServer}`;
    const server: Server = { url, root, cdp: undefined, scripts: 0, session: undefined! };
    const send: Send = (method, params) => (server.cdp ? server.cdp.send(method, params ?? {}) : Promise.reject(new Error("The server process isn't connected")));
    const session = new ScriptSession({
      key,
      label: "server",
      send,
      resolver: () => resolver,
      wants: (u) => {
        if (!u.startsWith("file://")) return false;
        let file: string;
        try {
          file = fileURLToPath(u);
        } catch {
          return false;
        }
        // a package's file, or a bundler's chunk of packages (Turbopack's `node_modules_…js`): not the project's
        const ok = (inside(root, file) || inside(real, file)) && !/[\\/]node_modules[\\/]|[\\/]node_modules_[^\\/]*$/.test(file);
        if (ok) server.scripts++;
        return ok;
      },
      host: this.hostFor(),
      ...(opts.holdOnLoad ? { holdOnLoad: true, root } : {}),
    });
    server.session = session;
    this.servers.set(url, server);
    try {
      const raw = await serverTransport(url);
      // bun's inspector (F3, experimental): WebKit's dialect behind a CDP face
      const cdp = new Cdp(opts.webkit ? webkitTransport(raw) : raw);
      server.cdp = cdp;
      cdp.on((e) => {
        if (e.method === "pervidere.closed") return this.removeServer(url);
        void session.onEvent(e.method, e.params).catch(() => {});
      });
      await session.enable(this.pauseOnExceptions, { lazyRuntime: true, asyncStacks: this.wantsAsync() });
    } catch {
      // gone already (a short-lived helper process): nothing to keep
      this.servers.delete(url);
      return;
    }
    this.emitStatus();
  }

  removeServer(url: string) {
    const s = this.servers.get(url);
    if (!s) return;
    this.servers.delete(url);
    s.cdp?.close();
    s.session.drop();
    this.emitStatus();
  }

  /** Lets go of every server process (the run stopped, or Debug turned off). */
  removeServers() {
    for (const url of [...this.servers.keys()]) this.removeServer(url);
  }

  // ── breakpoints ───────────────────────────────────────────────────────────────────────────────
  async setBreakpoints(list: DebugBreakpoint[]): Promise<DebugStatus> {
    const before = new Map(this.breakpointList.map((b) => [b.id, b]));
    this.breakpointList = list.filter((b) => typeof b.id === "string" && typeof b.file === "string" && Number.isInteger(b.line) && b.line > 0).slice(0, 500);
    const now = new Map(this.breakpointList.map((b) => [b.id, b]));
    // the ones gone or changed are taken out of every script, then the changed and new ones set again
    const changed = (a: DebugBreakpoint, b: DebugBreakpoint) => a.file !== b.file || a.line !== b.line || a.enabled !== b.enabled || a.condition !== b.condition || a.log !== b.log;
    const sessions = this.sessions();
    for (const [id, b] of before) {
      const n = now.get(id);
      if (!n || changed(b, n)) {
        for (const s of sessions) await s.unbind(id);
        const binding = this.bindings.get(id);
        if (binding) delete binding.line;
      }
      if (!n) this.bindings.delete(id);
    }
    for (const b of this.breakpointList) if (!this.bindings.has(b.id)) this.bindings.set(b.id, { id: b.id, bound: false, hits: 0 });
    for (const s of sessions) await s.bindAll();
    await this.syncAsync();
    this.bindingsChanged();
    return this.status();
  }

  /** Async call stacks cost every request (~3× on a Next.js server): kept only while something can stop. */
  private wantsAsync(): boolean {
    return this.pauseOnExceptions !== "none" || this.breakpointList.some((b) => b.enabled && !b.log);
  }
  private async syncAsync() {
    const on = this.wantsAsync();
    await Promise.all(this.sessions().map((s) => s.setAsyncStacks(on)));
  }

  async setPauseOnExceptions(state: DebugStatus["pauseOnExceptions"]): Promise<DebugStatus> {
    this.pauseOnExceptions = state;
    await Promise.all(this.sessions().map((s) => s.setPauseOnExceptions(state).catch(() => {})));
    await this.syncAsync();
    this.emitStatus();
    return this.status();
  }

  // ── driving ───────────────────────────────────────────────────────────────────────────────────
  /** The runtime a request is for: the one whose id it carries, else the paused one, else the page. */
  private sessionFor(id?: string): { session: ScriptSession; id: string | undefined } {
    if (id) {
      for (const s of this.sessions()) {
        const own = s.own(id);
        if (own !== undefined) return { session: s, id: own };
      }
      throw new Error("That value belongs to a runtime that's gone");
    }
    const s = this.pausedIn.at(-1) ?? this.page;
    if (!s) throw new Error("Not attached to the preview");
    return { session: s, id: undefined };
  }

  async command(op: "resume" | "pause" | "stepOver" | "stepInto" | "stepOut"): Promise<DebugStatus> {
    // Pause with nothing paused and no page: the server processes running the project's code
    if (op === "pause" && !this.pausedIn.length && !this.page) {
      const running = [...this.servers.values()].filter((s) => s.scripts > 0);
      if (!running.length) throw new Error("Nothing to pause: open the live preview, or load a page of the server running with the debugger");
      await Promise.all(running.map((s) => s.session.command("pause")));
      return this.status();
    }
    await this.sessionFor().session.command(op);
    return this.status();
  }

  async properties(ref: string): Promise<[string, LiveValue][]> {
    const { session, id } = this.sessionFor(ref);
    return session.properties(id!);
  }

  /** An expression in the paused frame (`frame`: its id), else in the paused runtime, else the page. */
  async evaluate(expression: string, frame?: string, silent = false, pure = false): Promise<LiveValue> {
    const { session, id } = this.sessionFor(frame);
    return session.evaluate(expression, id, silent, pure);
  }

  // ── console ───────────────────────────────────────────────────────────────────────────────────
  pushConsole(e: Omit<DebugConsoleEntry, "seq" | "time">) {
    const entry: DebugConsoleEntry = { ...e, seq: ++this.seq, time: Date.now() };
    this.console.push(entry);
    if (this.console.length > CONSOLE_MAX) this.console.splice(0, this.console.length - CONSOLE_MAX);
    this.emit({ type: "console", entry });
  }

  clearConsole() {
    this.console = [];
    for (const s of this.sessions()) s.clearConsole();
  }
}

function realOf(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
}

/** `file` is `dir` or inside it. */
function inside(dir: string, file: string): boolean {
  const rel = relative(dir, file);
  return !rel.startsWith("..") && !isAbsolute(rel);
}

const g = globalThis as { __pvDebugger?: Debugger };
/** One per process (Vite reloading this module keeps it). */
const dbg = (g.__pvDebugger ??= new Debugger());

// a script run with Debug: each Node process it starts is attached as it says where its inspector is
onInspector((url, dir, opts) => void dbg.addServer(url, dir, opts).catch(() => {}), (url) => dbg.removeServer(url));

/** POST /api/debug {op, …}: the viewer's requests. */
export async function debugRequest(body: unknown): Promise<{ status: number; body: unknown }> {
  const b = (body ?? {}) as Record<string, unknown>;
  const ok = (v: unknown) => ({ status: 200, body: v });
  try {
    switch (b.op) {
      case "status":
        return ok(dbg.status());
      case "attach":
        if (typeof b.preview !== "string") return { status: 400, body: { error: "preview (the proxy's origin) is required" } };
        return ok(await dbg.attach(b.preview));
      case "detach":
        return ok(await dbg.detach());
      case "breakpoints":
        if (!Array.isArray(b.list)) return { status: 400, body: { error: "list is required" } };
        if (typeof b.root === "string" && isAbsolute(b.root)) dbg.setRoot(b.root);
        return ok(await dbg.setBreakpoints(b.list as DebugBreakpoint[]));
      case "exceptions":
        if (b.state !== "none" && b.state !== "uncaught" && b.state !== "all") return { status: 400, body: { error: "state: none, uncaught or all" } };
        return ok(await dbg.setPauseOnExceptions(b.state));
      case "resume":
      case "pause":
      case "stepOver":
      case "stepInto":
      case "stepOut":
        return ok(await dbg.command(b.op));
      case "properties":
        if (typeof b.ref !== "string") return { status: 400, body: { error: "ref is required" } };
        return ok({ entries: await dbg.properties(b.ref) });
      case "evaluate": {
        if (typeof b.expression !== "string" || !b.expression.trim()) return { status: 400, body: { error: "expression is required" } };
        const frame = typeof b.frame === "string" && b.frame ? b.frame : undefined;
        try {
          const value = await dbg.evaluate(b.expression.slice(0, 20_000), frame, b.silent === true, b.pure === true);
          if (b.echo === true) dbg.pushConsole({ level: "result", args: [{ t: "string", v: `› ${b.expression}` }, value] });
          return ok({ value });
        } catch (e) {
          if (b.echo === true) dbg.pushConsole({ level: "error", args: [{ t: "string", v: `› ${b.expression}` }, { t: "string", v: (e as Error).message }] });
          return ok({ error: (e as Error).message });
        }
      }
      case "clearConsole":
        dbg.clearConsole();
        return ok({});
      default:
        return { status: 404, body: { error: "Unknown op" } };
    }
  } catch (e) {
    return { status: 409, body: { error: (e as Error).message } };
  }
}

/** GET /api/debug/events: the status now, the recent console, then every event. */
export function followDebug(send: Listener): () => void {
  return dbg.follow(send);
}
